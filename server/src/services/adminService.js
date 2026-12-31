import mongoose from 'mongoose';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import Website from '../models/Website.js';
import Subscription from '../models/Subscription.js';
import Payment from '../models/Payment.js';
import JobLock from '../models/JobLock.js';
import { CURRENCY } from '../config/plans.js';
import { getCronStatus } from './cronService.js';
import { ApiError } from '../utils/ApiError.js';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toSafeUser = (user) => ({
  id: user._id.toString(),
  name: user.name,
  email: user.email,
  role: user.role,
  isActive: user.isActive,
  subscriptionPlan: user.subscriptionPlan,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const toOwnerRef = (user) => {
  if (!user || typeof user !== 'object') return null;
  return {
    id: user._id ? user._id.toString() : String(user),
    name: user.name ?? null,
    email: user.email ?? null,
  };
};

const toPagination = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: total === 0 ? 1 : Math.ceil(total / limit),
});

export const getAdminOverview = async () => {
  const [
    totalUsers,
    activeUsers,
    adminUsers,
    totalWebsites,
    activeWebsites,
    verifiedWebsites,
    pendingWebsites,
    failedWebsites,
    activeSubscriptions,
    expiredSubscriptions,
    cancelledSubscriptions,
    proSubscribers,
    businessSubscribers,
    paymentStats,
  ] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ isActive: true }),
    User.countDocuments({ role: 'admin' }),
    Website.countDocuments({}),
    Website.countDocuments({ status: 'active' }),
    Website.countDocuments({ verificationStatus: 'verified' }),
    Website.countDocuments({ verificationStatus: 'pending' }),
    Website.countDocuments({ verificationStatus: 'failed' }),
    Subscription.countDocuments({ status: 'active' }),
    Subscription.countDocuments({ status: 'expired' }),
    Subscription.countDocuments({ status: 'cancelled' }),
    Subscription.countDocuments({ status: 'active', plan: 'pro' }),
    Subscription.countDocuments({ status: 'active', plan: 'business' }),
    Payment.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          amountSum: { $sum: '$amount' },
        },
      },
    ]),
  ]);

  const paymentCounts = { total: 0, created: 0, pending: 0, paid: 0, failed: 0, cancelled: 0 };
  let revenuePaise = 0;

  for (const row of paymentStats) {
    paymentCounts.total += row.count;
    if (Object.prototype.hasOwnProperty.call(paymentCounts, row._id)) {
      paymentCounts[row._id] = row.count;
    }
    if (row._id === 'paid') {
      revenuePaise = row.amountSum;
    }
  }

  return {
    users: {
      total: totalUsers,
      active: activeUsers,
      inactive: Math.max(0, totalUsers - activeUsers),
      admins: adminUsers,
    },
    websites: {
      total: totalWebsites,
      active: activeWebsites,
      inactive: Math.max(0, totalWebsites - activeWebsites),
      verified: verifiedWebsites,
      pending: pendingWebsites,
      failed: failedWebsites,
    },
    subscriptions: {
      active: activeSubscriptions,
      expired: expiredSubscriptions,
      cancelled: cancelledSubscriptions,
      pro: proSubscribers,
      business: businessSubscribers,
    },
    payments: {
      ...paymentCounts,
      revenuePaise,
      currency: CURRENCY,
    },
  };
};

export const listAdminUsers = async ({ page = 1, limit = 20, search, role, isActive, plan } = {}) => {
  const filter = {};
  if (role) filter.role = role;
  if (isActive === 'true') filter.isActive = true;
  if (isActive === 'false') filter.isActive = false;
  if (plan) filter.subscriptionPlan = plan;
  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: regex }, { email: regex }];
  }

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    User.find(filter)
      .select('name email role isActive subscriptionPlan createdAt updatedAt')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    users: docs.map(toSafeUser),
    pagination: toPagination(page, limit, total),
  };
};

