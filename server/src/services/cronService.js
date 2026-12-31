import crypto from 'node:crypto';
import os from 'node:os';
import cron from 'node-cron';
import JobLock from '../models/JobLock.js';
import { env } from '../config/env.js';
import { recordAuditLog } from './auditLogService.js';
import { CRON_JOB_DEFINITIONS } from './cronJobs.js';

const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const MAX_SHUTDOWN_WAIT_MS = 8_000;
const INSTANCE_ID = `${os.hostname()}:${process.pid}`;

let isStarted = false;
let scheduledTasks = [];
const inFlightRuns = new Set();

export const isCronJobsEnabled = () => {
  const runtimeEnv = process.env.NODE_ENV || env.nodeEnv;
  if (runtimeEnv === 'test') {
    return false;
  }
  return env.enableCronJobs;
};

const ensureJobLockDocument = async (jobName) => {
  try {
    await JobLock.updateOne(
      { jobName },
      {
        $setOnInsert: {
          jobName,
          lockToken: null,
          lockedBy: null,
          lockedAt: null,
          lockUntil: null,
          lastStatus: 'idle',
          runCount: 0,
        },
      },
      { upsert: true }
    );
  } catch (error) {
    // Another instance inserted the lock document concurrently.
    if (error?.code !== 11000) {
      throw error;
    }
  }
};

// Atomically acquires a short-lived MongoDB lease lock for a job.
// Works on standalone MongoDB and multi-instance Render deployments.
export const acquireJobLock = async (
  jobName,
  { leaseMs = DEFAULT_LEASE_MS, now = new Date(), instanceId = INSTANCE_ID } = {}
) => {
  await ensureJobLockDocument(jobName);

  const lockToken = crypto.randomUUID();
  const lockUntil = new Date(now.getTime() + leaseMs);

  const acquired = await JobLock.findOneAndUpdate(
    {
      jobName,
      $or: [
        { lockUntil: null },
        { lockUntil: { $exists: false } },
        { lockUntil: { $lte: now } },
      ],
    },
    {
      $set: {
        lockToken,
        lockedBy: instanceId,
        lockedAt: now,
        lockUntil,
        lastStartedAt: now,
        lastStatus: 'running',
      },
    },
    { returnDocument: 'before' }
  ).lean();

  if (!acquired) {
    return null;
  }

  const recoveredStaleLock = Boolean(
    acquired.lockToken &&
      acquired.lockUntil &&
      new Date(acquired.lockUntil).getTime() <= now.getTime()
  );

  return { token: lockToken, lockUntil, recoveredStaleLock };
};

// Releases the lock only if the caller still owns lockToken (prevents clobbering a newer holder).
export const releaseJobLock = async (
  jobName,
  lockToken,
  { status = 'success', durationMs = 0, result = null, errorMessage = null, now = new Date() } = {}
) => {
  try {
    const updated = await JobLock.updateOne(
      { jobName, lockToken },
      {
        $set: {
          lockToken: null,
          lockedBy: null,
          lockedAt: null,
          lockUntil: null,
          lastCompletedAt: now,
          lastStatus: status,
          lastDurationMs: Math.max(0, Math.round(durationMs)),
          lastResult: result,
          lastError: errorMessage ? String(errorMessage).slice(0, 500) : null,
        },
        $inc: { runCount: 1 },
      }
    );

    return updated.modifiedCount === 1;
  } catch (error) {
    if (env.nodeEnv !== 'test') {
      console.error(`[cron] Failed to release lock for ${jobName}: ${error.message}`);
    }
    return false;
  }
};

