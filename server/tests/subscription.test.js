import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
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
const { default: Subscription } = await import('../src/models/Subscription.js');
const { PLANS } = await import('../src/config/plans.js');
const {
  getCurrentSubscription,
  upgradeSubscriptionPlan,
  checkWebsiteLimit,
  checkMonthlyAuditLimit,
  consumeMonthlyAudits,
} = await import('../src/services/subscriptionService.js');
const {
  enforceWebsiteLimit,
  enforceMonthlyAuditLimit,
} = await import('../src/middleware/subscriptionMiddleware.js');
const { authenticate } = await import('../src/middleware/authMiddleware.js');
const { notFoundHandler, errorHandler } = await import(
  '../src/middleware/errorMiddleware.js'
);
const { default: mongoose } = await import('mongoose');

let mongoServer;

const registerAndGetToken = async (overrides = {}) => {
  const payload = {
    name: 'Subscription Tester',
    email: `sub_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
    ...overrides,
  };

  const res = await request(app).post('/api/auth/register').send(payload).expect(201);
  const userId = res.body.data.user.id;
  const accessToken = jwt.sign(
    { sub: userId, role: 'user' },
    env.jwtAccessSecret,
    { expiresIn: '15m' }
  );

  return { userId, accessToken, credentials: payload };
};

const getMe = (token) =>
  request(app)
    .get('/api/subscriptions/me')
    .set(token ? { Authorization: `Bearer ${token}` } : {});

const upgradeViaApi = (token, body) =>
  request(app)
    .post('/api/subscriptions/upgrade')
    .set(token ? { Authorization: `Bearer ${token}` } : {})
    .send(body);

// Mounts real auth + subscription enforcement middleware on an isolated test app,
// simulating future Website/Audit API endpoints without adding test routes to app.js.
const createUsageEnforcementApp = ({ websiteCounter, auditMiddlewareOptions } = {}) => {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(cookieParser());

  testApp.post(
    '/test-audits',
    authenticate,
    enforceMonthlyAuditLimit(auditMiddlewareOptions),
    (req, res) => {
      res.status(200).json({ success: true, data: { executed: true, usage: res.locals.auditUsage } });
    }
  );

  testApp.post(
    '/test-websites',
    authenticate,
    enforceWebsiteLimit(websiteCounter),
    (req, res) => {
      res.status(201).json({ success: true, data: { created: true, limit: res.locals.websiteLimit } });
    }
  );

  testApp.use(notFoundHandler);
  testApp.use(errorHandler);
  return testApp;
};

describe('Subscription and plan management APIs', { concurrency: false }, () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    if (process.env.TEST_MONGO_URI) {
      const testDbName = `flowpilot_test_${process.pid}_${Date.now()}`;
      const mongoUrl = new URL(process.env.TEST_MONGO_URI);
      mongoUrl.pathname = `/${testDbName}`;
      await connectDB(mongoUrl.toString());
    } else {
      mongoServer = await MongoMemoryServer.create();
      await connectDB(mongoServer.getUri('flowpilot_test'));
    }

    await Promise.all([User.syncIndexes(), Subscription.syncIndexes()]);
  });

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    await Promise.all([User.deleteMany({}), Subscription.deleteMany({})]);
  });

  after(async () => {
    process.env.NODE_ENV = 'test';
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

  describe('Plan configuration and model', () => {
    it('GET /api/plans returns centralized Free, Pro and Business plans and limits', async () => {
      const res = await request(app).get('/api/plans').expect(200);

      assert.equal(res.body.success, true);
      assert.deepEqual(res.body.data.plans, [
        {
          id: 'free',
          name: 'Free',
          maxWebsites: 1,
          monthlyAudits: 5,
          shortestScheduleMinutes: 1440,
          aiSuggestions: false,
          queuePriority: 1,
          currency: 'INR',
          pricing: { monthly: 0, yearly: 0 },
        },
        {
          id: 'pro',
          name: 'Pro',
          maxWebsites: 10,
          monthlyAudits: 100,
          shortestScheduleMinutes: 60,
          aiSuggestions: true,
          queuePriority: 2,
          currency: 'INR',
          pricing: { monthly: 49900, yearly: 499000 },
        },
        {
          id: 'business',
          name: 'Business',
          maxWebsites: null,
          monthlyAudits: 500,
          shortestScheduleMinutes: 15,
          aiSuggestions: true,
          queuePriority: 3,
          currency: 'INR',
          pricing: { monthly: 149900, yearly: 1499000 },
        },
      ]);

      // API responses are sourced from the single centralized config.
      assert.equal(res.body.data.plans[1].maxWebsites, PLANS.pro.maxWebsites);
      assert.equal(res.body.data.plans[2].monthlyAudits, PLANS.business.monthlyAudits);
      assert.equal(Object.isFrozen(PLANS), true);
      assert.equal(Object.isFrozen(PLANS.free), true);
    });

    it('Subscription model never stores card details or sensitive payment fields', async () => {
      for (const forbidden of [
        'cardNumber',
        'card',
        'cvv',
        'cvc',
        'expiryMonth',
        'expiryYear',
        'cardholderName',
      ]) {
        assert.equal(Subscription.schema.path(forbidden), undefined);
      }

      const schemaPaths = Object.keys(Subscription.schema.paths);
      for (const required of [
        'user',
        'plan',
        'status',
        'startDate',
        'endDate',
        'billingCycle',
        'paymentProvider',
        'paymentReference',
      ]) {
        assert.ok(schemaPaths.includes(required), `Missing field ${required}`);
      }

      assert.equal(Subscription.schema.path('user').options.unique, true);
    });
  });

  describe('Authentication and access control', () => {
    it('Rejects unauthenticated, invalid-token, disabled-user and deleted-user access', async () => {
      await getMe().expect(401);
      await getMe('not-a-jwt').expect(401);
      await upgradeViaApi(undefined, { plan: 'pro' }).expect(401);
      await upgradeViaApi('garbage.token.here', { plan: 'pro' }).expect(401);

      const { userId, accessToken } = await registerAndGetToken();

      await User.updateOne({ _id: userId }, { $set: { isActive: false } });
      const disabledMe = await getMe(accessToken).expect(403);
      assert.equal(disabledMe.body.code, 'ACCOUNT_DISABLED');
      const disabledUpgrade = await upgradeViaApi(accessToken, { plan: 'pro' }).expect(403);
      assert.equal(disabledUpgrade.body.code, 'ACCOUNT_DISABLED');

      await User.deleteOne({ _id: userId });
      await getMe(accessToken).expect(401);
      await upgradeViaApi(accessToken, { plan: 'pro' }).expect(401);

      // Subscription remains untouched by unauthorized attempts.
      assert.equal(await Subscription.countDocuments({}), 0);
    });

    it('Supports the existing HTTP-only accessToken cookie authentication', async () => {
      const { accessToken } = await registerAndGetToken();
      const res = await request(app)
        .get('/api/subscriptions/me')
        .set('Cookie', `accessToken=${accessToken}`)
        .expect(200);

      assert.equal(res.body.data.subscription.plan, 'free');
    });
  });

  describe('GET /api/subscriptions/me', () => {
    it('Returns a default Free subscription with limits and zero usage, reusing it on later calls', async () => {
      const { userId, accessToken } = await registerAndGetToken();

      const res = await getMe(accessToken).expect(200);
      assert.equal(res.body.success, true);
      const sub = res.body.data.subscription;

      assert.equal(sub.plan, 'free');
      assert.equal(sub.effectivePlan, 'free');
      assert.equal(sub.status, 'active');
      assert.equal(sub.isActive, true);
      assert.equal(sub.isExpired, false);
      assert.equal(sub.billingCycle, 'monthly');
      assert.equal(sub.endDate, null);
      assert.equal(sub.paymentProvider, null);
      assert.equal(sub.paymentReference, null);
      assert.ok(sub.startDate);
      assert.deepEqual(sub.limits, {
        maxWebsites: 1,
        monthlyAudits: 5,
        shortestScheduleMinutes: 1440,
        aiSuggestions: false,
        queuePriority: 1,
      });
      assert.equal(sub.usage.auditsUsed, 0);
      assert.equal(sub.usage.monthlyAuditLimit, 5);
      assert.equal(sub.usage.remainingAudits, 5);
      assert.ok(sub.usage.periodStart);
      assert.ok(sub.usage.periodEnd);

      const again = await getMe(accessToken).expect(200);
      assert.equal(again.body.data.subscription.id, sub.id);
      assert.equal(await Subscription.countDocuments({ user: userId }), 1);
    });

    it('Handles concurrent first access and pre-existing users without duplicating documents', async () => {
      // Simulate a user created before subscriptions existed (only User document present).
      const { userId, accessToken } = await registerAndGetToken();
      assert.equal(await Subscription.countDocuments({ user: userId }), 0);

      const results = await Promise.all(
        Array.from({ length: 10 }, () => getMe(accessToken))
      );

      const ids = new Set(results.map((res) => res.body.data.subscription.id));
      for (const res of results) assert.equal(res.status, 200);
      assert.equal(ids.size, 1);
      assert.equal(await Subscription.countDocuments({ user: userId }), 1);

      // User document itself was preserved, not modified or deleted.
      assert.ok(await User.findById(userId));
    });
  });

  describe('POST /api/subscriptions/upgrade (development simulation)', () => {
    it('Upgrades Free -> Pro -> Business (monthly & yearly) and back to Free in place', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      const initial = await getMe(accessToken).expect(200);
      const initialId = initial.body.data.subscription.id;

      // Free -> Pro (default monthly billing cycle)
      const proRes = await upgradeViaApi(accessToken, { plan: 'pro' }).expect(200);
      const proSub = proRes.body.data.subscription;
      assert.equal(proSub.id, initialId);
      assert.equal(proSub.plan, 'pro');
      assert.equal(proSub.effectivePlan, 'pro');
      assert.equal(proSub.status, 'active');
      assert.equal(proSub.billingCycle, 'monthly');
      assert.equal(proSub.paymentProvider, 'development');
      assert.match(proSub.paymentReference, /^dev_[0-9a-f-]{36}$/);
      assert.deepEqual(proSub.limits, {
        maxWebsites: 10,
        monthlyAudits: 100,
        shortestScheduleMinutes: 60,
        aiSuggestions: true,
        queuePriority: 2,
      });

      const startMs = new Date(proSub.startDate).getTime();
      const endMs = new Date(proSub.endDate).getTime();
      const days = (endMs - startMs) / (24 * 60 * 60 * 1000);
      assert.ok(days >= 28 && days <= 31, `Expected ~1 month endDate, got ${days} days`);

      // User.subscriptionPlan mirror and existing GET /api/auth/me stay in sync.
      assert.equal((await User.findById(userId)).subscriptionPlan, 'pro');
      const authMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      assert.equal(authMe.body.data.user.subscriptionPlan, 'pro');

      // Pro -> Business with yearly billing cycle
      const businessRes = await upgradeViaApi(accessToken, {
        plan: 'business',
        billingCycle: 'yearly',
      }).expect(200);
      const businessSub = businessRes.body.data.subscription;
      assert.equal(businessSub.id, initialId);
      assert.equal(businessSub.plan, 'business');
      assert.equal(businessSub.billingCycle, 'yearly');
      assert.deepEqual(businessSub.limits, {
        maxWebsites: null,
        monthlyAudits: 500,
        shortestScheduleMinutes: 15,
        aiSuggestions: true,
        queuePriority: 3,
      });
      const businessDays =
        (new Date(businessSub.endDate).getTime() - new Date(businessSub.startDate).getTime()) /
        (24 * 60 * 60 * 1000);
      assert.ok(businessDays >= 365 && businessDays <= 366);

      assert.notEqual(businessSub.paymentReference, proSub.paymentReference);

      // Back to Free resets billing metadata.
      const freeRes = await upgradeViaApi(accessToken, { plan: 'free' }).expect(200);
      const freeSub = freeRes.body.data.subscription;
      assert.equal(freeSub.plan, 'free');
      assert.equal(freeSub.endDate, null);
      assert.equal(freeSub.paymentProvider, null);
      assert.equal(freeSub.paymentReference, null);
      assert.deepEqual(freeSub.limits, {
        maxWebsites: 1,
        monthlyAudits: 5,
        shortestScheduleMinutes: 1440,
        aiSuggestions: false,
        queuePriority: 1,
      });
      assert.equal((await User.findById(userId)).subscriptionPlan, 'free');

      assert.equal(await Subscription.countDocuments({ user: userId }), 1);
    });

    it('Rejects invalid plans, invalid billing cycles, and forged payment/limit fields', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      const invalidBodies = [
        {},
        { plan: 'enterprise' },
        { plan: 'PRO' },
        { plan: '' },
        { plan: 'pro', billingCycle: 'weekly' },
        { plan: 'pro', status: 'active' },
        { plan: 'pro', paymentProvider: 'stripe' },
        { plan: 'pro', paymentReference: 'forged_payment_ref' },
        { plan: 'pro', startDate: new Date().toISOString() },
        { plan: 'pro', endDate: new Date(Date.now() + 1e9).toISOString() },
        { plan: 'free', maxWebsites: 999 },
      ];

      for (const body of invalidBodies) {
        const res = await upgradeViaApi(accessToken, body).expect(400);
        assert.equal(res.body.success, false);
        assert.equal(res.body.code, 'VALIDATION_ERROR');
      }

      const stored = await Subscription.findOne({ user: userId }).lean();
      assert.equal(stored.plan, 'free');
      assert.equal(stored.paymentProvider, null);
      assert.equal(stored.paymentReference, null);

      // Service layer also rejects invalid values on direct calls.
      await assert.rejects(
        upgradeSubscriptionPlan(userId, { plan: 'enterprise' }),
        (err) => err.statusCode === 400 && err.code === 'INVALID_PLAN'
      );
      await assert.rejects(
        upgradeSubscriptionPlan(userId, { plan: 'pro', billingCycle: 'weekly' }),
        (err) => err.statusCode === 400 && err.code === 'INVALID_BILLING_CYCLE'
      );
    });
  });

  describe('Production restrictions', () => {
    it('Never allows upgrade simulation in production via route or direct service call', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      process.env.NODE_ENV = 'production';
      try {
        const blocked = await upgradeViaApi(accessToken, { plan: 'business' }).expect(403);
        assert.equal(blocked.body.success, false);
        assert.equal(blocked.body.code, 'UPGRADE_SIMULATION_DISABLED');

        // Even unauthenticated probing cannot reach the handler in production.
        await upgradeViaApi(undefined, { plan: 'pro' }).expect(403);

        // Direct service invocation is blocked as well (no middleware bypass).
        await assert.rejects(
          upgradeSubscriptionPlan(userId, { plan: 'pro' }),
          (err) => err.statusCode === 403 && err.code === 'UPGRADE_SIMULATION_DISABLED'
        );

        // Read-only plan/subscription endpoints continue to work in production.
        await request(app).get('/api/plans').expect(200);
        const meProd = await getMe(accessToken).expect(200);
        assert.equal(meProd.body.data.subscription.plan, 'free');
      } finally {
        process.env.NODE_ENV = 'test';
      }

      const stored = await Subscription.findOne({ user: userId }).lean();
      assert.equal(stored.plan, 'free');
      assert.equal((await User.findById(userId)).subscriptionPlan, 'free');

      // Once back in non-production mode, simulation works again.
      await upgradeViaApi(accessToken, { plan: 'pro' }).expect(200);
    });
  });

  describe('Website limits', () => {
    it('Enforces Free (1), Pro (10) and Business (50) website limits', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      const expectLimitAt = async (planId, maxWebsites) => {
        await upgradeSubscriptionPlan(userId, { plan: planId });

        // One slot left: adding 1 succeeds, adding 2 fails.
        const justBelow = await checkWebsiteLimit(userId, async () => maxWebsites - 1);
        assert.equal(justBelow.allowed, true);
        assert.equal(justBelow.maxWebsites, maxWebsites);
        assert.equal(justBelow.plan, planId);

        await assert.rejects(
          checkWebsiteLimit(userId, async () => maxWebsites),
          (err) =>
            err.statusCode === 403 &&
            err.code === 'WEBSITE_LIMIT_EXCEEDED' &&
            err.details.maxWebsites === maxWebsites
        );

        await assert.rejects(
          checkWebsiteLimit(userId, async () => maxWebsites - 1, { additional: 2 }),
          (err) => err.statusCode === 403 && err.code === 'WEBSITE_LIMIT_EXCEEDED'
        );
      };

      await expectLimitAt('free', 1);
      await expectLimitAt('pro', 10);

      // Business plan has unlimited websites (maxWebsites: null).
      await upgradeSubscriptionPlan(userId, { plan: 'business' });
      const bizCheck = await checkWebsiteLimit(userId, async () => 500, { additional: 10 });
      assert.deepEqual(bizCheck, {
        allowed: true,
        plan: 'business',
        maxWebsites: null,
        currentCount: 500,
        remaining: null,
      });

      // Default free plan with 0 existing websites can create its 1 website.
      await upgradeSubscriptionPlan(userId, { plan: 'free' });
      const fresh = await checkWebsiteLimit(userId, async () => 0);
      assert.deepEqual(fresh, {
        allowed: true,
        plan: 'free',
        maxWebsites: 1,
        currentCount: 0,
        remaining: 1,
      });
    });

    it('Scopes model counting to the authenticated user and fails closed on unsafe inputs', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      let receivedFilter = null;
      const fakeWebsiteModel = {
        countDocuments: async (filter) => {
          receivedFilter = filter;
          return 1;
        },
      };

      await assert.rejects(
        checkWebsiteLimit(userId, fakeWebsiteModel),
        (err) => err.code === 'WEBSITE_LIMIT_EXCEEDED'
      );
      assert.equal(receivedFilter.$or.length, 2);
      assert.equal(receivedFilter.$or[0].user.toString(), userId);
      assert.equal(receivedFilter.$or[1].owner.toString(), userId);

      // Now that the Website model is registered, omitting the counter falls back to
      // counting real Website documents scoped to the authenticated user only.
      const WebsiteModel = mongoose.models.Website;
      await WebsiteModel.deleteMany({});
      const otherUser = await registerAndGetToken();
      await WebsiteModel.create({
        user: otherUser.userId,
        name: 'Other user site',
        url: 'https://other-user.example.com',
        normalizedUrl: 'https://other-user.example.com',
      });
      const fallbackAllowed = await checkWebsiteLimit(userId, undefined);
      assert.equal(fallbackAllowed.allowed, true);
      assert.equal(fallbackAllowed.currentCount, 0);

      await WebsiteModel.create({
        user: userId,
        name: 'My free site',
        url: 'https://my-free.example.com',
        normalizedUrl: 'https://my-free.example.com',
      });
      await assert.rejects(
        checkWebsiteLimit(userId, undefined),
        (err) => err.code === 'WEBSITE_LIMIT_EXCEEDED' && err.details.currentCount === 1
      );
      await WebsiteModel.deleteMany({});

      // Invalid counters without countDocuments/functions still fail closed.
      await assert.rejects(
        checkWebsiteLimit(userId, {}),
        (err) => err.statusCode === 500 && err.code === 'USAGE_LIMIT_NOT_CONFIGURED'
      );

      // Invalid counters or non-positive quantities are rejected.
      await assert.rejects(
        checkWebsiteLimit(userId, async () => Number.NaN),
        (err) => err.code === 'USAGE_LIMIT_NOT_CONFIGURED'
      );
      await assert.rejects(
        checkWebsiteLimit(userId, async () => -5),
        (err) => err.code === 'USAGE_LIMIT_NOT_CONFIGURED'
      );
      for (const badAdditional of [0, -1, 1.5]) {
        await assert.rejects(
          checkWebsiteLimit(userId, async () => 0, { additional: badAdditional }),
          (err) => err.statusCode === 400 && err.code === 'INVALID_USAGE_AMOUNT'
        );
      }
    });

    it('Enforces website limits via middleware and ignores client-supplied limits/plan', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      let websiteCount = 0;
      const testApp = createUsageEnforcementApp({
        websiteCounter: async (verifiedUserId) => {
          assert.equal(verifiedUserId.toString(), userId);
          return websiteCount;
        },
      });

      // Unauthenticated request is rejected before counting.
      await request(testApp).post('/test-websites').send({}).expect(401);

      // First website allowed on Free; even forged plan/maxWebsites body fields are ignored.
      const first = await request(testApp)
        .post('/test-websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ plan: 'business', maxWebsites: 100000, name: 'Site 1' })
        .expect(201);
      assert.equal(first.body.data.limit.maxWebsites, 1);
      websiteCount = 1;

      // Second website blocked directly by backend middleware.
      const second = await request(testApp)
        .post('/test-websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ plan: 'business', maxWebsites: 100000, name: 'Site 2' })
        .expect(403);
      assert.equal(second.body.code, 'WEBSITE_LIMIT_EXCEEDED');

      // Upgrading on backend immediately unlocks up to Pro's 10 websites.
      await upgradeViaApi(accessToken, { plan: 'pro' }).expect(200);
      const afterUpgrade = await request(testApp)
        .post('/test-websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Site 2' })
        .expect(201);
      assert.equal(afterUpgrade.body.data.limit.maxWebsites, 10);
    });
  });

  describe('Monthly audit limits and atomic concurrency', () => {
    it('Enforces exact monthly audit quotas for Free (5), Pro (100) and Business (500)', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      // Free: all 5 succeed one by one, 6th is blocked and usage never exceeds 5.
      for (let i = 1; i <= 5; i++) {
        const consumed = await consumeMonthlyAudits(userId);
        assert.equal(consumed.auditsUsed, i);
        assert.equal(consumed.remainingAudits, 5 - i);
        assert.equal(consumed.plan, 'free');
      }
      await assert.rejects(
        consumeMonthlyAudits(userId),
        (err) =>
          err.statusCode === 403 &&
          err.code === 'AUDIT_LIMIT_EXCEEDED' &&
          err.details.auditsUsed === 5 &&
          err.details.remainingAudits === 0
      );

      // Read-only check also rejects at limit without incrementing.
      await assert.rejects(
        checkMonthlyAuditLimit(userId),
        (err) => err.statusCode === 403 && err.code === 'AUDIT_LIMIT_EXCEEDED'
      );
      assert.equal(
        (await Subscription.findOne({ user: userId }).lean()).auditsUsedThisMonth,
        5
      );

      // Pro: batch up to exact limit (100), then block.
      await upgradeSubscriptionPlan(userId, { plan: 'pro' });
      const proBatch = await consumeMonthlyAudits(userId, { amount: 95 }); // 5 already used + 95 = 100
      assert.equal(proBatch.auditsUsed, 100);
      assert.equal(proBatch.remainingAudits, 0);
      await assert.rejects(
        consumeMonthlyAudits(userId, { amount: 1 }),
        (err) => err.statusCode === 403 && err.code === 'AUDIT_LIMIT_EXCEEDED'
      );

      // Business: fresh month usage 0 -> exact limit 500.
      await Subscription.updateOne(
        { user: userId },
        { $set: { auditsUsedThisMonth: 0 } }
      );
      await upgradeSubscriptionPlan(userId, { plan: 'business' });
      const bizBatch = await consumeMonthlyAudits(userId, { amount: 500 });
      assert.equal(bizBatch.plan, 'business');
      assert.equal(bizBatch.auditsUsed, 500);
      assert.equal(bizBatch.remainingAudits, 0);
      await assert.rejects(
        consumeMonthlyAudits(userId),
        (err) => err.code === 'AUDIT_LIMIT_EXCEEDED' && err.details.plan === 'business'
      );

      // Non-positive / fractional amounts cannot be used to bypass accounting.
      for (const badAmount of [0, -5, 1.5]) {
        await assert.rejects(
          consumeMonthlyAudits(userId, { amount: badAmount }),
          (err) => err.statusCode === 400 && err.code === 'INVALID_USAGE_AMOUNT'
        );
      }
    });

    it('Survives 25 concurrent HTTP audit requests through middleware on the Free plan', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      const testApp = createUsageEnforcementApp({});

      const results = await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
          request(testApp)
            .post('/test-audits')
            .set('Authorization', `Bearer ${accessToken}`)
            .send({
              // Client attempts to inflate limits or pass amount=0 in the body.
              plan: 'business',
              monthlyAudits: 999999,
              amount: index === 0 ? 0 : 1,
            })
        )
      );

      const succeeded = results.filter((res) => res.status === 200);
      const limited = results.filter((res) => res.status === 403);

      assert.equal(succeeded.length, 5);
      assert.equal(limited.length, 20);
      for (const res of limited) {
        assert.equal(res.body.code, 'AUDIT_LIMIT_EXCEEDED');
        assert.equal(res.body.success, false);
      }

      const stored = await Subscription.findOne({ user: userId }).lean();
      assert.equal(stored.auditsUsedThisMonth, 5);
    });

    it('Survives 30 concurrent direct service calls near the Pro limit', async () => {
      const { userId } = await registerAndGetToken();
      await upgradeSubscriptionPlan(userId, { plan: 'pro' });
      await Subscription.updateOne(
        { user: userId },
        { $set: { auditsUsedThisMonth: 85 } }
      );

      const settled = await Promise.allSettled(
        Array.from({ length: 30 }, () => consumeMonthlyAudits(userId))
      );

      const fulfilled = settled.filter((entry) => entry.status === 'fulfilled');
      const rejected = settled.filter((entry) => entry.status === 'rejected');
      assert.equal(fulfilled.length, 15);
      assert.equal(rejected.length, 15);
      for (const entry of rejected) {
        assert.equal(entry.reason.statusCode, 403);
        assert.equal(entry.reason.code, 'AUDIT_LIMIT_EXCEEDED');
      }

      const stored = await Subscription.findOne({ user: userId }).lean();
      assert.equal(stored.auditsUsedThisMonth, 100);
    });
  });

  describe('Monthly usage reset', () => {
    it('Resets usage automatically at the UTC calendar month boundary and never early', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      // Exhaust Free monthly quota.
      for (let i = 0; i < 5; i++) await consumeMonthlyAudits(userId);

      // Simulate last month's usage window (15th of previous UTC month).
      const now = new Date();
      const lastMonthMid = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12, 0, 0, 0)
      );
      await Subscription.updateOne(
        { user: userId },
        { $set: { auditsUsedThisMonth: 5, usagePeriodStart: lastMonthMid } }
      );

      // New month: next request resets lazily and consumes 1 in the new window.
      const afterReset = await consumeMonthlyAudits(userId);
      assert.equal(afterReset.auditsUsed, 1);
      assert.equal(afterReset.remainingAudits, 4);

      const expectedMonthStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
      );
      const stored = await Subscription.findOne({ user: userId }).lean();
      assert.equal(stored.usagePeriodStart.getTime(), expectedMonthStart.getTime());

      // GET /me reports current-window usage and does not reset it again.
      await consumeMonthlyAudits(userId);
      const me = await getMe(accessToken).expect(200);
      assert.equal(me.body.data.subscription.usage.auditsUsed, 2);
      assert.equal(me.body.data.subscription.usage.remainingAudits, 3);
      assert.equal(
        new Date(me.body.data.subscription.usage.periodStart).getTime(),
        expectedMonthStart.getTime()
      );

      // Concurrent boundary reset + consumption never wipes current-period usage.
      await Promise.all([
        consumeMonthlyAudits(userId),
        checkMonthlyAuditLimit(userId),
        consumeMonthlyAudits(userId),
      ]);
      const afterParallel = await Subscription.findOne({ user: userId }).lean();
      assert.equal(afterParallel.auditsUsedThisMonth, 4);
      assert.equal(afterParallel.usagePeriodStart.getTime(), expectedMonthStart.getTime());
    });

    it('Does not reset current-month usage when upgrading or downgrading mid-month', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await getMe(accessToken).expect(200);

      for (let i = 0; i < 5; i++) await consumeMonthlyAudits(userId);

      // Upgrade to Pro: previous usage (5) carries over -> 95 remaining, not 100.
      const proSub = await upgradeSubscriptionPlan(userId, { plan: 'pro' });
      assert.equal(proSub.usage.auditsUsed, 5);
      assert.equal(proSub.usage.remainingAudits, 95);

      await consumeMonthlyAudits(userId, { amount: 3 }); // now 8 used

      // Downgrade to Free: 8 used > 5 limit -> 0 remaining, blocked until next month reset.
      const freeSub = await upgradeSubscriptionPlan(userId, { plan: 'free' });
      assert.equal(freeSub.usage.auditsUsed, 8);
      assert.equal(freeSub.usage.remainingAudits, 0);
      await assert.rejects(
        consumeMonthlyAudits(userId),
        (err) => err.statusCode === 403 && err.code === 'AUDIT_LIMIT_EXCEEDED'
      );

      // Unrelated user usage is isolated from this user's usage.
      const other = await registerAndGetToken();
      const otherMe = await getCurrentSubscription(other.userId);
      assert.equal(otherMe.usage.auditsUsed, 0);
      assert.ok(accessToken);
    });
  });

  describe('Subscription status and expiry', () => {
    it('Expires an active subscription past endDate and falls back to Free limits', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await upgradeViaApi(accessToken, { plan: 'pro' }).expect(200);
      for (let i = 0; i < 5; i++) await consumeMonthlyAudits(userId);

      // Simulate subscription reaching its end date (status still 'active' in DB).
      await Subscription.updateOne(
        { user: userId },
        { $set: { endDate: new Date(Date.now() - 60_000), status: 'active' } }
      );

      const res = await getMe(accessToken).expect(200);
      const sub = res.body.data.subscription;
      assert.equal(sub.status, 'expired');
      assert.equal(sub.plan, 'pro'); // stored plan preserved
      assert.equal(sub.effectivePlan, 'free');
      assert.equal(sub.isActive, false);
      assert.equal(sub.isExpired, true);
      assert.deepEqual(sub.limits, {
        maxWebsites: 1,
        monthlyAudits: 5,
        shortestScheduleMinutes: 1440,
        aiSuggestions: false,
        queuePriority: 1,
      });

      // Persisted in DB and mirrored onto User.subscriptionPlan for auth profile.
      assert.equal((await Subscription.findOne({ user: userId }).lean()).status, 'expired');
      assert.equal((await User.findById(userId)).subscriptionPlan, 'free');

      // Limits enforced on expired subscription are Free limits (5 audits already used -> blocked).
      await assert.rejects(
        consumeMonthlyAudits(userId),
        (err) =>
          err.statusCode === 403 &&
          err.code === 'AUDIT_LIMIT_EXCEEDED' &&
          err.details.plan === 'free'
      );
      await assert.rejects(
        checkWebsiteLimit(userId, async () => 1),
        (err) => err.code === 'WEBSITE_LIMIT_EXCEEDED' && err.details.plan === 'free'
      );

      // Re-upgrading reactivates the subscription and restores Pro entitlements.
      const renewed = await upgradeViaApi(accessToken, { plan: 'pro' }).expect(200);
      assert.equal(renewed.body.data.subscription.status, 'active');
      assert.equal(renewed.body.data.subscription.effectivePlan, 'pro');
      assert.equal(renewed.body.data.subscription.isExpired, false);
      assert.equal(renewed.body.data.subscription.limits.maxWebsites, 10);
      await consumeMonthlyAudits(userId); // works again under Pro quota (5/100 used)
    });

    it('Handles explicit expired status and cancelled status with and without remaining time', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await upgradeSubscriptionPlan(userId, { plan: 'business' });

      // Explicit expired status even if endDate is still in the future -> Free limits.
      await Subscription.updateOne(
        { user: userId },
        {
          $set: {
            status: 'expired',
            endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          },
        }
      );
      const expiredExplicit = await getMe(accessToken).expect(200);
      assert.equal(expiredExplicit.body.data.subscription.effectivePlan, 'free');
      assert.equal(expiredExplicit.body.data.subscription.isActive, false);
      await assert.rejects(
        checkWebsiteLimit(userId, async () => 2),
        (err) => err.code === 'WEBSITE_LIMIT_EXCEEDED'
      );

      // Cancelled with endDate in future -> keeps paid entitlements until endDate.
      await Subscription.updateOne(
        { user: userId },
        {
          $set: {
            plan: 'pro',
            status: 'cancelled',
            endDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
          },
        }
      );
      const cancelledFuture = await getMe(accessToken).expect(200);
      const cancelledFutureSub = cancelledFuture.body.data.subscription;
      assert.equal(cancelledFutureSub.status, 'cancelled');
      assert.equal(cancelledFutureSub.effectivePlan, 'pro');
      assert.equal(cancelledFutureSub.isActive, true);
      assert.equal(cancelledFutureSub.isExpired, false);
      const websiteCheck = await checkWebsiteLimit(userId, async () => 9);
      assert.equal(websiteCheck.maxWebsites, 10);

      // Cancelled with endDate in the past -> no remaining period, falls back to Free.
      await Subscription.updateOne(
        { user: userId },
        { $set: { endDate: new Date(Date.now() - 60_000) } }
      );
      const cancelledPast = await getMe(accessToken).expect(200);
      const cancelledPastSub = cancelledPast.body.data.subscription;
      assert.equal(cancelledPastSub.status, 'cancelled');
      assert.equal(cancelledPastSub.effectivePlan, 'free');
      assert.equal(cancelledPastSub.isActive, false);
      assert.equal(cancelledPastSub.isExpired, true);
      assert.deepEqual(cancelledPastSub.limits, {
        maxWebsites: 1,
        monthlyAudits: 5,
        shortestScheduleMinutes: 1440,
        aiSuggestions: false,
        queuePriority: 1,
      });
      await assert.rejects(
        checkWebsiteLimit(userId, async () => 1),
        (err) => err.code === 'WEBSITE_LIMIT_EXCEEDED'
      );
    });
  });
});
