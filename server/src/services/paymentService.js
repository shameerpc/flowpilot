import crypto from 'node:crypto';
import axios from 'axios';
import mongoose from 'mongoose';
import Payment from '../models/Payment.js';
import Subscription from '../models/Subscription.js';
import WebhookEvent from '../models/WebhookEvent.js';
import {
  CURRENCY,
  isPaidPlanId,
  BILLING_CYCLES,
  getPlanPricePaise,
} from '../config/plans.js';
import {
  activateSubscriptionFromPayment,
  applyPlanDowngradePolicies,
} from './subscriptionService.js';
import { recordAuditLog } from './auditLogService.js';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const RAZORPAY_ORDERS_URL = 'https://api.razorpay.com/v1/orders';
const RAZORPAY_TIMEOUT_MS = 15_000;

const toPublicPayment = (doc) => ({
  id: doc._id.toString(),
  plan: doc.plan,
  billingCycle: doc.billingCycle,
  amount: doc.amount,
  currency: doc.currency,
  provider: doc.provider,
  orderId: doc.razorpayOrderId,
  paymentId: doc.razorpayPaymentId ?? null,
  receipt: doc.receipt,
  status: doc.status,
  signatureVerified: Boolean(doc.signatureVerified),
  subscriptionActivatedAt: doc.subscriptionActivatedAt ?? null,
  paidAt: doc.paidAt ?? null,
  failureCode: doc.failureCode ?? null,
  failureReason: doc.failureReason ?? null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

const safeTimingEqualHex = (expectedHex, providedHex) => {
  if (typeof expectedHex !== 'string' || typeof providedHex !== 'string') {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const providedBuf = Buffer.from(providedHex.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
};

export const computePaymentSignature = (orderId, paymentId, keySecret) =>
  crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

export const computeWebhookSignature = (rawBody, webhookSecret) =>
  crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

export const verifyRazorpayPaymentSignature = ({ orderId, paymentId, signature }, keySecret) => {
  if (!keySecret || !orderId || !paymentId || !signature) return false;
  const expected = computePaymentSignature(orderId, paymentId, keySecret);
  return safeTimingEqualHex(expected, signature);
};

export const verifyRazorpayWebhookSignature = (rawBody, signature, webhookSecret) => {
  if (!webhookSecret || !signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = computeWebhookSignature(rawBody, webhookSecret);
  return safeTimingEqualHex(expected, signature);
};

const assertRazorpayTestCredentials = ({ keyId, keySecret }) => {
  if (!keyId || !keySecret) {
    throw new ApiError(
      503,
      'Razorpay payments are not configured on this server yet.',
      'PAYMENT_NOT_CONFIGURED'
    );
  }
  // Enforce Test Mode safety during this rollout phase.
  if (!keyId.startsWith('rzp_test_')) {
    throw new ApiError(
      503,
      'Only Razorpay Test Mode keys (rzp_test_*) are permitted right now.',
      'PAYMENT_TEST_MODE_ONLY'
    );
  }
};

// Determines the active billing provider ('razorpay' | 'mock').
// Explicit `options.provider` wins; otherwise falls back to env.billingProvider
// unless caller explicitly passed Razorpay key credentials in options.
export const resolveBillingProvider = (options = {}) => {
  if (options.provider === 'mock' || options.provider === 'razorpay') {
    return options.provider;
  }
  const hasExplicitKeyOverride =
    options.keyId !== undefined || options.keySecret !== undefined;
  if (hasExplicitKeyOverride) {
    return options.keyId || options.keySecret ? 'razorpay' : 'mock';
  }
  return env.billingProvider === 'mock' ? 'mock' : 'razorpay';
};

// Creates a payment order using authoritative server-side pricing from plans.js.
// Supports both Razorpay Test Mode and the simulated Mock Billing Provider.
export const createPaymentOrder = async (
  userId,
  { plan, billingCycle = 'monthly' } = {},
  options = {}
) => {
  const provider = resolveBillingProvider(options);
  const keyId = options.keyId !== undefined ? options.keyId : env.razorpayKeyId;
  const keySecret = options.keySecret !== undefined ? options.keySecret : env.razorpayKeySecret;
  const httpClient = options.httpClient || axios;

  if (!isPaidPlanId(plan)) {
    throw new ApiError(400, 'Plan must be one of: pro, business', 'INVALID_PLAN');
  }
  if (!BILLING_CYCLES.includes(billingCycle)) {
    throw new ApiError(400, 'Billing cycle must be monthly or yearly', 'INVALID_BILLING_CYCLE');
  }

  const amount = getPlanPricePaise(plan, billingCycle);
  if (!Number.isInteger(amount) || amount < 100) {
    throw new ApiError(500, 'Plan pricing is not configured properly', 'PRICING_NOT_CONFIGURED');
  }

  const receipt = `fp_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;

  if (provider === 'mock') {
    const orderId = `mock_order_${crypto.randomBytes(8).toString('hex')}`;
    const payment = await Payment.create({
      user: userId,
      plan,
      billingCycle,
      amount,
      currency: CURRENCY,
      provider: 'mock',
      razorpayOrderId: orderId,
      receipt,
      status: 'created',
    });

    return {
      provider: 'mock',
      keyId: null,
      orderId,
      amount,
      currency: CURRENCY,
      plan,
      billingCycle,
      receipt,
      payment: toPublicPayment(payment),
    };
  }

  assertRazorpayTestCredentials({ keyId, keySecret });

  const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  let razorpayOrder;
  try {
    const response = await httpClient.post(
      RAZORPAY_ORDERS_URL,
      {
        amount,
        currency: CURRENCY,
        receipt,
        notes: {
          userId: String(userId),
          plan,
          billingCycle,
        },
      },
      {
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        timeout: RAZORPAY_TIMEOUT_MS,
      }
    );
    razorpayOrder = response?.data;
  } catch (error) {
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
      if (env.nodeEnv !== 'test') {
        console.error('[razorpay] Create order timed out after', RAZORPAY_TIMEOUT_MS, 'ms');
      }
      throw new ApiError(504, 'Payment gateway timed out. Please try again.', 'PAYMENT_GATEWAY_TIMEOUT');
    }
    if (env.nodeEnv !== 'test') {
      const status = error?.response?.status ?? 'network';
      const rzpError = error?.response?.data?.error;
      const code = rzpError?.code || error?.code || 'UNKNOWN';
      const description = rzpError?.description || error?.message || 'Order creation failed';
      // Log status/code/description only — never log keyId/keySecret/Authorization headers.
      console.error(`[razorpay] Create order failed (status=${status}, code=${code}): ${description}`);
    }
    throw new ApiError(502, 'Unable to create payment order right now.', 'PAYMENT_GATEWAY_ERROR');
  }

  if (!razorpayOrder?.id || razorpayOrder.amount !== amount || razorpayOrder.currency !== CURRENCY) {
    throw new ApiError(502, 'Payment gateway returned an invalid order response.', 'PAYMENT_GATEWAY_ERROR');
  }

  const payment = await Payment.create({
    user: userId,
    plan,
    billingCycle,
    amount,
    currency: CURRENCY,
    provider: 'razorpay',
    razorpayOrderId: razorpayOrder.id,
    receipt,
    status: 'created',
  });

  return {
    provider: 'razorpay',
    keyId,
    orderId: razorpayOrder.id,
    amount,
    currency: CURRENCY,
    plan,
    billingCycle,
    receipt,
    payment: toPublicPayment(payment),
  };
};

// Atomically marks a Payment as paid and activates the subscription ONCE.
// Prevents double activation across concurrent /verify and /webhook calls.
const finalizePaidPaymentAndActivate = async ({
  paymentDoc,
  razorpayPaymentId,
  signatureVerified,
  source,
  now = new Date(),
}) => {
  // Atomic single-document transition ensures exactly one caller activates the subscription.
  const claimed = await Payment.findOneAndUpdate(
    {
      _id: paymentDoc._id,
      subscriptionActivatedAt: null,
      status: { $ne: 'paid' },
    },
    {
      $set: {
        status: 'paid',
        razorpayPaymentId,
        signatureVerified: Boolean(signatureVerified),
        paidAt: now,
        subscriptionActivatedAt: now,
        failureCode: null,
        failureReason: null,
      },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!claimed) {
    const fresh = await Payment.findById(paymentDoc._id).lean();
    return {
      alreadyProcessed: true,
      payment: toPublicPayment(fresh || paymentDoc),
      subscription: null,
    };
  }

  const paymentProvider = paymentDoc.provider || 'razorpay';
  const subscription = await activateSubscriptionFromPayment(claimed.user, {
    plan: claimed.plan,
    billingCycle: claimed.billingCycle,
    paymentProvider,
    paymentReference: razorpayPaymentId,
    now,
  });

  await recordAuditLog({
    actor: claimed.user,
    action: source === 'webhook' ? 'payment.webhook_captured' : 'payment.verified',
    resourceType: 'payment',
    resourceId: claimed._id.toString(),
    metadata: {
      orderId: claimed.razorpayOrderId,
      paymentId: razorpayPaymentId,
      provider: paymentProvider,
      plan: claimed.plan,
      billingCycle: claimed.billingCycle,
      amount: claimed.amount,
      currency: claimed.currency,
      source,
    },
  });

  await recordAuditLog({
    actor: claimed.user,
    action: 'subscription.upgraded',
    resourceType: 'subscription',
    resourceId: subscription.id,
    metadata: {
      plan: subscription.plan,
      billingCycle: subscription.billingCycle,
      status: subscription.status,
      paymentProvider,
      source,
    },
  });

  return {
    alreadyProcessed: false,
    payment: toPublicPayment(claimed),
    subscription,
  };
};

// Confirms a simulated Mock Billing payment using the exact same WebhookEvent deduplication
// and finalizePaidPaymentAndActivate state-sync path as Razorpay webhooks.
// Strictly rejected whenever active billing provider is 'razorpay' or order is non-mock.
export const confirmMockPayment = async (
  userId,
  { orderId, outcome = 'success', reason = null, code = null } = {},
  options = {}
) => {
  const activeProvider = resolveBillingProvider(options);
  if (activeProvider !== 'mock') {
    throw new ApiError(
      403,
      'Mock payment confirmation is disabled while Razorpay billing is active.',
      'MOCK_BILLING_DISABLED'
    );
  }

  const payment = await Payment.findOne({ razorpayOrderId: orderId, user: userId }).lean();
  if (!payment) {
    throw new ApiError(404, 'Payment order not found', 'PAYMENT_NOT_FOUND');
  }

  if (payment.provider !== 'mock') {
    throw new ApiError(
      403,
      'Cannot mock-confirm a payment created by a real payment gateway.',
      'MOCK_BILLING_DISABLED'
    );
  }

  if (outcome === 'failed' || outcome === 'cancelled') {
    const updated = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        user: userId,
        status: { $in: ['created', 'pending'] },
      },
      {
        $set: {
          status: outcome,
          failureCode: code ? String(code).slice(0, 100) : outcome === 'failed' ? 'SIMULATED_FAILURE' : null,
          failureReason: reason
            ? String(reason).slice(0, 300)
            : outcome === 'failed'
              ? 'Simulated payment failure in Test Mode'
              : 'Simulated checkout cancelled by user',
        },
      },
      { returnDocument: 'after' }
    ).lean();

    const eventId = `mock_evt_${payment.razorpayOrderId}_${outcome}`;
    try {
      await WebhookEvent.create({
        provider: 'mock',
        eventId,
        eventType: outcome === 'failed' ? 'payment.failed' : 'payment.cancelled',
        orderId: payment.razorpayOrderId,
        paymentId: null,
        status: 'processed',
        processedAt: new Date(),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }

    if (updated) {
      await recordAuditLog({
        actor: userId,
        action: outcome === 'failed' ? 'payment.failed' : 'payment.cancelled',
        resourceType: 'payment',
        resourceId: updated._id.toString(),
        status: outcome === 'failed' ? 'failure' : 'success',
        metadata: {
          provider: 'mock',
          orderId: updated.razorpayOrderId,
          plan: updated.plan,
          billingCycle: updated.billingCycle,
          code: updated.failureCode,
          reason: updated.failureReason,
          source: 'mock_webhook',
        },
      });
    }

    return {
      alreadyProcessed: !updated,
      provider: 'mock',
      eventId,
      payment: toPublicPayment(updated || payment),
      subscription: null,
    };
  }

  const mockPaymentId = `mock_pay_${payment.razorpayOrderId.replace(/^mock_order_/, '')}`;
  const eventId = `mock_evt_${payment.razorpayOrderId}_captured`;

  let webhookDoc = null;
  let duplicateWebhook = false;
  try {
    webhookDoc = await WebhookEvent.create({
      provider: 'mock',
      eventId,
      eventType: 'payment.captured',
      orderId: payment.razorpayOrderId,
      paymentId: mockPaymentId,
      status: 'processing',
    });
  } catch (error) {
    if (error?.code === 11000) {
      duplicateWebhook = true;
    } else {
      throw error;
    }
  }

  if (duplicateWebhook) {
    const fresh = await Payment.findById(payment._id).lean();
    return {
      alreadyProcessed: true,
      provider: 'mock',
      eventId,
      payment: toPublicPayment(fresh || payment),
      subscription: null,
    };
  }

  try {
    const result = await finalizePaidPaymentAndActivate({
      paymentDoc: payment,
      razorpayPaymentId: mockPaymentId,
      signatureVerified: true,
      source: 'webhook',
    });

    await WebhookEvent.updateOne(
      { _id: webhookDoc._id },
      { $set: { status: 'processed', processedAt: new Date() } }
    );

    return {
      alreadyProcessed: result.alreadyProcessed,
      provider: 'mock',
      eventId,
      payment: result.payment,
      subscription: result.subscription,
    };
  } catch (error) {
    await WebhookEvent.updateOne(
      { _id: webhookDoc._id },
      { $set: { status: 'failed', processedAt: new Date() } }
    );
    throw error;
  }
};

// Verifies frontend Razorpay checkout callback signature strictly on the backend.
export const verifyAndActivatePayment = async (
  userId,
  { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature },
  options = {}
) => {
  const keySecret = options.keySecret !== undefined ? options.keySecret : env.razorpayKeySecret;
  if (!keySecret) {
    throw new ApiError(
      503,
      'Razorpay payments are not configured on this server yet.',
      'PAYMENT_NOT_CONFIGURED'
    );
  }

  const payment = await Payment.findOne({ razorpayOrderId: orderId, user: userId }).lean();
  if (!payment) {
    throw new ApiError(404, 'Payment order not found', 'PAYMENT_NOT_FOUND');
  }

  const isValid = verifyRazorpayPaymentSignature(
    { orderId, paymentId, signature },
    keySecret
  );

  if (!isValid) {
    // Only transition non-paid orders to failed; never downgrade an already-paid order.
    await Payment.updateOne(
      { _id: payment._id, status: { $ne: 'paid' } },
      {
        $set: {
          status: 'failed',
          failureCode: 'INVALID_SIGNATURE',
          failureReason: 'Payment signature verification failed',
        },
      }
    );

    await recordAuditLog({
      actor: userId,
      action: 'payment.verification_failed',
      resourceType: 'payment',
      resourceId: payment._id.toString(),
      status: 'failure',
      metadata: { orderId, paymentId, reason: 'invalid_signature' },
    });

    throw new ApiError(400, 'Invalid payment signature', 'INVALID_PAYMENT_SIGNATURE');
  }

  try {
    return await finalizePaidPaymentAndActivate({
      paymentDoc: payment,
      razorpayPaymentId: paymentId,
      signatureVerified: true,
      source: 'verify',
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new ApiError(
        409,
        'This payment ID is already associated with another order',
        'PAYMENT_ALREADY_USED'
      );
    }
    throw error;
  }
};

// Allows the checkout UI to mark an unpaid order as cancelled or failed (never paid).
export const markPaymentCancelledOrFailed = async (
  userId,
  { razorpay_order_id: orderId, status = 'cancelled', reason = null, code = null }
) => {
  const updated = await Payment.findOneAndUpdate(
    {
      razorpayOrderId: orderId,
      user: userId,
      status: { $in: ['created', 'pending'] },
    },
    {
      $set: {
        status: status === 'failed' ? 'failed' : 'cancelled',
        failureCode: code ? String(code).slice(0, 100) : null,
        failureReason: reason ? String(reason).slice(0, 300) : null,
      },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!updated) {
    const existing = await Payment.findOne({ razorpayOrderId: orderId, user: userId }).lean();
    if (!existing) {
      throw new ApiError(404, 'Payment order not found', 'PAYMENT_NOT_FOUND');
    }
    return toPublicPayment(existing);
  }

  await recordAuditLog({
    actor: userId,
    action: status === 'failed' ? 'payment.failed' : 'payment.cancelled',
    resourceType: 'payment',
    resourceId: updated._id.toString(),
    status: status === 'failed' ? 'failure' : 'success',
    metadata: {
      orderId: updated.razorpayOrderId,
      plan: updated.plan,
      billingCycle: updated.billingCycle,
      code: updated.failureCode,
      reason: updated.failureReason,
    },
  });

  return toPublicPayment(updated);
};

// Verifies raw-body webhook signature and guarantees idempotent event processing.
export const processRazorpayWebhook = async (
  { rawBody, signature, eventIdHeader },
  options = {}
) => {
  const webhookSecret =
    options.webhookSecret !== undefined ? options.webhookSecret : env.razorpayWebhookSecret;

  if (!webhookSecret) {
    throw new ApiError(
      503,
      'Razorpay webhook secret is not configured on this server.',
      'WEBHOOK_NOT_CONFIGURED'
    );
  }

  if (!Buffer.isBuffer(rawBody) || !verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
    throw new ApiError(400, 'Invalid webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Webhook body must contain valid JSON', 'INVALID_JSON');
  }

  const eventType = typeof payload?.event === 'string' ? payload.event : 'unknown';
  const paymentEntity = payload?.payload?.payment?.entity || null;
  const orderEntity = payload?.payload?.order?.entity || null;
  const orderId = paymentEntity?.order_id || orderEntity?.id || null;
  const paymentId = paymentEntity?.id || null;

  const eventId =
    (typeof eventIdHeader === 'string' && eventIdHeader.trim()) ||
    crypto.createHash('sha256').update(rawBody).digest('hex');

  // Idempotency lock via unique eventId index.
  let webhookDoc;
  try {
    webhookDoc = await WebhookEvent.create({
      provider: 'razorpay',
      eventId,
      eventType,
      orderId,
      paymentId,
      status: 'processing',
    });
  } catch (error) {
    if (error?.code === 11000) {
      return { received: true, duplicate: true, eventType, eventId };
    }
    throw error;
  }

  try {
    // Handle subscription lifecycle events (charged / updated / cancelled / halted)
    // using notes.userId / notes.plan when no Payment orderId is attached.
    if (
      eventType === 'subscription.charged' ||
      eventType === 'subscription.updated' ||
      eventType === 'subscription.cancelled' ||
      eventType === 'subscription.halted'
    ) {
      const subEntity = payload?.payload?.subscription?.entity || null;
      const notes = subEntity?.notes || {};
      const userIdStr = notes.userId || null;

      let targetUserId = null;
      if (userIdStr && mongoose.isValidObjectId(userIdStr)) {
        targetUserId = userIdStr;
      } else if (orderId) {
        const linkedPayment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
        targetUserId = linkedPayment?.user?.toString() || null;
      }

      if (!targetUserId) {
        await WebhookEvent.updateOne(
          { _id: webhookDoc._id },
          { $set: { status: 'ignored', processedAt: new Date() } }
        );
        return { received: true, duplicate: false, status: 'ignored', eventType };
      }

      const subPlan = notes.plan;
      const subCycle = BILLING_CYCLES.includes(notes.billingCycle)
        ? notes.billingCycle
        : 'monthly';

      if (eventType === 'subscription.charged' || eventType === 'subscription.updated') {
        if (isPaidPlanId(subPlan)) {
          const updatedSub = await activateSubscriptionFromPayment(targetUserId, {
            plan: subPlan,
            billingCycle: subCycle,
            paymentProvider: 'razorpay',
            paymentReference: paymentId || subEntity?.id || null,
          });
          await recordAuditLog({
            actor: targetUserId,
            action: eventType === 'subscription.charged' ? 'subscription.charged' : 'subscription.updated',
            resourceType: 'subscription',
            resourceId: updatedSub.id,
            metadata: { plan: subPlan, billingCycle: subCycle, source: 'webhook', eventType },
          });
        } else if (subPlan === 'free') {
          const existingSub = await Subscription.findOneAndUpdate(
            { user: targetUserId },
            { $set: { plan: 'free', status: 'active', endDate: null, billingCycle: 'monthly' } },
            { returnDocument: 'after' }
          ).lean();
          await applyPlanDowngradePolicies(targetUserId, 'free');
          await recordAuditLog({
            actor: targetUserId,
            action: 'subscription.downgraded',
            resourceType: 'subscription',
            resourceId: existingSub?._id?.toString() || null,
            metadata: { plan: 'free', source: 'webhook', eventType },
          });
        }
      } else {
        const nextStatus = eventType === 'subscription.halted' ? 'expired' : 'cancelled';
        const existingSub = await Subscription.findOneAndUpdate(
          { user: targetUserId },
          { $set: { status: nextStatus } },
          { returnDocument: 'after' }
        ).lean();
        if (nextStatus === 'expired') {
          await applyPlanDowngradePolicies(targetUserId, 'free');
        }
        await recordAuditLog({
          actor: targetUserId,
          action: eventType === 'subscription.halted' ? 'subscription.halted' : 'subscription.cancelled',
          resourceType: 'subscription',
          resourceId: existingSub?._id?.toString() || null,
          status: eventType === 'subscription.halted' ? 'failure' : 'success',
          metadata: { status: nextStatus, source: 'webhook', eventType },
        });
      }

      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'processed', processedAt: new Date() } }
      );
      return { received: true, duplicate: false, status: 'processed', eventType };
    }

    if (!orderId) {
      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'ignored', processedAt: new Date() } }
      );
      return { received: true, duplicate: false, status: 'ignored', eventType };
    }

    const payment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
    if (!payment) {
      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'ignored', processedAt: new Date() } }
      );
      return { received: true, duplicate: false, status: 'ignored', eventType };
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const capturedPaymentId = paymentId || payment.razorpayPaymentId || `order_${orderId}`;
      const result = await finalizePaidPaymentAndActivate({
        paymentDoc: payment,
        razorpayPaymentId: capturedPaymentId,
        signatureVerified: true,
        source: 'webhook',
      });

      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'processed', processedAt: new Date() } }
      );
      return {
        received: true,
        duplicate: result.alreadyProcessed,
        status: 'processed',
        eventType,
      };
    }

    if (eventType === 'payment.failed') {
      const failureCode = paymentEntity?.error_code || 'PAYMENT_FAILED';
      const failureReason = paymentEntity?.error_description || 'Payment failed at gateway';
      const updated = await Payment.findOneAndUpdate(
        { _id: payment._id, status: { $ne: 'paid' } },
        {
          $set: {
            status: 'failed',
            razorpayPaymentId: paymentId || payment.razorpayPaymentId,
            failureCode: String(failureCode).slice(0, 100),
            failureReason: String(failureReason).slice(0, 300),
          },
        },
        { returnDocument: 'after' }
      ).lean();

      if (updated) {
        await recordAuditLog({
          actor: payment.user,
          action: 'payment.failed',
          resourceType: 'payment',
          resourceId: payment._id.toString(),
          status: 'failure',
          metadata: { orderId, paymentId, code: failureCode, reason: failureReason, source: 'webhook' },
        });
      }

      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'processed', processedAt: new Date() } }
      );
      return { received: true, duplicate: false, status: 'processed', eventType };
    }

    if (eventType === 'payment.authorized') {
      await Payment.updateOne(
        { _id: payment._id, status: 'created' },
        {
          $set: {
            status: 'pending',
            razorpayPaymentId: paymentId || payment.razorpayPaymentId,
          },
        }
      );

      await WebhookEvent.updateOne(
        { _id: webhookDoc._id },
        { $set: { status: 'processed', processedAt: new Date() } }
      );
      return { received: true, duplicate: false, status: 'processed', eventType };
    }

    await WebhookEvent.updateOne(
      { _id: webhookDoc._id },
      { $set: { status: 'ignored', processedAt: new Date() } }
    );
    return { received: true, duplicate: false, status: 'ignored', eventType };
  } catch (error) {
    await WebhookEvent.updateOne(
      { _id: webhookDoc._id },
      { $set: { status: 'failed', processedAt: new Date() } }
    );
    throw error;
  }
};

export const listPaymentsForUser = async (userId, { page = 1, limit = 10 } = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const skip = (safePage - 1) * safeLimit;

  const filter = { user: userId };
  const [docs, total] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(safeLimit).lean(),
    Payment.countDocuments(filter),
  ]);

  return {
    payments: docs.map(toPublicPayment),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: total === 0 ? 1 : Math.ceil(total / safeLimit),
    },
  };
};
