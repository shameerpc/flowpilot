import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/flowpilot-test-placeholder';
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-0123456789abcdef0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'test-only-refresh-secret-fedcba9876543210fedcba9876543210';
process.env.ACCESS_TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
process.env.CLIENT_URL = 'http://localhost:5173';

const { default: app } = await import('../src/app.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { default: User } = await import('../src/models/User.js');
const { default: RefreshToken } = await import('../src/models/RefreshToken.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Website } = await import('../src/models/Website.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const {
  sanitizeMetadata,
  recordAuditLog,
  listAllAuditLogs,
} = await import('../src/services/auditLogService.js');
const { developmentEmailOutbox } = await import('../src/services/emailService.js');

let mongoServer;

const registerAndLogin = async (overrides = {}) => {
  const credentials = {
    name: 'Audit Tester',
    email: `audit_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
    ...overrides,
  };

  const regRes = await request(app).post('/api/auth/register').send(credentials).expect(201);
  const loginRes = await request(app)
    .post('/api/auth/login')
    .send({ email: credentials.email, password: credentials.password })
    .expect(200);

  const cookies = loginRes.headers['set-cookie'] || [];
  return {
    user: regRes.body.data.user,
    credentials,
    cookieHeader: cookies.map((c) => c.split(';')[0]).join('; '),
  };
};

describe('Audit log APIs and recording hooks', { concurrency: false }, () => {
  before(async () => {
    if (process.env.TEST_MONGO_URI) {
      const testDbName = `flowpilot_test_${process.pid}_${Date.now()}`;
      const mongoUrl = new URL(process.env.TEST_MONGO_URI);
      mongoUrl.pathname = `/${testDbName}`;
      await connectDB(mongoUrl.toString());
    } else {
      mongoServer = await MongoMemoryServer.create();
      await connectDB(mongoServer.getUri('flowpilot_test'));
    }

    await Promise.all([
      User.syncIndexes(),
      RefreshToken.syncIndexes(),
      Subscription.syncIndexes(),
      Website.syncIndexes(),
      AuditLog.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
      AuditLog.deleteMany({}),
    ]);
    developmentEmailOutbox.length = 0;
  });

  after(async () => {
    if (mongoose.connection.readyState !== 0) {
      if (mongoose.connection.name?.startsWith('flowpilot_test')) {
        await mongoose.connection.dropDatabase();
      }
      await disconnectDB();
    }
    if (mongoServer) {
      await mongoServer.stop({ doCleanup: true });
    }
  });

  it('Requires authentication on GET /api/audit-logs', async () => {
    await request(app).get('/api/audit-logs').expect(401);
  });

  it('Sanitizes sensitive keys and caps nesting/lengths in metadata', () => {
    const cleaned = sanitizeMetadata({
      name: 'Ada',
      password: 'secret-password',
      accessToken: 'jwt-value',
      apiKey: 'sk-test',
      nested: {
        ok: true,
        refreshToken: 'should-drop',
        signature: 'hmac-drop',
      },
      longText: 'x'.repeat(600),
    });

    assert.equal(cleaned.name, 'Ada');
    assert.equal(cleaned.password, undefined);
    assert.equal(cleaned.accessToken, undefined);
    assert.equal(cleaned.apiKey, undefined);
    assert.equal(cleaned.nested.ok, true);
    assert.equal(cleaned.nested.refreshToken, undefined);
    assert.equal(cleaned.nested.signature, undefined);
    assert.ok(cleaned.longText.length <= 501);
  });

  it('Records register, login success/failure, logout, and password reset events', async () => {
    const { user, credentials, cookieHeader } = await registerAndLogin();

    // Failed login (anonymous actor, recorded with failure status).
    await request(app)
      .post('/api/auth/login')
      .send({ email: credentials.email, password: 'WrongPassword1!' })
      .expect(401);

    // Logout records event for authenticated user.
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookieHeader)
      .expect(200);

    // Forgot + reset password records both lifecycle events.
    await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: credentials.email })
      .expect(200);
    assert.equal(developmentEmailOutbox.length, 1);
    const resetToken = developmentEmailOutbox[0].resetUrl.split('/').pop();
    await request(app)
      .post(`/api/auth/reset-password/${resetToken}`)
      .send({ password: 'NewPassword123!' })
      .expect(200);

    const allLogs = await listAllAuditLogs({ limit: 50 });
    const actions = allLogs.logs.map((l) => l.action);

    assert.ok(actions.includes('auth.register'));
    assert.ok(actions.includes('auth.login.success'));
    assert.ok(actions.includes('auth.login.failed'));
    assert.ok(actions.includes('auth.logout'));
    assert.ok(actions.includes('auth.password_reset.requested'));
    assert.ok(actions.includes('auth.password_reset.completed'));

    const failedLog = allLogs.logs.find((l) => l.action === 'auth.login.failed');
    assert.equal(failedLog.actor, null);
    assert.equal(failedLog.status, 'failure');
    assert.equal(failedLog.actorEmail, credentials.email);

    // None of the logs should leak passwords or tokens.
    for (const log of allLogs.logs) {
      const serialized = JSON.stringify(log.metadata);
      assert.ok(!serialized.includes(credentials.password));
      assert.ok(!serialized.includes(resetToken));
      assert.ok(!serialized.includes('NewPassword123!'));
    }

    assert.ok(user.id);
  });

  it('Records website create, update, delete and subscription upgrade events scoped to the user', async () => {
    const userA = await registerAndLogin();
    const userB = await registerAndLogin();

    // Upgrade subscription (dev/test simulation).
    await request(app)
      .post('/api/subscriptions/upgrade')
      .set('Cookie', userA.cookieHeader)
      .send({ plan: 'pro', billingCycle: 'monthly' })
      .expect(200);

    // Use a public IP literal so this test does not depend on outbound DNS.
    const created = (
      await request(app)
        .post('/api/websites')
        .set('Cookie', userA.cookieHeader)
        .send({ name: 'Public Site', url: 'https://93.184.216.34' })
        .expect(201)
    ).body.data.website;

    await request(app)
      .patch(`/api/websites/${created.id}`)
      .set('Cookie', userA.cookieHeader)
      .send({ name: 'Public Site v2' })
      .expect(200);

    await request(app)
      .delete(`/api/websites/${created.id}`)
      .set('Cookie', userA.cookieHeader)
      .expect(200);

    // User A sees own website & subscription events.
    const aRes = await request(app)
      .get('/api/audit-logs?limit=50')
      .set('Cookie', userA.cookieHeader)
      .expect(200);
    const aActions = aRes.body.data.logs.map((l) => l.action);
    assert.ok(aActions.includes('subscription.upgraded'));
    assert.ok(aActions.includes('website.created'));
    assert.ok(aActions.includes('website.updated'));
    assert.ok(aActions.includes('website.deleted'));
    assert.ok(aRes.body.data.logs.every((l) => l.actor === userA.user.id));

    // User B cannot see User A's audit logs (strict isolation).
    const bRes = await request(app)
      .get('/api/audit-logs?limit=50')
      .set('Cookie', userB.cookieHeader)
      .expect(200);
    assert.ok(bRes.body.data.logs.every((l) => l.actor === userB.user.id));
    assert.ok(!bRes.body.data.logs.some((l) => l.action.startsWith('website.')));
    assert.ok(!bRes.body.data.logs.some((l) => l.action === 'subscription.upgraded'));
  });

  it('Supports filtering, pagination, and rejects invalid query params', async () => {
    const { user, cookieHeader } = await registerAndLogin();

    for (let i = 0; i < 5; i++) {
      await recordAuditLog({
        actor: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        action: `website.custom_${i}`,
        resourceType: 'website',
        status: i % 2 === 0 ? 'success' : 'failure',
      });
    }

    const page1 = await request(app)
      .get('/api/audit-logs?resourceType=website&page=1&limit=2')
      .set('Cookie', cookieHeader)
      .expect(200);
    assert.equal(page1.body.data.logs.length, 2);
    assert.equal(page1.body.data.pagination.total, 5);
    assert.equal(page1.body.data.pagination.totalPages, 3);

    const failureOnly = await request(app)
      .get('/api/audit-logs?resourceType=website&status=failure')
      .set('Cookie', cookieHeader)
      .expect(200);
    assert.equal(failureOnly.body.data.logs.length, 2);
    assert.ok(failureOnly.body.data.logs.every((l) => l.status === 'failure'));

    await request(app)
      .get('/api/audit-logs?resourceType=invalid_type')
      .set('Cookie', cookieHeader)
      .expect(400);

    await request(app)
      .get('/api/audit-logs?limit=500')
      .set('Cookie', cookieHeader)
      .expect(400);
  });
});
