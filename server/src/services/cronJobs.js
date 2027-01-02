import Subscription from '../models/Subscription.js';
import User from '../models/User.js';
import Website from '../models/Website.js';
import AuditRun from '../models/AuditRun.js';
import JobLock from '../models/JobLock.js';
import { SCHEDULE_MINUTES } from '../config/plans.js';
import { recordAuditLog } from './auditLogService.js';
import { enqueueAuditRun, executeAuditRun } from './auditService.js';

const MAX_INDIVIDUAL_SUB_AUDIT_LOGS = 50;
const MAX_DUE_SITES_PER_TICK = 25;
const MAX_RUNS_PROCESSED_PER_TICK = 10;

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

const STALE_RUNNING_AUDIT_MS = 10 * 60_000;

// Recovers AuditRun records left in 'running' if the server restarted mid-crawl.
export const recoverStaleAuditRuns = async ({
  now = new Date(),
  staleAfterMs = STALE_RUNNING_AUDIT_MS,
} = {}) => {
  const cutoff = new Date(now.getTime() - staleAfterMs);
  const staleRuns = await AuditRun.find({
    status: 'running',
    startedAt: { $ne: null, $lte: cutoff },
  })
    .select('_id attempt maxAttempts')
    .lean();

  let requeuedCount = 0;
  let failedCount = 0;

  for (const run of staleRuns) {
    if ((run.attempt || 0) < (run.maxAttempts || 3)) {
      await AuditRun.updateOne(
        { _id: run._id, status: 'running' },
        {
          $set: {
            status: 'queued',
            nextRetryAt: now,
            errorReason: 'Recovered after previous audit execution was interrupted',
          },
        }
      );
      requeuedCount += 1;
    } else {
      await AuditRun.updateOne(
        { _id: run._id, status: 'running' },
        {
          $set: {
            status: 'failed',
            nextRetryAt: null,
            errorReason: 'Audit execution timed out after server interruption',
            completedAt: now,
          },
        }
      );
      failedCount += 1;
    }
  }

  return { recoveredCount: staleRuns.length, requeuedCount, failedCount };
};

// Finds due active websites, enqueues idempotent AuditRun records with plan priority,
// advances nextAuditAt, and processes queued/retry-due runs (Business priority first).
export const dispatchScheduledAuditsJob = async ({
  now = new Date(),
  executeOptions = {},
} = {}) => {
  const staleRecovery = await recoverStaleAuditRuns({ now });

  const dueWebsites = await Website.find({
    status: 'active',
    isPausedByPlan: { $ne: true },
    nextAuditAt: { $ne: null, $lte: now },
  })
    .sort({ nextAuditAt: 1, _id: 1 })
    .limit(MAX_DUE_SITES_PER_TICK)
    .lean();

  let enqueuedCount = 0;
  for (const site of dueWebsites) {
    const { created } = await enqueueAuditRun(site.user, site, {
      trigger: 'scheduled',
      now,
    });
    if (created) enqueuedCount += 1;

    const intervalMinutes = SCHEDULE_MINUTES[site.schedule] || 1440;
    await Website.updateOne(
      { _id: site._id },
      { $set: { nextAuditAt: new Date(now.getTime() + intervalMinutes * 60_000) } }
    );
  }

  const queuedRuns = await AuditRun.find({
    status: 'queued',
    $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
  })
    .sort({ priority: -1, createdAt: 1 })
    .limit(MAX_RUNS_PROCESSED_PER_TICK)
    .select('_id')
    .lean();

  let completedCount = 0;
  let failedCount = 0;
  let retryingCount = 0;

  for (const item of queuedRuns) {
    const outcome = await executeAuditRun(item._id, { now, ...executeOptions });
    if (outcome.status === 'completed') completedCount += 1;
    else if (outcome.status === 'retrying') retryingCount += 1;
    else if (outcome.status === 'failed') failedCount += 1;
  }

  return {
    dueWebsitesFound: dueWebsites.length,
    enqueuedCount,
    processedCount: queuedRuns.length,
    completedCount,
    retryingCount,
    failedCount,
    recoveredStaleRuns: staleRecovery.recoveredCount,
  };
};

export const CRON_JOB_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: 'dispatch_scheduled_audits',
    schedule: '* * * * *', // Every minute (UTC)
    leaseMs: 4 * 60 * 1000,
    handler: dispatchScheduledAuditsJob,
  }),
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
