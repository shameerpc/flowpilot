import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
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
const { env } = await import('../src/config/env.js');
const { default: User } = await import('../src/models/User.js');
const { default: RefreshToken } = await import('../src/models/RefreshToken.js');
const { default: bcrypt } = await import('bcryptjs');
const { default: jwt } = await import('jsonwebtoken');
const { default: mongoose } = await import('mongoose');

const VALID_USER = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  password: 'Password123!',
};

const EXPECTED_SAFE_USER_KEYS = [
  'createdAt',
  'email',
  'id',
  'isActive',
  'name',
  'role',
  'subscriptionPlan',
  'updatedAt',
].sort();

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

const getSetCookie = (res, cookieName) => {
  const cookies = res.headers['set-cookie'] || [];
  return cookies.find((cookie) => cookie.startsWith(`${cookieName}=`));
};

const getCookieValue = (res, cookieName) => {
  const cookie = getSetCookie(res, cookieName);
  assert.ok(cookie, `Expected ${cookieName} cookie to be set`);
  return cookie.slice(`${cookieName}=`.length).split(';')[0];
};

const registerValidUser = (overrides = {}) =>
  request(app)
    .post('/api/auth/register')
    .send({ ...VALID_USER, ...overrides });

let mongoServer;

describe('FlowPilot health and authentication APIs', { concurrency: false }, () => {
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

    await User.syncIndexes();
    await RefreshToken.syncIndexes();
  });

  beforeEach(async () => {
    await User.deleteMany({});
    await RefreshToken.deleteMany({});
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

  it('Creates unique indexes for email/tokenHash and a TTL index for token expiry', async () => {
    const userIndexes = await User.collection.indexes();
    const tokenIndexes = await RefreshToken.collection.indexes();

    assert.ok(userIndexes.some((index) => index.key.email === 1 && index.unique === true));
    assert.ok(
      tokenIndexes.some((index) => index.key.tokenHash === 1 && index.unique === true)
    );
    assert.ok(
      tokenIndexes.some(
        (index) => index.key.expiresAt === 1 && index.expireAfterSeconds === 0
      )
    );
  });

  it('GET /api/health returns health status, Helmet headers, and CORS headers', async () => {
    const res = await request(app)
      .get('/api/health')
      .set('Origin', env.clientUrl)
      .expect(200);

    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, 'ok');
    assert.equal(res.body.data.database, 'connected');
    assert.equal(res.headers['access-control-allow-origin'], env.clientUrl);
    assert.equal(res.headers['access-control-allow-credentials'], 'true');
    assert.ok(res.headers['content-security-policy']);
    assert.equal(res.headers['x-powered-by'], undefined);

    const preflight = await request(app)
      .options('/api/auth/login')
      .set('Origin', env.clientUrl)
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);

    assert.equal(preflight.headers['access-control-allow-origin'], env.clientUrl);
  });

  it('POST /api/auth/register hashes the password, normalizes email, and returns safe user data', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        ...VALID_USER,
        email: '  Ada@Example.COM ',
        role: 'admin',
        isActive: false,
        subscriptionPlan: 'enterprise',
      })
      .expect(201);

    assert.equal(res.body.success, true);
    assert.equal(res.body.data.user.email, 'ada@example.com');
    assert.equal(res.body.data.user.name, 'Ada Lovelace');
    assert.equal(res.body.data.user.role, 'user');
    assert.equal(res.body.data.user.isActive, true);
    assert.equal(res.body.data.user.subscriptionPlan, 'free');
    assert.deepEqual(Object.keys(res.body.data.user).sort(), EXPECTED_SAFE_USER_KEYS);
    assert.ok(!JSON.stringify(res.body).includes(VALID_USER.password));

    const storedUser = await User.findOne({ email: 'ada@example.com' }).select('+password');
    assert.ok(storedUser);
    assert.notEqual(storedUser.password, VALID_USER.password);
    assert.equal(await bcrypt.compare(VALID_USER.password, storedUser.password), true);

    const defaultSelectedUser = await User.findById(storedUser._id);
    assert.equal(defaultSelectedUser.password, undefined);
  });

  it('POST /api/auth/register returns 400 with field details for invalid input', async () => {
    const invalidCases = [
      { ...VALID_USER, name: 'A' },
      { ...VALID_USER, email: 'not-an-email' },
      { ...VALID_USER, password: 'short' },
      { email: VALID_USER.email, password: VALID_USER.password },
    ];

    for (const body of invalidCases) {
      const res = await request(app)
        .post('/api/auth/register')
        .send(body)
        .expect(400);

      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 'VALIDATION_ERROR');
      assert.ok(Array.isArray(res.body.errors));
      assert.ok(res.body.errors.length > 0);
    }

    assert.equal(await User.countDocuments(), 0);
  });

  it('POST /api/auth/register rejects duplicate emails and handles concurrent duplicates', async () => {
    await registerValidUser().expect(201);

    const duplicate = await registerValidUser({ email: 'ADA@example.com' }).expect(409);
    assert.equal(duplicate.body.code, 'EMAIL_EXISTS');

    await User.deleteMany({});

    const concurrentResults = await Promise.all([
      registerValidUser(),
      registerValidUser({ name: 'Grace Hopper' }),
    ]);

    assert.deepEqual(
      concurrentResults.map((res) => res.status).sort(),
      [201, 409]
    );
    assert.equal(await User.countDocuments(), 1);
  });

  it('POST /api/auth/login validates input and returns generic errors for invalid credentials', async () => {
    await registerValidUser();

    const badEmail = await request(app)
      .post('/api/auth/login')
      .send({ email: 'invalid', password: VALID_USER.password })
      .expect(400);
    assert.equal(badEmail.body.code, 'VALIDATION_ERROR');

    const wrongPassword = await request(app)
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: 'WrongPassword123!' })
      .expect(401);

    const unknownUser = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: VALID_USER.password })
      .expect(401);

    assert.equal(wrongPassword.body.code, 'INVALID_CREDENTIALS');
    assert.equal(unknownUser.body.code, 'INVALID_CREDENTIALS');
    assert.equal(wrongPassword.body.message, unknownUser.body.message);
    assert.deepEqual(wrongPassword.headers['set-cookie'], undefined);
  });

  it('POST /api/auth/login issues HTTP-only cookies and stores only a hashed refresh token', async () => {
    const registerRes = await registerValidUser().expect(201);
    const userId = registerRes.body.data.user.id;

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ADA@Example.com', password: VALID_USER.password })
      .expect(200);

    assert.equal(res.body.success, true);
    assert.deepEqual(Object.keys(res.body.data.user).sort(), EXPECTED_SAFE_USER_KEYS);
    assert.equal(res.body.data.user.id, userId);
    assert.equal(res.body.data.accessToken, undefined);
    assert.equal(res.body.data.refreshToken, undefined);

    const accessCookie = getSetCookie(res, 'accessToken');
    const refreshCookie = getSetCookie(res, 'refreshToken');
    assert.match(accessCookie, /HttpOnly/i);
    assert.match(accessCookie, /Path=\//i);
    assert.match(accessCookie, /SameSite=Lax/i);
    assert.doesNotMatch(accessCookie, /Secure/i);
    assert.match(refreshCookie, /HttpOnly/i);
    assert.match(refreshCookie, /Path=\/api\/auth/i);
    assert.match(refreshCookie, /SameSite=Lax/i);

    const accessToken = getCookieValue(res, 'accessToken');
    const refreshToken = getCookieValue(res, 'refreshToken');
    const decodedRefresh = jwt.verify(refreshToken, env.jwtRefreshSecret);

    assert.equal(decodedRefresh.sub, userId);
    assert.ok(decodedRefresh.jti);

    const tokenDocs = await RefreshToken.find();
    assert.equal(tokenDocs.length, 1);
    const storedToken = tokenDocs[0];
    assert.equal(storedToken.user.toString(), userId);
    assert.equal(storedToken.tokenHash, undefined);
    assert.equal(storedToken.isRevoked, false);
    assert.equal(storedToken.revokedAt, null);
    assert.equal(storedToken.expiresAt.getTime(), decodedRefresh.exp * 1000);

    const rawStoredToken = await RefreshToken.findById(storedToken._id).select('+tokenHash');
    assert.equal(rawStoredToken.tokenHash, sha256(refreshToken));
    assert.notEqual(rawStoredToken.tokenHash, refreshToken);
  });

  it('GET /api/auth/me supports HTTP-only cookie auth and Bearer tokens', async () => {
    await registerValidUser();
    const agent = request.agent(app);

    await agent
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: VALID_USER.password })
      .expect(200);

    const cookieProfile = await agent.get('/api/auth/me').expect(200);
    assert.equal(cookieProfile.body.data.user.email, VALID_USER.email);
    assert.deepEqual(
      Object.keys(cookieProfile.body.data.user).sort(),
      EXPECTED_SAFE_USER_KEYS
    );

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: VALID_USER.password })
      .expect(200);
    const accessToken = getCookieValue(loginRes, 'accessToken');

    const bearerProfile = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    assert.equal(bearerProfile.body.data.user.id, cookieProfile.body.data.user.id);
  });

  it('GET /api/auth/me rejects missing, invalid, expired, and orphaned tokens', async () => {
    const registerRes = await registerValidUser().expect(201);
    const userId = registerRes.body.data.user.id;

    const missing = await request(app).get('/api/auth/me').expect(401);
    assert.equal(missing.body.code, 'UNAUTHORIZED');

    const invalid = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not.a.valid.token')
      .expect(401);
    assert.equal(invalid.body.code, 'INVALID_TOKEN');

    const expiredToken = jwt.sign({ sub: userId }, env.jwtAccessSecret, { expiresIn: -10 });
    const expired = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`)
      .expect(401);
    assert.equal(expired.body.code, 'TOKEN_EXPIRED');

    const wrongSecretToken = jwt.sign({ sub: userId }, 'wrong-secret', { expiresIn: '15m' });
    const wrongSecret = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${wrongSecretToken}`)
      .expect(401);
    assert.equal(wrongSecret.body.code, 'INVALID_TOKEN');

    await User.deleteMany({ email: VALID_USER.email });
    const orphanedToken = jwt.sign({ sub: userId }, env.jwtAccessSecret, { expiresIn: '15m' });
    const orphaned = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${orphanedToken}`)
      .expect(401);
    assert.equal(orphaned.body.code, 'UNAUTHORIZED');
  });

  it('Rejects disabled accounts at login and on protected routes', async () => {
    const registerRes = await registerValidUser().expect(201);
    const userId = registerRes.body.data.user.id;

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: VALID_USER.password })
      .expect(200);
    const accessToken = getCookieValue(loginRes, 'accessToken');

    await User.updateOne({ _id: userId }, { $set: { isActive: false } });

    const disabledLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: VALID_USER.password })
      .expect(403);
    assert.equal(disabledLogin.body.code, 'ACCOUNT_DISABLED');

    const disabledProfile = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(403);
    assert.equal(disabledProfile.body.code, 'ACCOUNT_DISABLED');
  });

  it('POST /api/auth/logout revokes the refresh token, clears cookies, and is idempotent', async () => {
    await registerValidUser();
    const agent = request.agent(app);

    await agent
      .post('/api/auth/login')
      .send({ email: VALID_USER.email, password: VALID_USER.password })
      .expect(200);

    const storedBeforeLogout = await RefreshToken.findOne();
    assert.equal(storedBeforeLogout.isRevoked, false);

    const logoutRes = await agent.post('/api/auth/logout').expect(200);
    assert.equal(logoutRes.body.success, true);

    const clearedAccess = getSetCookie(logoutRes, 'accessToken');
    const clearedRefresh = getSetCookie(logoutRes, 'refreshToken');
    assert.match(clearedAccess, /Path=\//i);
    assert.match(clearedRefresh, /Path=\/api\/auth/i);
    assert.match(clearedAccess, /Expires=Thu, 01 Jan 1970/i);
    assert.match(clearedRefresh, /Expires=Thu, 01 Jan 1970/i);

    const storedAfterLogout = await RefreshToken.findById(storedBeforeLogout._id);
    assert.equal(storedAfterLogout.isRevoked, true);
    assert.ok(storedAfterLogout.revokedAt instanceof Date);

    const profileAfterLogout = await agent.get('/api/auth/me').expect(401);
    assert.equal(profileAfterLogout.body.code, 'UNAUTHORIZED');

    await request(app).post('/api/auth/logout').expect(200);
  });

  it('POST /api/auth/logout revokes a refresh token even after its JWT has expired', async () => {
    const registerRes = await registerValidUser().expect(201);
    const userId = registerRes.body.data.user.id;
    const expiredRefreshToken = jwt.sign(
      { sub: userId, jti: crypto.randomUUID() },
      env.jwtRefreshSecret,
      { expiresIn: -60 }
    );

    const doc = await RefreshToken.create({
      user: userId,
      tokenHash: sha256(expiredRefreshToken),
      expiresAt: new Date(Date.now() + 60_000),
    });

    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `refreshToken=${expiredRefreshToken}`)
      .expect(200);

    const revokedDoc = await RefreshToken.findById(doc._id);
    assert.equal(revokedDoc.isRevoked, true);
  });

  it('Returns consistent 404 and malformed JSON errors', async () => {
    const notFound = await request(app).get('/api/not-a-route').expect(404);
    assert.deepEqual(Object.keys(notFound.body).sort(), ['code', 'message', 'success']);
    assert.equal(notFound.body.code, 'ROUTE_NOT_FOUND');

    const badJson = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":')
      .expect(400);

    assert.equal(badJson.body.success, false);
    assert.equal(badJson.body.code, 'INVALID_JSON');
  });
});
