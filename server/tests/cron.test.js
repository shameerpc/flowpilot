import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import cron from 'node-cron';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.ENABLE_CRON_JOBS = 'true'; // Must remain disabled because NODE_ENV === 'test'
process.env.PORT = '5000';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/flowpilot-test-placeholder';
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-0123456789abcdef0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'test-only-refresh-secret-fedcba9876543210fedcba9876543210';
process.env.ACCESS_TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
process.env.CLIENT_URL = 'http://localhost:5173';

const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { default: User } = await import('../src/models/User.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { default: JobLock } = await import('../src/models/JobLock.js');
const {
  isCronJobsEnabled,
  acquireJobLock,
  releaseJobLock,
  runJobWithLock,
  startCronJobs,
  stopCronJobs,
  getCronStatus,
} = await import('../src/services/cronService.js');
const {
  CRON_JOB_DEFINITIONS,
  expireDueSubscriptionsJob,
  cleanupExpiredPasswordResetTokensJob,
  cleanupStaleJobLocksJob,
} = await import('../src/services/cronJobs.js');

let mongoServer;

const createUser = async (overrides = {}) =>
  User.create({
    name: 'Cron Tester',
    email: `cron_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
    ...overrides,
  });

describe('Background cron jobs and distributed lease locking', { concurrency: false }, () => {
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
      AuditLog.syncIndexes(),
      JobLock.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await stopCronJobs();
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      AuditLog.deleteMany({}),
      JobLock.deleteMany({}),
    ]);
  });

  after(async () => {
    await stopCronJobs();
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

  it('Validates all cron expressions and keeps cron disabled in test mode', () => {
    assert.equal(env.enableCronJobs, false);
    assert.equal(isCronJobsEnabled(), false);

    const status = getCronStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.started, false);
    assert.equal(status.timezone, 'UTC');

    for (const def of CRON_JOB_DEFINITIONS) {
      assert.equal(cron.validate(def.schedule), true, `Invalid cron expression for ${def.name}`);
      assert.ok(def.leaseMs >= 60_000);
    }

    const startResult = startCronJobs();
    assert.equal(startResult.started, false);
    assert.equal(startResult.reason, 'disabled');
    assert.equal(getCronStatus().started, false);
  });

  it('Prevents duplicate and overlapping execution across concurrent callers', async () => {
    let executions = 0;

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        runJobWithLock(
          'concurrent_demo_job',
          async () => {
            executions += 1;
            await new Promise((resolve) => setTimeout(resolve, 60));
            return { ok: true };
          },
          { leaseMs: 30_000, instanceId: `instance-${i}` }
        )
      )
    );

    const successes = results.filter((r) => r.status === 'success');
    const skipped = results.filter((r) => r.status === 'skipped');

    assert.equal(executions, 1);
    assert.equal(successes.length, 1);
    assert.equal(skipped.length, 9);

    const lockDoc = await JobLock.findOne({ jobName: 'concurrent_demo_job' }).lean();
    assert.equal(lockDoc.lockToken, null);
    assert.equal(lockDoc.lockUntil, null);
    assert.equal(lockDoc.lastStatus, 'success');
    assert.equal(lockDoc.runCount, 1);

    const auditLogs = await AuditLog.find({ action: 'cron.concurrent_demo_job' }).lean();
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].status, 'success');
    assert.equal(auditLogs[0].actorRole, 'system');
  });

  it('Expires only due active subscriptions idempotently and syncs User.subscriptionPlan', async () => {
    const now = new Date('2026-12-31T12:00:00.000Z');
    const past = new Date('2026-12-30T12:00:00.000Z');
    const future = new Date('2027-01-31T12:00:00.000Z');

    const dueUser = await createUser({ subscriptionPlan: 'pro' });
    const futureUser = await createUser({ subscriptionPlan: 'business' });
    const freeUser = await createUser({ subscriptionPlan: 'free' });
    const cancelledUser = await createUser({ subscriptionPlan: 'pro' });

    await Subscription.create([
      {
        user: dueUser._id,
        plan: 'pro',
        status: 'active',
        startDate: past,
        endDate: past,
        billingCycle: 'monthly',
      },
      {
        user: futureUser._id,
        plan: 'business',
        status: 'active',
        startDate: now,
        endDate: future,
        billingCycle: 'monthly',
      },
      {
        user: freeUser._id,
        plan: 'free',
        status: 'active',
        startDate: past,
        endDate: null,
        billingCycle: 'monthly',
      },
      {
        user: cancelledUser._id,
        plan: 'pro',
        status: 'cancelled',
        startDate: past,
        endDate: past,
        billingCycle: 'monthly',
      },
    ]);

    const firstRun = await runJobWithLock(
      'expire_subscriptions',
      expireDueSubscriptionsJob,
      { now }
    );
    assert.equal(firstRun.status, 'success');
    assert.equal(firstRun.result.expiredCount, 1);
    assert.equal(firstRun.result.usersSynced, 1);

    const dueSub = await Subscription.findOne({ user: dueUser._id }).lean();
    const futureSub = await Subscription.findOne({ user: futureUser._id }).lean();
    const freeSub = await Subscription.findOne({ user: freeUser._id }).lean();
    const cancelledSub = await Subscription.findOne({ user: cancelledUser._id }).lean();

    assert.equal(dueSub.status, 'expired');
    assert.equal(futureSub.status, 'active');
    assert.equal(freeSub.status, 'active');
    assert.equal(cancelledSub.status, 'cancelled');

    const refreshedDueUser = await User.findById(dueUser._id).lean();
    const refreshedFutureUser = await User.findById(futureUser._id).lean();
    assert.equal(refreshedDueUser.subscriptionPlan, 'free');
    assert.equal(refreshedFutureUser.subscriptionPlan, 'business');

    const subAudit = await AuditLog.findOne({
      actor: dueUser._id,
      action: 'subscription.expired',
    }).lean();
    assert.ok(subAudit);

    // Second run is strictly idempotent.
    const secondRun = await runJobWithLock(
      'expire_subscriptions',
      expireDueSubscriptionsJob,
      { now }
    );
    assert.equal(secondRun.status, 'success');
    assert.equal(secondRun.result.expiredCount, 0);
    assert.equal(secondRun.result.usersSynced, 0);
  });

  it('Cleans up expired and orphaned password reset tokens while preserving active ones', async () => {
    const now = new Date('2026-12-31T12:00:00.000Z');
    const expiredAt = new Date('2026-12-31T11:45:00.000Z');
    const validUntil = new Date('2026-12-31T12:15:00.000Z');

    const expiredUser = await createUser({
      passwordResetTokenHash: 'a'.repeat(64),
      passwordResetExpiresAt: expiredAt,
    });
    const orphanUser = await createUser({
      passwordResetTokenHash: 'b'.repeat(64),
      passwordResetExpiresAt: null,
    });
    const activeUser = await createUser({
      passwordResetTokenHash: 'c'.repeat(64),
      passwordResetExpiresAt: validUntil,
    });

    const firstRun = await runJobWithLock(
      'cleanup_expired_password_reset_tokens',
      cleanupExpiredPasswordResetTokensJob,
      { now }
    );
    assert.equal(firstRun.status, 'success');
    assert.equal(firstRun.result.cleanedCount, 2);

    const checkExpired = await User.findById(expiredUser._id)
      .select('+passwordResetTokenHash +passwordResetExpiresAt')
      .lean();
    const checkOrphan = await User.findById(orphanUser._id)
      .select('+passwordResetTokenHash +passwordResetExpiresAt')
      .lean();
    const checkActive = await User.findById(activeUser._id)
      .select('+passwordResetTokenHash +passwordResetExpiresAt')
      .lean();

    assert.equal(checkExpired.passwordResetTokenHash, null);
    assert.equal(checkExpired.passwordResetExpiresAt, null);
    assert.equal(checkOrphan.passwordResetTokenHash, null);
    assert.equal(checkActive.passwordResetTokenHash, 'c'.repeat(64));

    // Idempotent second run.
    const secondRun = await runJobWithLock(
      'cleanup_expired_password_reset_tokens',
      cleanupExpiredPasswordResetTokensJob,
      { now }
    );
    assert.equal(secondRun.result.cleanedCount, 0);
  });

  it('Recovers expired stale job locks and prevents stale owners from clobbering active holders', async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 300_000);

    await JobLock.create([
      {
        jobName: 'crashed_job',
        lockToken: 'stale-token-1',
        lockedBy: 'dead-instance:123',
        lockedAt: past,
        lockUntil: past,
        lastStatus: 'running',
      },
      {
        jobName: 'healthy_active_job',
        lockToken: 'active-token-2',
        lockedBy: 'live-instance:456',
        lockedAt: new Date(),
        lockUntil: future,
        lastStatus: 'running',
      },
    ]);

    // Stale token cannot release active lock.
    const wrongRelease = await releaseJobLock('healthy_active_job', 'wrong-token', {
      status: 'success',
    });
    assert.equal(wrongRelease, false);

    // cleanupStaleJobLocksJob clears crashed_job but preserves healthy_active_job.
    const cleanupRes = await runJobWithLock(
      'cleanup_stale_job_locks',
      cleanupStaleJobLocksJob
    );
    assert.equal(cleanupRes.status, 'success');
    assert.equal(cleanupRes.result.recoveredCount, 1);
    assert.deepEqual(cleanupRes.result.recoveredJobs, ['crashed_job']);

    const crashedAfter = await JobLock.findOne({ jobName: 'crashed_job' }).lean();
    const healthyAfter = await JobLock.findOne({ jobName: 'healthy_active_job' }).lean();
    assert.equal(crashedAfter.lockToken, null);
    assert.equal(crashedAfter.lastStatus, 'failure');
    assert.equal(healthyAfter.lockToken, 'active-token-2');
    assert.equal(healthyAfter.lastStatus, 'running');

    // acquireJobLock can also directly take over an expired lease.
    await JobLock.updateOne(
      { jobName: 'takeover_job' },
      {
        $set: {
          jobName: 'takeover_job',
          lockToken: 'old-dead-token',
          lockUntil: past,
          lastStatus: 'running',
        },
      },
      { upsert: true }
    );

    const newLock = await acquireJobLock('takeover_job', { leaseMs: 60_000 });
    assert.ok(newLock);
    assert.equal(newLock.recoveredStaleLock, true);

    const releasedOld = await releaseJobLock('takeover_job', 'old-dead-token', {
      status: 'failure',
    });
    assert.equal(releasedOld, false);

    const releasedNew = await releaseJobLock('takeover_job', newLock.token, {
      status: 'success',
    });
    assert.equal(releasedNew, true);
  });

  it('Handles job failures gracefully, releases the lock, writes failure audit log, and allows recovery', async () => {
    const failedRun = await runJobWithLock('failing_job', async () => {
      throw new Error('Simulated transient DB error');
    });

    assert.equal(failedRun.status, 'failure');
    assert.equal(failedRun.error, 'Simulated transient DB error');

    const lockDoc = await JobLock.findOne({ jobName: 'failing_job' }).lean();
    assert.equal(lockDoc.lockToken, null);
    assert.equal(lockDoc.lockUntil, null);
    assert.equal(lockDoc.lastStatus, 'failure');
    assert.equal(lockDoc.lastError, 'Simulated transient DB error');
    assert.equal(lockDoc.runCount, 1);

    const failLog = await AuditLog.findOne({
      action: 'cron.failing_job',
      status: 'failure',
    }).lean();
    assert.ok(failLog);
    assert.equal(failLog.metadata.error, 'Simulated transient DB error');

    // Next execution acquires lock cleanly and succeeds.
    const retryRun = await runJobWithLock('failing_job', async () => ({ recovered: true }));
    assert.equal(retryRun.status, 'success');

    const recoveredLock = await JobLock.findOne({ jobName: 'failing_job' }).lean();
    assert.equal(recoveredLock.lastStatus, 'success');
    assert.equal(recoveredLock.lastError, null);
    assert.equal(recoveredLock.runCount, 2);
  });
});
