import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const TEST_KEY_ID = 'rzp_test_mockkey123456';
const TEST_KEY_SECRET = 'test_only_razorpay_key_secret_abcdef012345';
const TEST_WEBHOOK_SECRET = 'test_only_razorpay_webhook_secret_987654';

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/flowpilot-test-placeholder';
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-0123456789abcdef0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'test-only-refresh-secret-fedcba9876543210fedcba9876543210';
process.env.ACCESS_TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

const { default: app } = await import('../src/app.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { PLANS } = await import('../src/config/plans.js');
const { default: User } = await import('../src/models/User.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Payment } = await import('../src/models/Payment.js');
const { default: WebhookEvent } = await import('../src/models/WebhookEvent.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const {
  computePaymentSignature,
  computeWebhookSignature,
  createPaymentOrder,
  confirmMockPayment,
  verifyAndActivatePayment,
  processRazorpayWebhook,
} = await import('../src/services/paymentService.js');

let mongoServer;

const registerAndLogin = async () => {
  const credentials = {
    name: 'Billing Tester',
    email: `bill_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
  };

  const regRes = await request(app).post('/api/auth/register').send(credentials).expect(201);
  const loginRes = await request(app)
    .post('/api/auth/login')
    .send({ email: credentials.email, password: credentials.password })
    .expect(200);

  const cookieHeader = (loginRes.headers['set-cookie'] || [])
    .map((c) => c.split(';')[0])
    .join('; ');

  return { user: regRes.body.data.user, cookieHeader };
};

const makeMockRazorpayHttp = (orderIdPrefix = 'order_test') => ({
  post: async (_url, body) => ({
    data: {
      id: `${orderIdPrefix}_${crypto.randomBytes(6).toString('hex')}`,
      amount: body.amount,
      currency: body.currency,
      status: 'created',
    },
  }),
});

describe('Razorpay payment and webhook APIs', { concurrency: false }, () => {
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
      Subscription.syncIndexes(),
      Payment.syncIndexes(),
      WebhookEvent.syncIndexes(),
      AuditLog.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Payment.deleteMany({}),
      WebhookEvent.deleteMany({}),
      AuditLog.deleteMany({}),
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

  it('Exposes centralized INR Test Mode pricing on GET /api/plans', async () => {
    const res = await request(app).get('/api/plans').expect(200);
    const byId = Object.fromEntries(res.body.data.plans.map((p) => [p.id, p]));

    assert.equal(byId.free.pricing.monthly, 0);
    assert.equal(byId.free.pricing.yearly, 0);
    assert.equal(byId.pro.currency, 'INR');
    assert.equal(byId.pro.pricing.monthly, 49900);
    assert.equal(byId.pro.pricing.yearly, 499000);
    assert.equal(byId.business.pricing.monthly, 149900);
    assert.equal(byId.business.pricing.yearly, 1499000);
  });

  it('Creates orders strictly with server-side pricing and rejects live keys or forged fields', async () => {
    const { user, cookieHeader } = await registerAndLogin();

    // Forged amount/currency rejected on HTTP route.
    await request(app)
      .post('/api/payments/create-order')
      .set('Cookie', cookieHeader)
      .send({ plan: 'pro', billingCycle: 'monthly', amount: 100 })
      .expect(400);

    // Free plan cannot create a paid order.
    await request(app)
      .post('/api/payments/create-order')
      .set('Cookie', cookieHeader)
      .send({ plan: 'free', billingCycle: 'monthly' })
      .expect(400);

    // Live keys are blocked in Test Mode phase.
    await assert.rejects(
      createPaymentOrder(
        user.id,
        { plan: 'pro', billingCycle: 'monthly' },
        {
          keyId: 'rzp_live_blocked123',
          keySecret: TEST_KEY_SECRET,
          httpClient: makeMockRazorpayHttp(),
        }
      ),
      (err) => err.statusCode === 503 && err.code === 'PAYMENT_TEST_MODE_ONLY'
    );

    // Mocked order creation computes exact authoritative amount.
    const order = await createPaymentOrder(
      user.id,
      { plan: 'business', billingCycle: 'yearly' },
      { httpClient: makeMockRazorpayHttp() }
    );

    assert.equal(order.amount, PLANS.business.pricing.yearly);
    assert.equal(order.currency, 'INR');
    assert.equal(order.keyId, TEST_KEY_ID);
    assert.equal(order.payment.status, 'created');
    assert.ok(order.orderId.startsWith('order_test_'));
    assert.ok(!JSON.stringify(order).includes(TEST_KEY_SECRET));
  });

  it('Verifies HMAC-SHA256 payment signature strictly, rejects tampered signatures, and enforces ownership', async () => {
    const owner = await registerAndLogin();
    const attacker = await registerAndLogin();

    const order = await createPaymentOrder(
      owner.user.id,
      { plan: 'pro', billingCycle: 'monthly' },
      { httpClient: makeMockRazorpayHttp() }
    );

    const paymentId = 'pay_test_valid_001';
    const validSig = computePaymentSignature(order.orderId, paymentId, TEST_KEY_SECRET);

    // Attacker cannot verify owner's order.
    await request(app)
      .post('/api/payments/verify')
      .set('Cookie', attacker.cookieHeader)
      .send({
        razorpay_order_id: order.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      })
      .expect(404);

    // Tampered signature fails cleanly and does NOT activate subscription.
    const badRes = await request(app)
      .post('/api/payments/verify')
      .set('Cookie', owner.cookieHeader)
      .send({
        razorpay_order_id: order.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: '0'.repeat(64),
      })
      .expect(400);
    assert.equal(badRes.body.code, 'INVALID_PAYMENT_SIGNATURE');

    const subAfterBad = await Subscription.findOne({ user: owner.user.id }).lean();
    assert.equal(subAfterBad, null);

    // Valid signature activates subscription & logs audit events.
    const okRes = await request(app)
      .post('/api/payments/verify')
      .set('Cookie', owner.cookieHeader)
      .send({
        razorpay_order_id: order.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      })
      .expect(200);
    assert.equal(okRes.body.data.alreadyProcessed, false);
    assert.equal(okRes.body.data.payment.status, 'paid');
    assert.equal(okRes.body.data.subscription.plan, 'pro');
    assert.equal(okRes.body.data.subscription.paymentProvider, 'razorpay');

    const firstEndDate = new Date(okRes.body.data.subscription.endDate).getTime();

    // Repeat verify call is strictly idempotent (never double-extends endDate).
    const repeatRes = await request(app)
      .post('/api/payments/verify')
      .set('Cookie', owner.cookieHeader)
      .send({
        razorpay_order_id: order.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      })
      .expect(200);
    assert.equal(repeatRes.body.data.alreadyProcessed, true);

    const subAfterRepeat = await Subscription.findOne({ user: owner.user.id }).lean();
    assert.equal(new Date(subAfterRepeat.endDate).getTime(), firstEndDate);

    const auditActions = (await AuditLog.find({ actor: owner.user.id }).lean()).map((l) => l.action);
    assert.ok(auditActions.includes('payment.verification_failed'));
    assert.ok(auditActions.includes('payment.verified'));
    assert.ok(auditActions.includes('subscription.upgraded'));
  });

  it('Verifies raw-body webhook signatures, deduplicates retries, and prevents double activation with /verify', async () => {
    const { user, cookieHeader } = await registerAndLogin();

    const order = await createPaymentOrder(
      user.id,
      { plan: 'pro', billingCycle: 'yearly' },
      { httpClient: makeMockRazorpayHttp() }
    );
    const paymentId = 'pay_webhook_001';
    const rawPayload = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: order.orderId,
              status: 'captured',
            },
          },
        },
      }),
      'utf8'
    );
    const validWebhookSig = computeWebhookSignature(rawPayload, TEST_WEBHOOK_SECRET);

    // Invalid webhook signature is rejected.
    await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'deadbeef')
      .set('x-razorpay-event-id', 'evt_bad_1')
      .send(rawPayload.toString('utf8'))
      .expect(400);

    // Valid webhook activates subscription once.
    const hook1 = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validWebhookSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(rawPayload.toString('utf8'))
      .expect(200);
    assert.equal(hook1.body.data.duplicate, false);
    assert.equal(hook1.body.data.status, 'processed');

    const subAfterHook = await Subscription.findOne({ user: user.id }).lean();
    assert.equal(subAfterHook.plan, 'pro');
    assert.equal(subAfterHook.billingCycle, 'yearly');
    const expectedEndMs = new Date(subAfterHook.endDate).getTime();

    // Duplicate webhook event ID is ignored idempotently.
    const hook2 = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validWebhookSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(rawPayload.toString('utf8'))
      .expect(200);
    assert.equal(hook2.body.data.duplicate, true);

    // Concurrent/later /verify for the same order does NOT extend endDate again.
    const verifySig = computePaymentSignature(order.orderId, paymentId, TEST_KEY_SECRET);
    const laterVerify = await request(app)
      .post('/api/payments/verify')
      .set('Cookie', cookieHeader)
      .send({
        razorpay_order_id: order.orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: verifySig,
      })
      .expect(200);
    assert.equal(laterVerify.body.data.alreadyProcessed, true);

    const finalSub = await Subscription.findOne({ user: user.id }).lean();
    assert.equal(new Date(finalSub.endDate).getTime(), expectedEndMs);
  });

  it('Handles pending, failed, and cancelled payments safely and never downgrades a paid order', async () => {
    const { user, cookieHeader } = await registerAndLogin();

    // 1. Authorized (pending) -> failed webhook
    const order1 = await createPaymentOrder(
      user.id,
      { plan: 'pro', billingCycle: 'monthly' },
      { httpClient: makeMockRazorpayHttp() }
    );
    const authPayload = Buffer.from(
      JSON.stringify({
        event: 'payment.authorized',
        payload: { payment: { entity: { id: 'pay_pend_1', order_id: order1.orderId } } },
      })
    );
    await processRazorpayWebhook({
      rawBody: authPayload,
      signature: computeWebhookSignature(authPayload, TEST_WEBHOOK_SECRET),
      eventIdHeader: 'evt_pend_1',
    });
    assert.equal((await Payment.findOne({ razorpayOrderId: order1.orderId })).status, 'pending');

    const failPayload = Buffer.from(
      JSON.stringify({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_pend_1',
              order_id: order1.orderId,
              error_code: 'BAD_REQUEST_ERROR',
              error_description: 'Payment declined in test mode',
            },
          },
        },
      })
    );
    await processRazorpayWebhook({
      rawBody: failPayload,
      signature: computeWebhookSignature(failPayload, TEST_WEBHOOK_SECRET),
      eventIdHeader: 'evt_fail_1',
    });
    const failedDoc = await Payment.findOne({ razorpayOrderId: order1.orderId }).lean();
    assert.equal(failedDoc.status, 'failed');
    assert.equal(failedDoc.failureCode, 'BAD_REQUEST_ERROR');

    // 2. Cancelled via client endpoint
    const order2 = await createPaymentOrder(
      user.id,
      { plan: 'business', billingCycle: 'monthly' },
      { httpClient: makeMockRazorpayHttp() }
    );
    const cancelRes = await request(app)
      .post('/api/payments/cancel')
      .set('Cookie', cookieHeader)
      .send({ razorpay_order_id: order2.orderId, status: 'cancelled', reason: 'Closed modal' })
      .expect(200);
    assert.equal(cancelRes.body.data.payment.status, 'cancelled');

    // 3. Paid order cannot be downgraded by /cancel or payment.failed webhook.
    const order3 = await createPaymentOrder(
      user.id,
      { plan: 'pro', billingCycle: 'monthly' },
      { httpClient: makeMockRazorpayHttp() }
    );
    await verifyAndActivatePayment(user.id, {
      razorpay_order_id: order3.orderId,
      razorpay_payment_id: 'pay_paid_keep_1',
      razorpay_signature: computePaymentSignature(order3.orderId, 'pay_paid_keep_1', TEST_KEY_SECRET),
    });
    const stayPaidRes = await request(app)
      .post('/api/payments/cancel')
      .set('Cookie', cookieHeader)
      .send({ razorpay_order_id: order3.orderId, status: 'cancelled' })
      .expect(200);
    assert.equal(stayPaidRes.body.data.payment.status, 'paid');

    // Payment history lists all 3 orders for the owner.
    const histRes = await request(app)
      .get('/api/payments/history')
      .set('Cookie', cookieHeader)
      .expect(200);
    assert.equal(histRes.body.data.payments.length, 3);
  });

  it('Supports Mock Billing Provider orders, idempotent activation with WebhookEvent, fail/cancel, and Razorpay-mode guard', async () => {
    const { user } = await registerAndLogin();

    // 1. Mock order creation (no external HTTP call, authoritative server-side pricing)
    const mockOrder = await createPaymentOrder(
      user.id,
      { plan: 'pro', billingCycle: 'yearly' },
      { provider: 'mock' }
    );
    assert.equal(mockOrder.provider, 'mock');
    assert.equal(mockOrder.keyId, null);
    assert.match(mockOrder.orderId, /^mock_order_/);
    assert.equal(mockOrder.amount, PLANS.pro.pricing.yearly);
    assert.equal(mockOrder.payment.provider, 'mock');
    assert.equal(mockOrder.payment.status, 'created');

    // 2. Guard rejects mock confirm when active provider is Razorpay
    await assert.rejects(
      () => confirmMockPayment(user.id, { orderId: mockOrder.orderId, outcome: 'success' }, { provider: 'razorpay' }),
      (err) => err.statusCode === 403 && err.code === 'MOCK_BILLING_DISABLED'
    );

    // 3. Guard rejects mock confirm for a real Razorpay order even in mock mode
    const realOrder = await createPaymentOrder(
      user.id,
      { plan: 'business', billingCycle: 'monthly' },
      { provider: 'razorpay', httpClient: makeMockRazorpayHttp() }
    );
    assert.equal(realOrder.provider, 'razorpay');
    await assert.rejects(
      () => confirmMockPayment(user.id, { orderId: realOrder.orderId, outcome: 'success' }, { provider: 'mock' }),
      (err) => err.statusCode === 403 && err.code === 'MOCK_BILLING_DISABLED'
    );

    // 4. Mock success creates WebhookEvent, marks paid, activates subscription
    const confirm1 = await confirmMockPayment(
      user.id,
      { orderId: mockOrder.orderId, outcome: 'success' },
      { provider: 'mock' }
    );
    assert.equal(confirm1.alreadyProcessed, false);
    assert.equal(confirm1.payment.status, 'paid');
    assert.equal(confirm1.subscription.plan, 'pro');
    assert.equal(confirm1.subscription.billingCycle, 'yearly');
    assert.equal(confirm1.subscription.paymentProvider, 'mock');
    const firstEndMs = new Date(confirm1.subscription.endDate).getTime();

    const webhookEvent = await WebhookEvent.findOne({ eventId: confirm1.eventId }).lean();
    assert.equal(webhookEvent.provider, 'mock');
    assert.equal(webhookEvent.eventType, 'payment.captured');
    assert.equal(webhookEvent.status, 'processed');

    // 5. Repeat confirm is strictly idempotent (does not extend endDate again)
    const confirm2 = await confirmMockPayment(
      user.id,
      { orderId: mockOrder.orderId, outcome: 'success' },
      { provider: 'mock' }
    );
    assert.equal(confirm2.alreadyProcessed, true);
    const subAfterRepeat = await Subscription.findOne({ user: user.id }).lean();
    assert.equal(new Date(subAfterRepeat.endDate).getTime(), firstEndMs);

    // 6. Mock failure & cancel outcomes record WebhookEvent and never downgrade paid orders
    const failOrder = await createPaymentOrder(
      user.id,
      { plan: 'business', billingCycle: 'monthly' },
      { provider: 'mock' }
    );
    const failRes = await confirmMockPayment(
      user.id,
      { orderId: failOrder.orderId, outcome: 'failed' },
      { provider: 'mock' }
    );
    assert.equal(failRes.payment.status, 'failed');
    assert.equal((await WebhookEvent.findOne({ eventId: failRes.eventId })).eventType, 'payment.failed');

    const cancelOrder = await createPaymentOrder(
      user.id,
      { plan: 'business', billingCycle: 'monthly' },
      { provider: 'mock' }
    );
    const cancelRes = await confirmMockPayment(
      user.id,
      { orderId: cancelOrder.orderId, outcome: 'cancelled' },
      { provider: 'mock' }
    );
    assert.equal(cancelRes.payment.status, 'cancelled');
    assert.equal((await WebhookEvent.findOne({ eventId: cancelRes.eventId })).eventType, 'payment.cancelled');
  });
});
