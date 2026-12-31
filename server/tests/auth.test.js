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
const {
  developmentEmailOutbox,
  sendPasswordResetEmail,
} = await import('../src/services/emailService.js');
const {
  forgotPasswordLimiter,
  FORGOT_PASSWORD_RATE_LIMIT,
} = await import('../src/middleware/rateLimitMiddleware.js');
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
    developmentEmailOutbox.length = 0;
    await Promise.all([
      forgotPasswordLimiter.resetKey('127.0.0.1'),
      forgotPasswordLimiter.resetKey('::1'),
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

  describe('POST /api/auth/refresh', () => {
    const loginAndGetTokens = async () => {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);

      return {
        user: res.body.data.user,
        accessToken: getCookieValue(res, 'accessToken'),
        refreshToken: getCookieValue(res, 'refreshToken'),
      };
    };

    const postRefresh = (refreshToken) => {
      const req = request(app).post('/api/auth/refresh');
      return refreshToken === undefined
        ? req
        : req.set('Cookie', `refreshToken=${encodeURIComponent(refreshToken)}`);
    };

    const assertCookiesCleared = (res) => {
      const clearedAccess = getSetCookie(res, 'accessToken');
      const clearedRefresh = getSetCookie(res, 'refreshToken');
      assert.ok(clearedAccess, 'Expected accessToken cookie to be cleared');
      assert.ok(clearedRefresh, 'Expected refreshToken cookie to be cleared');
      assert.match(clearedAccess, /Expires=Thu, 01 Jan 1970/i);
      assert.match(clearedRefresh, /Expires=Thu, 01 Jan 1970/i);
    };

    it('Rotates tokens on successful refresh, sets secure cookies, and stores only hashes', async () => {
      await registerValidUser();
      const before = await loginAndGetTokens();

      const res = await postRefresh(before.refreshToken).expect(200);

      assert.equal(res.body.success, true);
      assert.deepEqual(Object.keys(res.body.data.user).sort(), EXPECTED_SAFE_USER_KEYS);
      assert.equal(res.body.data.user.id, before.user.id);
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

      const newAccessToken = getCookieValue(res, 'accessToken');
      const newRefreshToken = getCookieValue(res, 'refreshToken');
      assert.ok(newAccessToken && newRefreshToken);
      assert.notEqual(newRefreshToken, before.refreshToken);
      assert.ok(!JSON.stringify(res.body).includes(newAccessToken));
      assert.ok(!JSON.stringify(res.body).includes(newRefreshToken));

      const decodedRefresh = jwt.verify(newRefreshToken, env.jwtRefreshSecret);
      assert.equal(decodedRefresh.sub, before.user.id);
      assert.equal(decodedRefresh.tokenType, 'refresh');

      const allDocs = await RefreshToken.find().select('+tokenHash');
      assert.equal(allDocs.length, 2);
      const newDoc = allDocs.find((doc) => doc.tokenHash === sha256(newRefreshToken));
      assert.ok(newDoc, 'Expected new refresh token hash to be stored in MongoDB');
      assert.equal(newDoc.isRevoked, false);
      assert.equal(newDoc.tokenHash, sha256(newRefreshToken));
      assert.notEqual(newDoc.tokenHash, newRefreshToken);
      assert.equal(newDoc.expiresAt.getTime(), decodedRefresh.exp * 1000);

      const profile = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `accessToken=${newAccessToken}`)
        .expect(200);
      assert.equal(profile.body.data.user.id, before.user.id);
    });

    it('Rejects missing refresh cookie and non-refresh-only cookies without issuing tokens', async () => {
      await registerValidUser();
      const { accessToken } = await loginAndGetTokens();
      const countBefore = await RefreshToken.countDocuments({ isRevoked: false });

      const missing = await postRefresh(undefined).expect(401);
      assert.equal(missing.body.success, false);
      assert.equal(missing.body.code, 'UNAUTHORIZED');
      assertCookiesCleared(missing);

      const nonStringCookie = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', 'refreshToken=' + encodeURIComponent('j:{"x":1}'))
        .expect(401);
      assert.equal(nonStringCookie.body.code, 'UNAUTHORIZED');
      assertCookiesCleared(nonStringCookie);

      const onlyAccess = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `accessToken=${accessToken}`)
        .expect(401);
      assert.equal(onlyAccess.body.code, 'UNAUTHORIZED');
      assertCookiesCleared(onlyAccess);

      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), countBefore);
    });

    it('Rejects invalid refresh tokens (garbage, wrong secret, unknown hash) and clears cookies', async () => {
      await registerValidUser();
      const { user } = await loginAndGetTokens();
      assert.ok(user.id);

      const unknownHashToken = jwt.sign(
        { sub: user.id, jti: crypto.randomUUID(), tokenType: 'refresh' },
        env.jwtRefreshSecret,
        { algorithm: 'HS256', expiresIn: '7d' }
      );

      const invalidTokens = [
        'not.a.valid.token',
        jwt.sign(
          { sub: user.id, jti: crypto.randomUUID(), tokenType: 'refresh' },
          'wrong-refresh-secret-at-least-32-bytes-long',
          { expiresIn: '7d' }
        ),
        unknownHashToken,
      ];

      for (const badToken of invalidTokens) {
        const res = await postRefresh(badToken).expect(401);
        assert.equal(res.body.success, false);
        assert.equal(res.body.code, 'INVALID_TOKEN');
        assert.equal(res.body.data, undefined);
        assertCookiesCleared(res);
      }

      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 1);
    });

    it('Rejects tokens with a missing or non-refresh tokenType claim', async () => {
      await registerValidUser();
      const { user, refreshToken: validRefresh, accessToken } = await loginAndGetTokens();
      assert.ok(accessToken);

      const wrongTypeTokens = [
        accessToken, // access JWT signed with the access secret
        jwt.sign(
          { sub: user.id, jti: crypto.randomUUID(), tokenType: 'access' },
          env.jwtRefreshSecret,
          { algorithm: 'HS256', expiresIn: '7d' }
        ),
        jwt.sign(
          { sub: user.id, jti: crypto.randomUUID() },
          env.jwtRefreshSecret,
          { algorithm: 'HS256', expiresIn: '7d' }
        ),
      ];

      for (const token of wrongTypeTokens) {
        const res = await postRefresh(token).expect(401);
        assert.equal(res.body.code, 'INVALID_TOKEN');
        assertCookiesCleared(res);
      }

      // Original valid refresh token was not consumed by invalid-type attempts.
      const storedOriginal = await RefreshToken.findOne({ tokenHash: sha256(validRefresh) }).select('+tokenHash');
      assert.equal(storedOriginal.isRevoked, false);
    });

    it('Rejects expired refresh tokens safely and marks stored expired tokens revoked', async () => {
      await registerValidUser();
      const { user } = await loginAndGetTokens();
      const userId = user.id;

      // Clean login token so only expired tokens are asserted below.
      await RefreshToken.deleteMany({});

      const expiredToken = jwt.sign(
        { sub: userId, jti: crypto.randomUUID(), tokenType: 'refresh' },
        env.jwtRefreshSecret,
        { algorithm: 'HS256', expiresIn: -60 }
      );
      const doc = await RefreshToken.create({
        user: userId,
        tokenHash: sha256(expiredToken),
        expiresAt: new Date(Date.now() - 60_000),
      });

      const res = await postRefresh(expiredToken).expect(401);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 'TOKEN_EXPIRED');
      assert.equal(res.body.data, undefined);
      assertCookiesCleared(res);

      const reloaded = await RefreshToken.findById(doc._id);
      assert.equal(reloaded.isRevoked, true);
      assert.ok(reloaded.revokedAt instanceof Date);
      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 0);
    });

    it('Rejects refresh when expiresAt in DB has passed even if JWT exp has not', async () => {
      await registerValidUser();
      const { user } = await loginAndGetTokens();
      await RefreshToken.deleteMany({});

      const token = jwt.sign(
        { sub: user.id, jti: crypto.randomUUID(), tokenType: 'refresh' },
        env.jwtRefreshSecret,
        { algorithm: 'HS256', expiresIn: '1h' }
      );
      await RefreshToken.create({
        user: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() - 1_000),
      });

      const res = await postRefresh(token).expect(401);
      assert.equal(res.body.code, 'TOKEN_EXPIRED');
      assertCookiesCleared(res);
      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 0);
    });

    it('Rejects inactive users without issuing tokens or rotating cookies', async () => {
      await registerValidUser();
      const { user, refreshToken } = await loginAndGetTokens();

      await User.updateOne({ _id: user.id }, { $set: { isActive: false } });

      const res = await postRefresh(refreshToken).expect(403);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 'ACCOUNT_DISABLED');
      assert.equal(res.body.data, undefined);
      assertCookiesCleared(res);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);
    });

    it('Rejects refresh tokens belonging to a deleted user', async () => {
      await registerValidUser();
      const { user, refreshToken } = await loginAndGetTokens();

      await User.deleteMany({ _id: user.id });

      const res = await postRefresh(refreshToken).expect(401);
      assert.equal(res.body.code, 'UNAUTHORIZED');
      assertCookiesCleared(res);
      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 0);
    });

    it('Revokes the previous token and records its successor hash when rotation succeeds', async () => {
      await registerValidUser();
      const { user, refreshToken: oldRefresh } = await loginAndGetTokens();

      const res = await postRefresh(oldRefresh).expect(200);
      const newRefresh = getCookieValue(res, 'refreshToken');
      const newAccess = getCookieValue(res, 'accessToken');

      const docs = await RefreshToken.find({ user: user.id }).select('+tokenHash');
      assert.equal(docs.length, 2);

      const oldDoc = docs.find((doc) => doc.tokenHash === sha256(oldRefresh));
      const newDoc = docs.find((doc) => doc.tokenHash === sha256(newRefresh));

      assert.ok(oldDoc && newDoc);
      assert.equal(oldDoc.isRevoked, true);
      assert.ok(oldDoc.revokedAt instanceof Date);
      assert.equal(oldDoc.replacedByTokenHash, sha256(newRefresh));
      assert.equal(oldDoc.replacedByTokenHash, newDoc.tokenHash);

      assert.equal(newDoc.isRevoked, false);
      assert.equal(newDoc.revokedAt, null);

      // Old access token is stateless, but new access token authenticates the user cleanly.
      assert.ok(newAccess);
    });

    it('Issues new tokens that are valid for /me and can be rotated again', async () => {
      await registerValidUser();
      const agent = request.agent(app);

      await agent
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);

      const refreshOne = await agent.post('/api/auth/refresh').expect(200);
      assert.equal(refreshOne.body.data.user.email, VALID_USER.email);

      const meOne = await agent.get('/api/auth/me').expect(200);
      assert.equal(meOne.body.data.user.email, VALID_USER.email);

      // Second rotation using the rotated refresh token from the cookie jar.
      const refreshTwo = await agent.post('/api/auth/refresh').expect(200);
      assert.equal(refreshTwo.body.data.user.email, VALID_USER.email);

      const tokens = await RefreshToken.find();
      assert.equal(tokens.length, 3);
      assert.equal(tokens.filter((doc) => doc.isRevoked).length, 2);
      assert.equal(tokens.filter((doc) => !doc.isRevoked).length, 1);

      const decodedFirstRefresh = jwt.verify(refreshOne.headers['set-cookie']
        .find((c) => c.startsWith('refreshToken='))
        .slice('refreshToken='.length)
        .split(';')[0], env.jwtRefreshSecret);
      assert.equal(decodedFirstRefresh.tokenType, 'refresh');
    });

    it('Detects reuse of an old rotated refresh token and revokes the token family', async () => {
      await registerValidUser();
      const { user, refreshToken: firstToken } = await loginAndGetTokens();

      const firstRotation = await postRefresh(firstToken).expect(200);
      const secondToken = getCookieValue(firstRotation, 'refreshToken');

      // Replaying the rotated (already revoked) first token must fail and revoke family.
      const reuse = await postRefresh(firstToken).expect(401);
      assert.equal(reuse.body.success, false);
      assert.equal(reuse.body.code, 'INVALID_TOKEN');
      assert.equal(reuse.body.data, undefined);
      assertCookiesCleared(reuse);
      assert.ok(!JSON.stringify(reuse.body).includes(secondToken));

      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);

      // Successor token is now revoked as part of family revocation, so it cannot refresh either.
      const afterFamilyRevoke = await postRefresh(secondToken).expect(401);
      assert.equal(afterFamilyRevoke.body.code, 'INVALID_TOKEN');
      assertCookiesCleared(afterFamilyRevoke);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);
    });

    it('Detects reuse of a logout-revoked refresh token and rejects it', async () => {
      await registerValidUser();
      const { user, refreshToken } = await loginAndGetTokens();

      await request(app)
        .post('/api/auth/logout')
        .set('Cookie', `refreshToken=${refreshToken}`)
        .expect(200);

      const res = await postRefresh(refreshToken).expect(401);
      assert.equal(res.body.code, 'INVALID_TOKEN');
      assertCookiesCleared(res);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);
    });

    it('Prevents concurrent requests from reusing the same refresh token and keeps winner token valid', async () => {
      await registerValidUser();
      const { user, refreshToken } = await loginAndGetTokens();

      const concurrentCount = 6;
      const results = await Promise.all(
        Array.from({ length: concurrentCount }, () => postRefresh(refreshToken))
      );

      // 1. Exactly one concurrent request succeeds; all losers get 401.
      const statuses = results.map((res) => res.status).sort();
      assert.deepEqual(statuses, [200, 401, 401, 401, 401, 401]);

      const winners = results.filter((res) => res.status === 200);
      const losers = results.filter((res) => res.status === 401);
      assert.equal(winners.length, 1);
      assert.equal(losers.length, concurrentCount - 1);

      const winnerRefresh = getCookieValue(winners[0], 'refreshToken');
      const winnerAccess = getCookieValue(winners[0], 'accessToken');
      assert.ok(winnerRefresh);
      assert.notEqual(winnerRefresh, refreshToken);

      for (const loser of losers) {
        assert.equal(loser.body.data, undefined);
        assertCookiesCleared(loser);
      }

      // Only the CAS winner ever inserts a successor document: original + 1 successor = 2 docs.
      const userDocs = await RefreshToken.find({ user: user.id }).select('+tokenHash');
      assert.equal(userDocs.length, 2);

      const originalDoc = userDocs.find((doc) => doc.tokenHash === sha256(refreshToken));
      const winnerDoc = userDocs.find((doc) => doc.tokenHash === sha256(winnerRefresh));
      assert.ok(originalDoc);
      assert.equal(originalDoc.isRevoked, true);
      assert.equal(originalDoc.replacedByTokenHash, sha256(winnerRefresh));

      // 2. Losers did not revoke the winner's newly issued refresh token.
      assert.ok(winnerDoc);
      assert.equal(winnerDoc.isRevoked, false);
      assert.equal(winnerDoc.replacedByTokenHash, null);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 1);

      const me = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `accessToken=${winnerAccess}`)
        .expect(200);
      assert.equal(me.body.data.user.id, user.id);

      // Winner's refresh token is genuinely usable for a subsequent rotation.
      const nextRotation = await postRefresh(winnerRefresh).expect(200);
      const nextRefresh = getCookieValue(nextRotation, 'refreshToken');
      assert.notEqual(nextRefresh, winnerRefresh);

      const afterWinnerRotation = await postRefresh(winnerRefresh).expect(401);
      assert.equal(afterWinnerRotation.body.code, 'INVALID_TOKEN');
      assert.ok(await User.findById(user.id));
    });

    it('Survives repeated concurrent bursts without revoking each winner token', async () => {
      await registerValidUser();
      const { user, refreshToken: firstToken } = await loginAndGetTokens();
      let currentToken = firstToken;

      for (let round = 0; round < 10; round++) {
        const results = await Promise.all(
          Array.from({ length: 6 }, () => postRefresh(currentToken))
        );

        assert.deepEqual(
          results.map((res) => res.status).sort(),
          [200, 401, 401, 401, 401, 401]
        );

        const winner = results.find((res) => res.status === 200);
        const nextToken = getCookieValue(winner, 'refreshToken');
        const nextDoc = await RefreshToken.findOne({ tokenHash: sha256(nextToken) }).select('+tokenHash');

        assert.ok(nextDoc, `Round ${round}: winner token hash missing`);
        assert.equal(nextDoc.isRevoked, false, `Round ${round}: winner token was revoked by losers`);
        assert.equal(
          await RefreshToken.countDocuments({ user: user.id, isRevoked: false }),
          1,
          `Round ${round}: expected exactly one active token after concurrent burst`
        );

        currentToken = nextToken;
      }

      // Replaying the original (now many rotations old) token still triggers family revocation.
      await postRefresh(firstToken).expect(401);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);
    });

    it('Revokes token family on a subsequent genuine replay after a concurrent burst', async () => {
      await registerValidUser();
      const { user, refreshToken: oldRefresh } = await loginAndGetTokens();

      // 1. Six simultaneous requests -> exactly one winner.
      const results = await Promise.all(
        Array.from({ length: 6 }, () => postRefresh(oldRefresh))
      );
      assert.deepEqual(
        results.map((res) => res.status).sort(),
        [200, 401, 401, 401, 401, 401]
      );
      const winner = results.find((res) => res.status === 200);
      const winnerRefresh = getCookieValue(winner, 'refreshToken');
      const winnerRefreshHash = sha256(winnerRefresh);

      // 2. Winner's new refresh token is still valid once all concurrent requests settle.
      const winnerDocAfterBurst = await RefreshToken.findOne({ tokenHash: winnerRefreshHash }).select('+tokenHash');
      assert.ok(winnerDocAfterBurst);
      assert.equal(winnerDocAfterBurst.isRevoked, false);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 1);

      // 3. A subsequent genuine replay of the old token is rejected and revokes the family.
      const replay = await postRefresh(oldRefresh).expect(401);
      assert.equal(replay.body.success, false);
      assert.equal(replay.body.code, 'INVALID_TOKEN');
      assert.equal(replay.body.data, undefined);
      assertCookiesCleared(replay);

      const winnerDocAfterReplay = await RefreshToken.findOne({ tokenHash: winnerRefreshHash }).select('+tokenHash');
      assert.equal(winnerDocAfterReplay.isRevoked, true);
      assert.equal(await RefreshToken.countDocuments({ user: user.id, isRevoked: false }), 0);

      // Successor token was revoked by family revocation, so it can no longer refresh.
      const successorAttempt = await postRefresh(winnerRefresh).expect(401);
      assert.equal(successorAttempt.body.code, 'INVALID_TOKEN');
      assertCookiesCleared(successorAttempt);
    });
  });

  describe('Forgot password and reset password', () => {
    const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000;

    const requestForgot = (email) =>
      request(app).post('/api/auth/forgot-password').send({ email });

    const extractTokenFromLink = (resetUrl) => {
      assert.ok(resetUrl.startsWith(`${env.clientUrl}/reset-password/`));
      const token = resetUrl.slice(`${env.clientUrl}/reset-password/`.length);
      assert.match(token, /^[0-9a-f]{64}$/);
      return token;
    };

    const getLatestResetToken = (email = VALID_USER.email) => {
      const normalizedEmail = email.trim().toLowerCase();
      const entry = [...developmentEmailOutbox]
        .reverse()
        .find((item) => item.to === normalizedEmail);
      assert.ok(entry, `Expected a dev reset link for ${normalizedEmail}`);
      return extractTokenFromLink(entry.resetUrl);
    };

    const issueResetToken = async (email = VALID_USER.email) => {
      const res = await requestForgot(email).expect(200);
      const token = getLatestResetToken(email);
      assert.ok(!JSON.stringify(res.body).includes(token));
      return token;
    };

    const resetPasswordWith = (token, password) =>
      request(app)
        .post(`/api/auth/reset-password/${encodeURIComponent(token)}`)
        .send(password === undefined ? {} : { password });

    it('POST /api/auth/forgot-password stores only hash + 15m expiry for an existing email', async () => {
      const created = await registerValidUser().expect(201);
      const userId = created.body.data.user.id;

      const before = Date.now();
      const res = await requestForgot('  Ada@Example.COM ').expect(200);

      assert.deepEqual(Object.keys(res.body).sort(), ['data', 'message', 'success']);
      assert.equal(res.body.success, true);
      assert.equal(typeof res.body.message, 'string');
      assert.ok(res.body.message.length > 0);
      assert.equal(res.body.data, null);
      assert.equal(res.headers['set-cookie'], undefined);

      const stored = await User.findById(userId).select(
        '+passwordResetTokenHash +passwordResetExpiresAt'
      );
      assert.ok(stored.passwordResetTokenHash);
      assert.match(stored.passwordResetTokenHash, /^[0-9a-f]{64}$/);
      assert.ok(stored.passwordResetExpiresAt instanceof Date);

      const expiresInMs = stored.passwordResetExpiresAt.getTime() - before;
      assert.ok(
        expiresInMs >= PASSWORD_RESET_TTL_MS - 2_000 && expiresInMs <= PASSWORD_RESET_TTL_MS + 5_000,
        `Expected ~15m expiry, got ${expiresInMs}ms`
      );

      const rawToken = getLatestResetToken();
      assert.equal(stored.passwordResetTokenHash, sha256(rawToken));
      assert.notEqual(stored.passwordResetTokenHash, rawToken);
      assert.ok(!JSON.stringify(res.body).includes(rawToken));

      // Hidden from default queries and JSON serialization.
      const defaultUser = await User.findById(userId);
      assert.equal(defaultUser.passwordResetTokenHash, undefined);
      assert.equal(defaultUser.passwordResetExpiresAt, undefined);
      assert.equal(stored.toJSON().passwordResetTokenHash, undefined);

      // A newer forgot-password request invalidates the previous link.
      const secondToken = await issueResetToken();
      assert.notEqual(secondToken, rawToken);
      await resetPasswordWith(rawToken, 'SomeOtherPass1!').expect(400);
    });

    it('POST /api/auth/forgot-password returns the same generic response for non-existing emails', async () => {
      await registerValidUser().expect(201);

      const existingRes = await requestForgot(VALID_USER.email).expect(200);
      const outboxAfterExisting = developmentEmailOutbox.length;

      const missingRes = await requestForgot('nobody@example.com').expect(200);
      assert.equal(missingRes.status, existingRes.status);
      assert.deepEqual(missingRes.body, existingRes.body);
      assert.equal(missingRes.body.data, null);
      assert.equal(developmentEmailOutbox.length, outboxAfterExisting);
      assert.equal(await User.countDocuments(), 1);
      const existingStored = await User.findOne({ email: VALID_USER.email }).select(
        '+passwordResetTokenHash'
      );
      assert.ok(existingStored.passwordResetTokenHash); // untouched by unknown-email request

      const invalidBodies = [{}, { email: 'not-an-email' }, { email: '' }];
      for (const body of invalidBodies) {
        const bad = await request(app)
          .post('/api/auth/forgot-password')
          .send(body)
          .expect(400);
        assert.equal(bad.body.code, 'VALIDATION_ERROR');
      }
    });

    it('POST /api/auth/reset-password resets a valid token with model bcrypt hashing and allows new login', async () => {
      await registerValidUser().expect(201);
      const beforeUser = await User.findOne({ email: VALID_USER.email }).select('+password');
      const oldHash = beforeUser.password;

      const token = await issueResetToken();
      const newPassword = 'BrandNewPass456!';

      const res = await resetPasswordWith(token, newPassword).expect(200);
      assert.deepEqual(res.body, {
        success: true,
        message: 'Password reset successful',
        data: null,
      });
      assert.ok(!JSON.stringify(res.body).includes(token));
      assert.ok(!JSON.stringify(res.body).includes(newPassword));

      const updated = await User.findOne({ email: VALID_USER.email }).select(
        '+password +passwordResetTokenHash +passwordResetExpiresAt'
      );
      assert.notEqual(updated.password, oldHash);
      assert.equal(bcrypt.getRounds(updated.password), 12);
      assert.equal(await bcrypt.compare(newPassword, updated.password), true);
      assert.equal(await bcrypt.compare(VALID_USER.password, updated.password), false);
      assert.equal(updated.passwordResetTokenHash, null);
      assert.equal(updated.passwordResetExpiresAt, null);

      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(401);

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: newPassword })
        .expect(200);
      assert.equal(loginRes.body.data.user.email, VALID_USER.email);
      assert.ok(getCookieValue(loginRes, 'accessToken'));
      assert.ok(getCookieValue(loginRes, 'refreshToken'));
    });

    it('POST /api/auth/reset-password rejects invalid and malformed tokens safely', async () => {
      await registerValidUser().expect(201);
      await issueResetToken(); // outstanding valid token for this user must not help other tokens

      const invalidTokens = [
        crypto.randomBytes(32).toString('hex'), // valid format, never issued
        'abc123',
        'z'.repeat(64),
        'a'.repeat(65),
      ];

      for (const badToken of invalidTokens) {
        const res = await resetPasswordWith(badToken, 'ValidNewPass123!').expect(400);
        assert.equal(res.body.success, false);
        assert.equal(res.body.code, 'INVALID_RESET_TOKEN');
        assert.ok(!JSON.stringify(res.body).includes(badToken));
      }

      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);
      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: 'ValidNewPass123!' })
        .expect(401);
    });

    it('POST /api/auth/reset-password rejects expired tokens', async () => {
      await registerValidUser().expect(201);
      const token = await issueResetToken();

      await User.updateOne(
        { email: VALID_USER.email },
        { $set: { passwordResetExpiresAt: new Date(Date.now() - 60_000) } }
      );

      const res = await resetPasswordWith(token, 'ExpiredPass123!').expect(400);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 'INVALID_RESET_TOKEN');

      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);
      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: 'ExpiredPass123!' })
        .expect(401);
    });

    it('POST /api/auth/reset-password prevents token reuse sequentially and concurrently', async () => {
      await registerValidUser().expect(201);

      // Sequential reuse
      const token = await issueResetToken();
      await resetPasswordWith(token, 'FirstNewPass123!').expect(200);

      const reused = await resetPasswordWith(token, 'SecondNewPass123!').expect(400);
      assert.equal(reused.body.code, 'INVALID_RESET_TOKEN');

      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: 'FirstNewPass123!' })
        .expect(200);
      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: 'SecondNewPass123!' })
        .expect(401);

      // Concurrent reuse: only one request may consume the token and set the password.
      const concurrentToken = await issueResetToken();
      const candidatePasswords = [
        'ConcurrentPassA1!',
        'ConcurrentPassB2!',
        'ConcurrentPassC3!',
        'ConcurrentPassD4!',
      ];

      const results = await Promise.all(
        candidatePasswords.map((password) => resetPasswordWith(concurrentToken, password))
      );

      const statuses = results.map((res) => res.status).sort();
      assert.deepEqual(statuses, [200, 400, 400, 400]);

      const winnerIndex = results.findIndex((res) => res.status === 200);
      const stored = await User.findOne({ email: VALID_USER.email }).select('+password');
      const matches = await Promise.all(
        candidatePasswords.map((pw) => bcrypt.compare(pw, stored.password))
      );
      matches.forEach((matched, idx) => {
        assert.equal(matched, idx === winnerIndex, `Unexpected password match at index ${idx}`);
      });
    });

    it('POST /api/auth/reset-password rejects weak passwords without consuming the token', async () => {
      await registerValidUser().expect(201);
      const token = await issueResetToken();

      const weakCases = [
        { password: 'short' },
        { password: '' },
        {},
        { password: 'x'.repeat(73) },
      ];

      for (const body of weakCases) {
        const res = await request(app)
          .post(`/api/auth/reset-password/${token}`)
          .send(body)
          .expect(400);
        assert.equal(res.body.code, 'VALIDATION_ERROR');
        assert.ok(Array.isArray(res.body.errors));
      }

      const stored = await User.findOne({ email: VALID_USER.email }).select('+password');
      assert.equal(await bcrypt.compare(VALID_USER.password, stored.password), true);

      // Token is still valid for a strong password.
      await resetPasswordWith(token, 'StrongEnoughPass1!').expect(200);
      await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: 'StrongEnoughPass1!' })
        .expect(200);
    });

    it('POST /api/auth/reset-password revokes all active refresh tokens for only that user', async () => {
      const userARes = await registerValidUser().expect(201);
      const userAId = userARes.body.data.user.id;

      await registerValidUser({
        name: 'Grace Hopper',
        email: 'grace@example.com',
      }).expect(201);

      const loginA1 = await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);
      const loginA2 = await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);
      await request(app)
        .post('/api/auth/login')
        .send({ email: 'grace@example.com', password: VALID_USER.password })
        .expect(200);

      const aRefreshTokens = [
        getCookieValue(loginA1, 'refreshToken'),
        getCookieValue(loginA2, 'refreshToken'),
      ];

      assert.equal(await RefreshToken.countDocuments({ user: userAId, isRevoked: false }), 2);
      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 3);

      const token = await issueResetToken();
      const resetRes = await resetPasswordWith(token, 'RevokeSessions1!').expect(200);

      // Auth cookies must be cleared on password reset with matching path/security flags.
      const clearedAccess = getSetCookie(resetRes, 'accessToken');
      const clearedRefresh = getSetCookie(resetRes, 'refreshToken');
      assert.ok(clearedAccess && clearedAccess.startsWith('accessToken=;'));
      assert.ok(clearedAccess.includes('Path=/'));
      assert.ok(clearedAccess.includes('HttpOnly'));
      assert.ok(clearedRefresh && clearedRefresh.startsWith('refreshToken=;'));
      assert.ok(clearedRefresh.includes('Path=/api/auth'));
      assert.ok(clearedRefresh.includes('HttpOnly'));

      assert.equal(await RefreshToken.countDocuments({ user: userAId, isRevoked: false }), 0);
      const userADocs = await RefreshToken.find({ user: userAId });
      assert.equal(userADocs.length, 2);
      for (const doc of userADocs) {
        assert.equal(doc.isRevoked, true);
        assert.ok(doc.revokedAt instanceof Date);
      }

      // Other user's refresh session remains active.
      assert.equal(await RefreshToken.countDocuments({ isRevoked: false }), 1);

      for (const oldRefresh of aRefreshTokens) {
        const refreshAttempt = await request(app)
          .post('/api/auth/refresh')
          .set('Cookie', `refreshToken=${oldRefresh}`)
          .expect(401);
        assert.equal(refreshAttempt.body.code, 'INVALID_TOKEN');
      }
    });

    it('POST /api/auth/forgot-password enforces per-IP rate limiting before token generation', async () => {
      await registerValidUser().expect(201);

      for (let i = 0; i < FORGOT_PASSWORD_RATE_LIMIT; i++) {
        const email = i % 2 === 0 ? VALID_USER.email : `unknown${i}@example.com`;
        const res = await requestForgot(email).expect(200);
        assert.equal(res.body.success, true);
        assert.ok(
          res.headers['ratelimit-policy'].startsWith(`${FORGOT_PASSWORD_RATE_LIMIT};w=`)
        );
        assert.match(
          res.headers['ratelimit'],
          new RegExp(`limit=${FORGOT_PASSWORD_RATE_LIMIT}, remaining=${FORGOT_PASSWORD_RATE_LIMIT - 1 - i}`)
        );
      }

      const outboxCountAtLimit = developmentEmailOutbox.length;

      const blockedExisting = await requestForgot(VALID_USER.email).expect(429);
      assert.equal(blockedExisting.body.success, false);
      assert.equal(blockedExisting.body.code, 'RATE_LIMIT_EXCEEDED');
      assert.ok(blockedExisting.body.message);

      const blockedMissing = await requestForgot('another-unknown@example.com').expect(429);
      assert.equal(blockedMissing.body.code, 'RATE_LIMIT_EXCEEDED');
      assert.deepEqual(blockedExisting.body, blockedMissing.body);

      // Blocked requests never generated or stored new reset tokens.
      assert.equal(developmentEmailOutbox.length, outboxCountAtLimit);

      // Rate limiter is scoped to forgot-password and does not block other auth routes.
      const loginStillWorks = await request(app)
        .post('/api/auth/login')
        .send({ email: VALID_USER.email, password: VALID_USER.password })
        .expect(200);
      assert.ok(getCookieValue(loginStillWorks, 'accessToken'));
    });

    it('Inspects reset links in development only and never logs or exposes them in production mode', async () => {
      await registerValidUser().expect(201);

      const infoCalls = [];
      const originalInfo = console.info;
      console.info = (...args) => {
        infoCalls.push(args.map(String).join(' '));
      };

      let res;
      try {
        res = await requestForgot(VALID_USER.email).expect(200);
      } finally {
        console.info = originalInfo;
      }

      const rawToken = getLatestResetToken();
      const loggedLine = infoCalls.find((line) => line.includes(rawToken));
      assert.ok(loggedLine, 'Expected development mode to log the reset link');
      assert.ok(loggedLine.includes('/reset-password/'));
      assert.ok(!loggedLine.includes(VALID_USER.password));
      assert.ok(!loggedLine.includes(env.jwtAccessSecret));
      assert.ok(!loggedLine.includes(env.jwtRefreshSecret));
      assert.ok(!JSON.stringify(res.body).includes(rawToken));

      // Production branch: no console output, no outbox entries, no token exposure.
      const outboxBeforeProd = developmentEmailOutbox.length;
      const consoleCalls = [];
      const methods = ['info', 'log', 'warn', 'error'];
      const originals = {};
      for (const method of methods) {
        originals[method] = console[method];
        console[method] = (...args) => {
          consoleCalls.push(args.map(String).join(' '));
        };
      }

      try {
        await sendPasswordResetEmail(
          { to: VALID_USER.email, token: rawToken },
          { isProduction: true }
        );
      } finally {
        for (const method of methods) {
          console[method] = originals[method];
        }
      }

      assert.equal(consoleCalls.length, 0);
      assert.equal(developmentEmailOutbox.length, outboxBeforeProd);
      assert.ok(!JSON.stringify(res.body).includes(rawToken));
    });
  });
});
