import crypto from 'node:crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import {
  DEFAULT_PLAN_ID,
  BILLING_CYCLES,
  isValidPlanId,
  getPlanConfig,
  getShortestScheduleForPlan,
  listPlans,
} from '../config/plans.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';

// Development-only upgrade simulation is blocked whenever running in production.
export const isUpgradeSimulationAllowed = () =>
  !env.isProduction && process.env.NODE_ENV !== 'production';

export const assertUpgradeSimulationAllowed = () => {
  if (!isUpgradeSimulationAllowed()) {
    throw new ApiError(
      403,
      'Development plan upgrade simulation is not available in production',
      'UPGRADE_SIMULATION_DISABLED'
    );
  }
};

// Monthly audit windows use UTC calendar months (1st of month 00:00:00.000 UTC).
export const getUsagePeriod = (now = new Date()) => {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0)
  );
  return { start, end };
};

const addCalendarMonthsClamped = (date, months) => {
  const result = new Date(date.getTime());
  const originalDay = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const daysInTargetMonth = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)
  ).getUTCDate();
  result.setUTCDate(Math.min(originalDay, daysInTargetMonth));
  return result;
};

export const addBillingCycle = (date, billingCycle) =>
  billingCycle === 'yearly'
    ? addCalendarMonthsClamped(date, 12)
    : addCalendarMonthsClamped(date, 1);

// Active subscriptions are entitled until endDate (if set). Cancelled subscriptions
// keep access until endDate when a period end exists; expired ones lose paid access.
export const isSubscriptionEntitled = (subscription, now = new Date()) => {
  if (!subscription) return false;
  const nowMs = now.getTime();
  const endMs = subscription.endDate ? new Date(subscription.endDate).getTime() : null;

  if (subscription.status === 'active') {
    return endMs === null || endMs > nowMs;
  }

  if (subscription.status === 'cancelled') {
    return endMs !== null && endMs > nowMs;
  }

  return false;
};

const isPeriodOutsideWindow = (usagePeriodStart, start, end) => {
  if (!usagePeriodStart) return true;
  const value = new Date(usagePeriodStart).getTime();
  return value < start.getTime() || value >= end.getTime();
};

// Atomic compare-and-swap reset keyed on the old period start, so concurrent resets
// can never wipe audits already consumed inside the current month.
const resetUsageWindowIfStale = async (subscription, start, end) => {
  if (!isPeriodOutsideWindow(subscription.usagePeriodStart, start, end)) {
    return false;
  }

  await Subscription.updateOne(
    { _id: subscription._id, usagePeriodStart: subscription.usagePeriodStart },
    { $set: { auditsUsedThisMonth: 0, usagePeriodStart: start } }
  );

  return true;
};