export const getAdminUserDetail = async (userId) => {
  if (!mongoose.isValidObjectId(userId)) {
    throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
  }

  const user = await User.findById(userId)
    .select('name email role isActive subscriptionPlan createdAt updatedAt')
    .lean();

  if (!user) {
    throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
  }

  const [subscription, websiteCount, paymentCount] = await Promise.all([
    Subscription.findOne({ user: user._id })
      .select('plan status billingCycle startDate endDate auditsUsedThisMonth paymentProvider')
      .lean(),
    Website.countDocuments({ user: user._id }),
    Payment.countDocuments({ user: user._id }),
  ]);

  return {
    user: toSafeUser(user),
    subscription: subscription
      ? {
          id: subscription._id.toString(),
          plan: subscription.plan,
          status: subscription.status,
          billingCycle: subscription.billingCycle,
          startDate: subscription.startDate,
          endDate: subscription.endDate ?? null,
          auditsUsedThisMonth: subscription.auditsUsedThisMonth ?? 0,
          paymentProvider: subscription.paymentProvider ?? null,
        }
      : null,
    stats: {
      websiteCount,
      paymentCount,
    },
  };
};

export const updateAdminUserStatus = async (adminUserId, targetUserId, isActive) => {
  if (!mongoose.isValidObjectId(targetUserId)) {
    throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
  }

  if (String(adminUserId) === String(targetUserId) && isActive === false) {
    throw new ApiError(
      400,
      'Administrators cannot disable their own account',
      'CANNOT_DISABLE_SELF'
    );
  }

  const updated = await User.findByIdAndUpdate(
    targetUserId,
    { $set: { isActive } },
    { returnDocument: 'after', select: 'name email role isActive subscriptionPlan createdAt updatedAt' }
  ).lean();

  if (!updated) {
    throw new ApiError(404, 'User not found', 'USER_NOT_FOUND');
  }

  let revokedSessions = 0;
  if (isActive === false) {
    const revokeRes = await RefreshToken.updateMany(
      { user: updated._id, isRevoked: false },
      { $set: { isRevoked: true, revokedAt: new Date() } }
    );
    revokedSessions = revokeRes.modifiedCount;
  }

  return {
    user: toSafeUser(updated),
    revokedSessions,
  };
};

export const listAdminWebsites = async ({ page = 1, limit = 20, search, status, verificationStatus } = {}) => {
  const filter = {};
  if (status) filter.status = status;
  if (verificationStatus) filter.verificationStatus = verificationStatus;
  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: regex }, { url: regex }, { normalizedUrl: regex }];
  }

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    Website.find(filter)
      .populate('user', 'name email')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Website.countDocuments(filter),
  ]);

  return {
    websites: docs.map((doc) => ({
      id: doc._id.toString(),
      owner: toOwnerRef(doc.user),
      name: doc.name,
      url: doc.url,
      status: doc.status,
      verificationStatus: doc.verificationStatus,
      lastAuditAt: doc.lastAuditAt ?? null,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    })),
    pagination: toPagination(page, limit, total),
  };
};

export const listAdminSubscriptions = async ({ page = 1, limit = 20, plan, status, billingCycle } = {}) => {
  const filter = {};
  if (plan) filter.plan = plan;
  if (status) filter.status = status;
  if (billingCycle) filter.billingCycle = billingCycle;

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    Subscription.find(filter)
      .select('user plan status billingCycle startDate endDate auditsUsedThisMonth paymentProvider createdAt updatedAt')
      .populate('user', 'name email')
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Subscription.countDocuments(filter),
  ]);

  return {
    subscriptions: docs.map((doc) => ({
      id: doc._id.toString(),
      user: toOwnerRef(doc.user),
      plan: doc.plan,
      status: doc.status,
      billingCycle: doc.billingCycle,
      startDate: doc.startDate,
      endDate: doc.endDate ?? null,
      auditsUsedThisMonth: doc.auditsUsedThisMonth ?? 0,
      paymentProvider: doc.paymentProvider ?? null,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    })),
    pagination: toPagination(page, limit, total),
  };
};

