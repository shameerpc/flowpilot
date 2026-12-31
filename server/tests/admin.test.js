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
const { default: Website } = await import('../src/models/Website.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Payment } = await import('../src/models/Payment.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { default: JobLock } = await import('../src/models/JobLock.js');

let mongoServer;

const registerAndLogin = async ({ role = 'user', name = 'Test User' } = {}) => {
  const credentials = {
    name,
    email: `adm_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
  };

  const regRes = await request(app).post('/api/auth/register').send(credentials).expect(201);
  const userId = regRes.body.data.user.id;

  if (role === 'admin') {
    await User.updateOne({ _id: userId }, { $set: { role: 'admin' } });
  }

  const loginRes = await request(app)
    .post('/api/auth/login')
    .send({ email: credentials.email, password: credentials.password })
    .expect(200);

  const cookieHeader = (loginRes.headers['set-cookie'] || [])
    .map((c) => c.split(';')[0])
    .join('; ');

  return { user: { ...regRes.body.data.user, role }, cookieHeader, credentials };
};

describe('Admin Dashboard RBAC and APIs', { concurrency: false }, () => {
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
      Website.syncIndexes(),
      Subscription.syncIndexes(),
      Payment.syncIndexes(),
      AuditLog.syncIndexes(),
      JobLock.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      RefreshToken.deleteMany({}),
      Website.deleteMany({}),
      Subscription.deleteMany({}),
      Payment.deleteMany({}),
      AuditLog.deleteMany({}),
      JobLock.deleteMany({}),
    ]);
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

  it('Rejects unauthenticated requests with 401 and ordinary users with 403 on all admin routes', async () => {
    const regular = await registerAndLogin({ role: 'user' });
    const fakeId = new mongoose.Types.ObjectId().toString();

    const endpoints = [
      ['get', '/api/admin/overview'],
      ['get', '/api/admin/users'],
      ['get', `/api/admin/users/${fakeId}`],
      ['patch', `/api/admin/users/${fakeId}/status`],
      ['get', '/api/admin/websites'],
      ['get', '/api/admin/subscriptions'],
      ['get', '/api/admin/payments'],
      ['get', '/api/admin/audit-logs'],
      ['get', '/api/admin/cron-status'],
    ];

    for (const [method, url] of endpoints) {
      await request(app)[method](url).expect(401);
      const res = await request(app)[method](url)
        .set('Cookie', regular.cookieHeader)
        .send(method === 'patch' ? { isActive: false } : undefined)
        .expect(403);
      assert.equal(res.body.code, 'FORBIDDEN');
    }
  });

  it('Returns overview metrics, user search/pagination, and strips sensitive fields', async () => {
    const admin = await registerAndLogin({ role: 'admin', name: 'Site Admin' });
    const alice = await registerAndLogin({ role: 'user', name: 'Alice Wonderland' });
    const bob = await registerAndLogin({ role: 'user', name: 'Bob Builder' });

    await Subscription.create([
      { user: alice.user.id, plan: 'pro', status: 'active', billingCycle: 'monthly' },
      { user: bob.user.id, plan: 'business', status: 'active', billingCycle: 'yearly' },
    ]);

    await Website.create({
      user: alice.user.id,
      name: 'Alice Blog',
      url: 'https://93.184.216.34',
      normalizedUrl: 'https://93.184.216.34',
      status: 'active',
      verificationStatus: 'verified',
    });

    await Payment.create([
      {
        user: alice.user.id,
        plan: 'pro',
        billingCycle: 'monthly',
        amount: 49900,
        currency: 'INR',
        razorpayOrderId: 'order_adm_1',
        razorpayPaymentId: 'pay_adm_1',
        receipt: 'rcpt_1',
        status: 'paid',
        signatureVerified: true,
        paidAt: new Date(),
      },
      {
        user: bob.user.id,
        plan: 'business',
        billingCycle: 'yearly',
        amount: 1499000,
        currency: 'INR',
        razorpayOrderId: 'order_adm_2',
        receipt: 'rcpt_2',
        status: 'failed',
      },
    ]);

    const overviewRes = await request(app)
      .get('/api/admin/overview')
      .set('Cookie', admin.cookieHeader)
      .expect(200);
    const ov = overviewRes.body.data.overview;
    assert.equal(ov.users.total, 3);
    assert.equal(ov.users.admins, 1);
    assert.equal(ov.websites.total, 1);
    assert.equal(ov.websites.verified, 1);
    assert.equal(ov.subscriptions.pro, 1);
    assert.equal(ov.subscriptions.business, 1);
    assert.equal(ov.payments.paid, 1);
    assert.equal(ov.payments.failed, 1);
    assert.equal(ov.payments.revenuePaise, 49900);

    // Search + pagination
    const searchRes = await request(app)
      .get('/api/admin/users?search=Alice&page=1&limit=10')
      .set('Cookie', admin.cookieHeader)
      .expect(200);
    assert.equal(searchRes.body.data.users.length, 1);
    assert.equal(searchRes.body.data.users[0].email, alice.user.email);
    assert.equal(searchRes.body.data.users[0].password, undefined);
    assert.equal(searchRes.body.data.users[0].passwordResetTokenHash, undefined);

    // User detail never leaks password/reset tokens
    const detailRes = await request(app)
      .get(`/api/admin/users/${alice.user.id}`)
      .set('Cookie', admin.cookieHeader)
      .expect(200);
    assert.equal(detailRes.body.data.stats.websiteCount, 1);
    assert.equal(detailRes.body.data.stats.paymentCount, 1);
    assert.equal(detailRes.body.data.user.password, undefined);

    // Payments list never leaks receipt/secrets
    const payRes = await request(app)
      .get('/api/admin/payments')
      .set('Cookie', admin.cookieHeader)
      .expect(200);
    assert.equal(payRes.body.data.payments.length, 2);
    assert.equal(payRes.body.data.payments[0].receipt, undefined);
  });

  it('Prevents admin self-disable, revokes sessions on deactivate, and logs admin audit actions', async () => {
    const admin = await registerAndLogin({ role: 'admin' });
    const target = await registerAndLogin({ role: 'user' });

    // Self-disable blocked
    const selfRes = await request(app)
      .patch(`/api/admin/users/${admin.user.id}/status`)
      .set('Cookie', admin.cookieHeader)
      .send({ isActive: false })
      .expect(400);
    assert.equal(selfRes.body.code, 'CANNOT_DISABLE_SELF');

    // Disable target user -> revokes refresh tokens + logs audit event
    const deactivateRes = await request(app)
      .patch(`/api/admin/users/${target.user.id}/status`)
      .set('Cookie', admin.cookieHeader)
      .send({ isActive: false })
      .expect(200);
    assert.equal(deactivateRes.body.data.user.isActive, false);
    assert.ok(deactivateRes.body.data.revokedSessions >= 1);

    const activeTokens = await RefreshToken.countDocuments({
      user: target.user.id,
      isRevoked: false,
    });
    assert.equal(activeTokens, 0);

    // Deactivated user is rejected on protected routes
    await request(app).get('/api/auth/me').set('Cookie', target.cookieHeader).expect(403);

    // Re-activate user
    const activateRes = await request(app)
      .patch(`/api/admin/users/${target.user.id}/status`)
      .set('Cookie', admin.cookieHeader)
      .send({ isActive: true })
      .expect(200);
    assert.equal(activateRes.body.data.user.isActive, true);

    // Admin audit logs include both actions
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action=admin.user_')
      .set('Cookie', admin.cookieHeader)
      .expect(200);
    const actions = auditRes.body.data.logs.map((l) => l.action);
    assert.ok(actions.includes('admin.user_deactivated'));
    assert.ok(actions.includes('admin.user_activated'));
  });

  it('Exposes cron status and JobLock metadata without leaking lockToken', async () => {
    const admin = await registerAndLogin({ role: 'admin' });

    await JobLock.create({
      jobName: 'expire_subscriptions',
      lockToken: 'secret-internal-lock-token',
      lockedBy: 'render-worker-1:42',
      lockUntil: new Date(Date.now() + 60_000),
      lastStatus: 'success',
      runCount: 7,
      lastCompletedAt: new Date(),
    });

    const res = await request(app)
      .get('/api/admin/cron-status')
      .set('Cookie', admin.cookieHeader)
      .expect(200);

    const cron = res.body.data.cron;
    assert.equal(cron.timezone, 'UTC');
    const expireJob = cron.jobs.find((j) => j.name === 'expire_subscriptions');
    assert.ok(expireJob);
    assert.equal(expireJob.runCount, 7);
    assert.equal(expireJob.isLocked, true);
    assert.equal(expireJob.lockToken, undefined);
    assert.ok(!JSON.stringify(res.body).includes('secret-internal-lock-token'));
  });
});
