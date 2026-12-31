import Subscription from '../models/Subscription.js';
import User from '../models/User.js';
import JobLock from '../models/JobLock.js';
import { recordAuditLog } from './auditLogService.js';

const MAX_INDIVIDUAL_SUB_AUDIT_LOGS = 50;

// Idempotently expires active subscriptions past endDate and syncs User.subscriptionPlan mirror.
export const expireDueSubscriptionsJob = async ({ now = new Date() } = {}) => {
  const dueSubs = await Subscription.find({
    status: 'active',
    endDate: { $ne: null, $lte: now },
  })
    .select('_id user plan endDate')
    .lean();

  if (dueSubs.length === 0) {
    return { expiredCount: 0, usersSynced: 0 };
  }

  const subIds = dueSubs.map((s) => s._id);
  const updateResult = await Subscription.updateMany(
    { _id: { $in: subIds }, status: 'active', endDate: { $ne: null, $lte: now } },
    { $set: { status: 'expired' } }
  );

  const userIds = dueSubs.map((s) => s.user);
  const syncResult = await User.updateMany(
    { _id: { $in: userIds }, subscriptionPlan: { $ne: 'free' } },
    { $set: { subscriptionPlan: 'free' } }
  );

  // Record per-user expiry audit events for normal batch sizes without flooding logs.
  if (dueSubs.length <= MAX_INDIVIDUAL_SUB_AUDIT_LOGS && updateResult.modifiedCount > 0) {
    await Promise.all(
      dueSubs.map((sub) =>
        recordAuditLog({
          actor: sub.user,
          actorRole: 'system',
          action: 'subscription.expired',
          resourceType: 'subscription',
          resourceId: sub._id.toString(),
          metadata: {
            previousPlan: sub.plan,
            endDate: sub.endDate,
            source: 'cron',
          },
        })
      )
    );
  }

  return {
    expiredCount: updateResult.modifiedCount,
    usersSynced: syncResult.modifiedCount,
  };
};

// Idempotently clears expired or orphaned password-reset token hashes from User documents.
export const cleanupExpiredPasswordResetTokensJob = async ({ now = new Date() } = {}) => {
  const result = await User.updateMany(
    {
      $or: [
        { passwordResetExpiresAt: { $ne: null, $lte: now } },
        {
          passwordResetTokenHash: { $ne: null },
          passwordResetExpiresAt: null,
        },
      ],
    },
    {
      $set: {
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      },
    }
  );

  return { cleanedCount: result.modifiedCount };
};

// Recovers orphaned JobLock leases whose lockUntil passed (e.g., process crash/restart mid-job).
export const cleanupStaleJobLocksJob = async ({
  now = new Date(),
  excludeJobName = 'cleanup_stale_job_locks',
} = {}) => {
  const filter = {
    jobName: { $ne: excludeJobName },
    lockToken: { $ne: null },
    lockUntil: { $ne: null, $lte: now },
  };

  const staleLocks = await JobLock.find(filter).select('_id jobName').lean();
  if (staleLocks.length === 0) {
    return { recoveredCount: 0, recoveredJobs: [] };
  }

  const updateResult = await JobLock.updateMany(
    { _id: { $in: staleLocks.map((doc) => doc._id) }, lockUntil: { $ne: null, $lte: now } },
    {
      $set: {
        lockToken: null,
        lockedBy: null,
        lockedAt: null,
        lockUntil: null,
        lastStatus: 'failure',
        lastError: 'Lock expired before job completed (recovered)',
        lastCompletedAt: now,
      },
    }
  );

  return {
    recoveredCount: updateResult.modifiedCount,
    recoveredJobs: staleLocks.map((doc) => doc.jobName),
  };
};

export const CRON_JOB_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'expire_subscriptions',
    schedule: '*/15 * * * *', // Every 15 minutes (UTC)
    leaseMs: 5 * 60 * 1000,
    handler: expireDueSubscriptionsJob,
  }),
  Object.freeze({
    name: 'cleanup_expired_password_reset_tokens',
    schedule: '0 * * * *', // Every hour at :00 (UTC)
    leaseMs: 5 * 60 * 1000,
    handler: cleanupExpiredPasswordResetTokensJob,
  }),
  Object.freeze({
    name: 'cleanup_stale_job_locks',
    schedule: '*/10 * * * *', // Every 10 minutes (UTC)
    leaseMs: 2 * 60 * 1000,
    handler: cleanupStaleJobLocksJob,
  }),
]);