export const listAdminPayments = async ({ page = 1, limit = 20, status, plan, billingCycle } = {}) => {
  const filter = {};
  if (status) filter.status = status;
  if (plan) filter.plan = plan;
  if (billingCycle) filter.billingCycle = billingCycle;

  const skip = (page - 1) * limit;
  const [docs, total] = await Promise.all([
    Payment.find(filter)
      .select('user plan billingCycle amount currency provider razorpayOrderId razorpayPaymentId status signatureVerified paidAt failureCode failureReason createdAt updatedAt')
      .populate('user', 'name email')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Payment.countDocuments(filter),
  ]);

  return {
    payments: docs.map((doc) => ({
      id: doc._id.toString(),
      user: toOwnerRef(doc.user),
      plan: doc.plan,
      billingCycle: doc.billingCycle,
      amount: doc.amount,
      currency: doc.currency,
      provider: doc.provider,
      orderId: doc.razorpayOrderId,
      paymentId: doc.razorpayPaymentId ?? null,
      status: doc.status,
      signatureVerified: Boolean(doc.signatureVerified),
      paidAt: doc.paidAt ?? null,
      failureCode: doc.failureCode ?? null,
      failureReason: doc.failureReason ?? null,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    })),
    pagination: toPagination(page, limit, total),
  };
};

export const getAdminCronStatus = async () => {
  const runtime = getCronStatus();
  const lockDocs = await JobLock.find({})
    .select('jobName lockedBy lockedAt lockUntil lastStartedAt lastCompletedAt lastStatus lastDurationMs lastResult lastError runCount updatedAt')
    .sort({ jobName: 1 })
    .lean();

  const locksByName = Object.fromEntries(lockDocs.map((doc) => [doc.jobName, doc]));
  const nowMs = Date.now();

  const jobs = runtime.jobs.map((job) => {
    const lock = locksByName[job.name] || null;
    const isLocked = Boolean(
      lock?.lockUntil && new Date(lock.lockUntil).getTime() > nowMs
    );

    return {
      name: job.name,
      schedule: job.schedule,
      leaseMs: job.leaseMs,
      isLocked,
      lockedBy: isLocked ? lock.lockedBy : null,
      lockUntil: isLocked ? lock.lockUntil : null,
      lastStartedAt: lock?.lastStartedAt ?? null,
      lastCompletedAt: lock?.lastCompletedAt ?? null,
      lastStatus: lock?.lastStatus ?? 'idle',
      lastDurationMs: lock?.lastDurationMs ?? null,
      lastResult: lock?.lastResult ?? null,
      lastError: lock?.lastError ?? null,
      runCount: lock?.runCount ?? 0,
    };
  });

  // Include any ad-hoc lock records not listed in CRON_JOB_DEFINITIONS.
  for (const doc of lockDocs) {
    if (!jobs.some((j) => j.name === doc.jobName)) {
      const isLocked = Boolean(doc.lockUntil && new Date(doc.lockUntil).getTime() > nowMs);
      jobs.push({
        name: doc.jobName,
        schedule: null,
        leaseMs: null,
        isLocked,
        lockedBy: isLocked ? doc.lockedBy : null,
        lockUntil: isLocked ? doc.lockUntil : null,
        lastStartedAt: doc.lastStartedAt ?? null,
        lastCompletedAt: doc.lastCompletedAt ?? null,
        lastStatus: doc.lastStatus ?? 'idle',
        lastDurationMs: doc.lastDurationMs ?? null,
        lastResult: doc.lastResult ?? null,
        lastError: doc.lastError ?? null,
        runCount: doc.runCount ?? 0,
      });
    }
  }

  return {
    enabled: runtime.enabled,
    started: runtime.started,
    timezone: runtime.timezone,
    inFlightCount: runtime.inFlightCount,
    jobs,
  };
};