// Executes a single job safely under a distributed MongoDB lease lock with audit logging.
export const runJobWithLock = async (
  jobName,
  handler,
  { leaseMs = DEFAULT_LEASE_MS, now = new Date(), instanceId = INSTANCE_ID } = {}
) => {
  const startMs = Date.now();
  let lock;

  try {
    lock = await acquireJobLock(jobName, { leaseMs, now, instanceId });
  } catch (error) {
    if (env.nodeEnv !== 'test') {
      console.error(`[cron] Failed to acquire lock for ${jobName}: ${error.message}`);
    }
    await recordAuditLog({
      actor: null,
      actorRole: 'system',
      action: `cron.${jobName}`,
      resourceType: 'system',
      resourceId: jobName,
      status: 'failure',
      metadata: { stage: 'acquire_lock', error: error.message },
    });
    return { status: 'error', error: error.message };
  }

  if (!lock) {
    if (env.nodeEnv !== 'test') {
      console.info(`[cron] Skipped ${jobName}: already locked by another execution`);
    }
    return { status: 'skipped', reason: 'locked' };
  }

  const execution = (async () => {
    try {
      const result = await handler({ now, jobName });
      const durationMs = Date.now() - startMs;

      await releaseJobLock(jobName, lock.token, {
        status: 'success',
        durationMs,
        result,
        now: new Date(),
      });

      await recordAuditLog({
        actor: null,
        actorRole: 'system',
        action: `cron.${jobName}`,
        resourceType: 'system',
        resourceId: jobName,
        status: 'success',
        metadata: {
          durationMs,
          recoveredStaleLock: lock.recoveredStaleLock,
          ...(result && typeof result === 'object' ? result : {}),
        },
      });

      if (env.nodeEnv !== 'test') {
        console.info(
          `[cron] Completed ${jobName} in ${durationMs}ms` +
            (lock.recoveredStaleLock ? ' (recovered stale lock)' : '')
        );
      }

      return {
        status: 'success',
        durationMs,
        recoveredStaleLock: lock.recoveredStaleLock,
        result,
      };
    } catch (error) {
      const durationMs = Date.now() - startMs;
      const errorMessage = error?.message || 'Unknown cron job error';

      await releaseJobLock(jobName, lock.token, {
        status: 'failure',
        durationMs,
        errorMessage,
        now: new Date(),
      });

      await recordAuditLog({
        actor: null,
        actorRole: 'system',
        action: `cron.${jobName}`,
        resourceType: 'system',
        resourceId: jobName,
        status: 'failure',
        metadata: {
          durationMs,
          recoveredStaleLock: lock.recoveredStaleLock,
          error: errorMessage,
        },
      });

      if (env.nodeEnv !== 'test') {
        console.error(`[cron] Failed ${jobName} after ${durationMs}ms: ${errorMessage}`);
      }

      return {
        status: 'failure',
        durationMs,
        recoveredStaleLock: lock.recoveredStaleLock,
        error: errorMessage,
      };
    }
  })();

  inFlightRuns.add(execution);
  try {
    return await execution;
  } finally {
    inFlightRuns.delete(execution);
  }
};

export const startCronJobs = ({
  enabled = isCronJobsEnabled(),
  definitions = CRON_JOB_DEFINITIONS,
  timezone = env.cronTimezone || 'UTC',
} = {}) => {
  if (!enabled || (process.env.NODE_ENV || env.nodeEnv) === 'test') {
    if ((process.env.NODE_ENV || env.nodeEnv) !== 'test') {
      console.info('[cron] Background jobs disabled (set ENABLE_CRON_JOBS=true to enable).');
    }
    return { started: false, reason: 'disabled', jobs: [] };
  }

  if (isStarted) {
    return {
      started: true,
      alreadyRunning: true,
      jobs: definitions.map((job) => job.name),
    };
  }

  scheduledTasks = definitions.map((job) =>
    cron.schedule(
      job.schedule,
      () => {
        runJobWithLock(job.name, job.handler, { leaseMs: job.leaseMs }).catch(() => {
          // Errors are already logged and audited inside runJobWithLock.
        });
      },
      {
        name: job.name,
        timezone,
        noOverlap: true,
        unref: true,
      }
    )
  );

  isStarted = true;
  console.info(
    `[cron] Started ${scheduledTasks.length} scheduled job(s) in ${timezone}: ` +
      definitions.map((job) => `${job.name} (${job.schedule})`).join(', ')
  );

  return {
    started: true,
    alreadyRunning: false,
    timezone,
    jobs: definitions.map((job) => ({ name: job.name, schedule: job.schedule })),
  };
};

export const stopCronJobs = async ({ timeoutMs = MAX_SHUTDOWN_WAIT_MS } = {}) => {
  const tasks = scheduledTasks;
  scheduledTasks = [];
  isStarted = false;

  for (const task of tasks) {
    try {
      await task.stop();
      if (typeof task.destroy === 'function') {
        await task.destroy();
      }
    } catch {
      // Continue stopping remaining tasks during shutdown.
    }
  }

  if (inFlightRuns.size > 0) {
    let timer;
    try {
      await Promise.race([
        Promise.allSettled([...inFlightRuns]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
};

export const getCronStatus = () => ({
  enabled: isCronJobsEnabled(),
  started: isStarted,
  timezone: env.cronTimezone || 'UTC',
  inFlightCount: inFlightRuns.size,
  jobs: CRON_JOB_DEFINITIONS.map((job) => ({
    name: job.name,
    schedule: job.schedule,
    leaseMs: job.leaseMs,
  })),
});