// Atomically provisions a default Free subscription on first access. Safe under
// concurrent requests thanks to the unique index on `user` + duplicate-key retry.
const ensureSubscription = async (userId, now) => {
  const { start } = getUsagePeriod(now);

  try {
    return await Subscription.findOneAndUpdate(
      { user: userId },
      {
        $setOnInsert: {
          user: userId,
          plan: DEFAULT_PLAN_ID,
          status: 'active',
          startDate: now,
          endDate: null,
          billingCycle: 'monthly',
          paymentProvider: null,
          paymentReference: null,
          auditsUsedThisMonth: 0,
          usagePeriodStart: start,
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await Subscription.findOne({ user: userId }).lean();
      if (existing) return existing;
      return Subscription.findOneAndUpdate(
        { user: userId },
        {
          $setOnInsert: {
            user: userId,
            plan: DEFAULT_PLAN_ID,
            status: 'active',
            startDate: now,
            endDate: null,
            billingCycle: 'monthly',
            paymentProvider: null,
            paymentReference: null,
            auditsUsedThisMonth: 0,
            usagePeriodStart: start,
          },
        },
        { upsert: true, returnDocument: 'after' }
      ).lean();
    }
    throw error;
  }
};

// Reconciles a user's existing websites with a target plan's entitlements:
// - Keeps the oldest N websites active (isPausedByPlan: false), pauses excess when N !== null.
// - Unpauses all websites when target plan has unlimited websites (maxWebsites: null).
// - Clamps every website's schedule down to the target plan's shortest allowed schedule.
export const applyPlanDowngradePolicies = async (userId, targetPlanId) => {
  const WebsiteModel = mongoose.models.Website;
  if (!WebsiteModel) {
    return { pausedCount: 0, unpausedCount: 0, clampedScheduleCount: 0 };
  }

  const planConfig = getPlanConfig(targetPlanId);
  const shortestSchedule = getShortestScheduleForPlan(targetPlanId);
  const disallowedSchedules =
    planConfig.shortestScheduleMinutes >= 1440
      ? ['hourly', 'every_15m']
      : planConfig.shortestScheduleMinutes >= 60
        ? ['every_15m']
        : [];

  let pausedCount = 0;
  let unpausedCount = 0;

  if (planConfig.maxWebsites === null) {
    const res = await WebsiteModel.updateMany(
      { user: userId, isPausedByPlan: true },
      { $set: { isPausedByPlan: false } }
    );
    unpausedCount = res.modifiedCount;
  } else {
    const websites = await WebsiteModel.find({ user: userId })
      .sort({ createdAt: 1, _id: 1 })
      .select('_id isPausedByPlan')
      .lean();

    const keepIds = websites.slice(0, planConfig.maxWebsites).map((w) => w._id);
    const pauseIds = websites.slice(planConfig.maxWebsites).map((w) => w._id);

    if (keepIds.length > 0) {
      const keepRes = await WebsiteModel.updateMany(
        { _id: { $in: keepIds }, isPausedByPlan: true },
        { $set: { isPausedByPlan: false } }
      );
      unpausedCount = keepRes.modifiedCount;
    }

    if (pauseIds.length > 0) {
      const pauseRes = await WebsiteModel.updateMany(
        { _id: { $in: pauseIds }, isPausedByPlan: { $ne: true } },
        { $set: { isPausedByPlan: true } }
      );
      pausedCount = pauseRes.modifiedCount;
    }
  }

  let clampedScheduleCount = 0;
  if (disallowedSchedules.length > 0) {
    const clampRes = await WebsiteModel.updateMany(
      { user: userId, schedule: { $in: disallowedSchedules } },
      { $set: { schedule: shortestSchedule } }
    );
    clampedScheduleCount = clampRes.modifiedCount;
  }

  return { pausedCount, unpausedCount, clampedScheduleCount };
};

// Resolves the authoritative backend subscription state, applying lazy expiry and
// monthly usage resets. Never trusts User.subscriptionPlan or client-supplied data.
export const resolveEffectiveAccess = async (userId, { now = new Date() } = {}) => {
  let subscription = await ensureSubscription(userId, now);
  const { start, end } = getUsagePeriod(now);

  await resetUsageWindowIfStale(subscription, start, end);

  // Lazily persist expiry if an active subscription's endDate has passed.
  let justExpired = false;
  if (
    subscription.status === 'active' &&
    subscription.endDate &&
    new Date(subscription.endDate).getTime() <= now.getTime()
  ) {
    const expireRes = await Subscription.updateOne(
      { _id: subscription._id, status: 'active', endDate: { $lte: now } },
      { $set: { status: 'expired' } }
    );
    justExpired = expireRes.modifiedCount === 1;
  }

  subscription = await Subscription.findOne({ user: userId }).lean();
  if (!subscription) {
    throw new ApiError(404, 'Subscription not found', 'SUBSCRIPTION_NOT_FOUND');
  }

  const isEntitled = isSubscriptionEntitled(subscription, now);
  const planId =
    isEntitled && isValidPlanId(subscription.plan)
      ? subscription.plan
      : DEFAULT_PLAN_ID;
  const planConfig = getPlanConfig(planId);

  if (justExpired) {
    await applyPlanDowngradePolicies(userId, planId);
  }

  // Keep legacy User.subscriptionPlan mirror consistent for auth profile responses.
  await User.updateOne(
    { _id: userId, subscriptionPlan: { $ne: planId } },
    { $set: { subscriptionPlan: planId } }
  );

  return { subscription, planId, planConfig, isEntitled, periodStart: start, periodEnd: end };
};

const toPublicSubscription = (access, now = new Date()) => {
  const { subscription, planId, planConfig, isEntitled, periodStart, periodEnd } = access;
  const auditsUsed = subscription.auditsUsedThisMonth ?? 0;
  const monthlyAuditLimit = planConfig.monthlyAudits;

  return {
    id: subscription._id.toString(),
    plan: subscription.plan,
    effectivePlan: planId,
    status: subscription.status,
    isActive: isEntitled,
    isExpired:
      subscription.status === 'expired' ||
      (subscription.endDate != null &&
        new Date(subscription.endDate).getTime() <= now.getTime()),
    startDate: subscription.startDate,
    endDate: subscription.endDate ?? null,
    billingCycle: subscription.billingCycle,
    paymentProvider: subscription.paymentProvider ?? null,
    paymentReference: subscription.paymentReference ?? null,
    limits: {
      maxWebsites: planConfig.maxWebsites,
      monthlyAudits: planConfig.monthlyAudits,
      shortestScheduleMinutes: planConfig.shortestScheduleMinutes,
      aiSuggestions: planConfig.aiSuggestions,
      queuePriority: planConfig.queuePriority,
    },
    usage: {
      auditsUsed,
      monthlyAuditLimit,
      remainingAudits: Math.max(0, monthlyAuditLimit - auditsUsed),
      periodStart,
      periodEnd,
    },
    createdAt: subscription.createdAt,
    updatedAt: subscription.updatedAt,
  };
};

export const getAvailablePlans = () => listPlans();

export const getCurrentSubscription = async (userId) => {
  const now = new Date();
  const access = await resolveEffectiveAccess(userId, { now });
  return toPublicSubscription(access, now);
};

export const upgradeSubscriptionPlan = async (
  userId,
  { plan, billingCycle = 'monthly' } = {}
) => {
  // Enforced in the service as well as route middleware (defense in depth).
  assertUpgradeSimulationAllowed();

  if (!isValidPlanId(plan)) {
    throw new ApiError(
      400,
      'Plan must be one of: free, pro, business',
      'INVALID_PLAN'
    );
  }

  if (!BILLING_CYCLES.includes(billingCycle)) {
    throw new ApiError(
      400,
      'Billing cycle must be monthly or yearly',
      'INVALID_BILLING_CYCLE'
    );
  }

  const now = new Date();
  const existing = await ensureSubscription(userId, now);
  const { start, end } = getUsagePeriod(now);

  // Only reset usage if its monthly window is stale — upgrading or downgrading
  // mid-month must not wipe audits already used this month.
  await resetUsageWindowIfStale(existing, start, end);

  const isFree = plan === DEFAULT_PLAN_ID;

  await Subscription.updateOne(
    { user: userId },
    {
      $set: {
        plan,
        status: 'active',
        startDate: now,
        endDate: isFree ? null : addBillingCycle(now, billingCycle),
        billingCycle,
        paymentProvider: isFree ? null : 'development',
        paymentReference: isFree ? null : `dev_${crypto.randomUUID()}`,
      },
    }
  );

  await applyPlanDowngradePolicies(userId, plan);
  const access = await resolveEffectiveAccess(userId, { now });
  return toPublicSubscription(access, now);
};

// Activates or extends a paid subscription ONLY after backend-verified payment.
// Must never be called directly from unverified client callbacks.
export const activateSubscriptionFromPayment = async (
  userId,
  { plan, billingCycle = 'monthly', paymentProvider = 'razorpay', paymentReference, now = new Date() } = {}
) => {
  if (!isValidPlanId(plan) || plan === DEFAULT_PLAN_ID) {
    throw new ApiError(400, 'Paid plan must be one of: pro, business', 'INVALID_PLAN');
  }

  if (!BILLING_CYCLES.includes(billingCycle)) {
    throw new ApiError(400, 'Billing cycle must be monthly or yearly', 'INVALID_BILLING_CYCLE');
  }

  const existing = await ensureSubscription(userId, now);
  const { start, end } = getUsagePeriod(now);

  // Preserve current-month audit usage on mid-month upgrades/renewals.
  await resetUsageWindowIfStale(existing, start, end);

  const hasActiveSamePlan =
    existing.status === 'active' &&
    existing.plan === plan &&
    existing.endDate &&
    new Date(existing.endDate).getTime() > now.getTime();

  const baseDate = hasActiveSamePlan ? new Date(existing.endDate) : now;
  const nextEndDate = addBillingCycle(baseDate, billingCycle);

  await Subscription.updateOne(
    { user: userId },
    {
      $set: {
        plan,
        status: 'active',
        startDate: hasActiveSamePlan ? existing.startDate : now,
        endDate: nextEndDate,
        billingCycle,
        paymentProvider,
        paymentReference: paymentReference || null,
      },
    }
  );

  await applyPlanDowngradePolicies(userId, plan);
  const access = await resolveEffectiveAccess(userId, { now });
  return toPublicSubscription(access, now);
};

const assertPositiveAmount = (amount, label) => {
  if (!Number.isInteger(amount) || amount < 1) {
    throw new ApiError(
      400,
      `${label} must be a positive integer`,
      'INVALID_USAGE_AMOUNT'
    );
  }
};

const resolveWebsiteCount = async (userId, countWebsites) => {
  let counter = countWebsites;
  if (counter === undefined || counter === null) {
    counter = mongoose.models.Website;
  }

  let count;
  if (counter && typeof counter.countDocuments === 'function') {
    count = await counter.countDocuments({
      $or: [{ user: userId }, { owner: userId }],
    });
  } else if (typeof counter === 'function') {
    count = await counter(userId);
  } else {
    // Fail closed: never silently allow website creation when we cannot count.
    throw new ApiError(
      500,
      'Website limit counter is not configured',
      'USAGE_LIMIT_NOT_CONFIGURED'
    );
  }

  if (!Number.isFinite(count) || count < 0) {
    throw new ApiError(
      500,
      'Website count could not be determined safely',
      'USAGE_LIMIT_NOT_CONFIGURED'
    );
  }

  return Math.floor(count);
};

// Checks whether the user can add `additional` websites (default 1).
// `countWebsites` is backend-supplied (Mongoose model or function of authenticated userId).
export const checkWebsiteLimit = async (
  userId,
  countWebsites,
  { additional = 1, now = new Date() } = {}
) => {
  assertPositiveAmount(additional, 'additional');

  const { planId, planConfig } = await resolveEffectiveAccess(userId, { now });
  const maxWebsites = planConfig.maxWebsites;
  const currentCount = await resolveWebsiteCount(userId, countWebsites);

  // Unlimited websites (Business plan: maxWebsites === null).
  if (maxWebsites === null) {
    return {
      allowed: true,
      plan: planId,
      maxWebsites: null,
      currentCount,
      remaining: null,
    };
  }

  const remaining = Math.max(0, maxWebsites - currentCount);

  if (currentCount + additional > maxWebsites) {
    throw new ApiError(
      403,
      `Website limit of ${maxWebsites} reached for ${planId} plan`,
      'WEBSITE_LIMIT_EXCEEDED',
      { plan: planId, maxWebsites, currentCount, remaining }
    );
  }

  return {
    allowed: true,
    plan: planId,
    maxWebsites,
    currentCount,
    remaining,
  };
};

// Non-mutating check (resets stale monthly window first, does not increment usage).
export const checkMonthlyAuditLimit = async (
  userId,
  { amount = 1, now = new Date() } = {}
) => {
  assertPositiveAmount(amount, 'amount');

  const { subscription, planId, planConfig } = await resolveEffectiveAccess(userId, {
    now,
  });
  const monthlyAuditLimit = planConfig.monthlyAudits;
  const auditsUsed = subscription.auditsUsedThisMonth ?? 0;
  const remainingAudits = Math.max(0, monthlyAuditLimit - auditsUsed);

  if (auditsUsed + amount > monthlyAuditLimit) {
    throw new ApiError(
      403,
      `Monthly audit limit of ${monthlyAuditLimit} reached for ${planId} plan`,
      'AUDIT_LIMIT_EXCEEDED',
      { plan: planId, monthlyAuditLimit, auditsUsed, remainingAudits }
    );
  }

  return {
    allowed: true,
    plan: planId,
    monthlyAuditLimit,
    auditsUsed,
    remainingAudits,
  };
};

// Atomically checks and consumes monthly audits in MongoDB. Concurrent direct API
// calls can never push usage past the server-side plan limit.
export const consumeMonthlyAudits = async (
  userId,
  { amount = 1, now = new Date() } = {}
) => {
  assertPositiveAmount(amount, 'amount');

  const { planId, planConfig, periodStart, periodEnd } = await resolveEffectiveAccess(
    userId,
    { now }
  );
  const monthlyAuditLimit = planConfig.monthlyAudits;

  const updated = await Subscription.findOneAndUpdate(
    {
      user: userId,
      usagePeriodStart: periodStart,
      auditsUsedThisMonth: { $gte: 0, $lte: monthlyAuditLimit - amount },
    },
    { $inc: { auditsUsedThisMonth: amount } },
    { returnDocument: 'after', runValidators: true }
  ).lean();

  if (!updated) {
    const fresh = await Subscription.findOne({ user: userId }).lean();
    const auditsUsed = fresh?.auditsUsedThisMonth ?? monthlyAuditLimit;
    const remainingAudits = Math.max(0, monthlyAuditLimit - auditsUsed);

    throw new ApiError(
      403,
      `Monthly audit limit of ${monthlyAuditLimit} reached for ${planId} plan`,
      'AUDIT_LIMIT_EXCEEDED',
      { plan: planId, monthlyAuditLimit, auditsUsed, remainingAudits }
    );
  }

  return {
    allowed: true,
    consumed: amount,
    plan: planId,
    monthlyAuditLimit,
    auditsUsed: updated.auditsUsedThisMonth,
    remainingAudits: Math.max(0, monthlyAuditLimit - updated.auditsUsedThisMonth),
    periodStart,
    periodEnd,
  };
};
