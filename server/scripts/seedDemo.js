/**
 * Non-sensitive local/reviewer seed script for FlowPilot.
 *
 * Usage (from server/):
 *   npm run seed
 *
 * Optional env overrides:
 *   SEED_DEMO_EMAIL, SEED_DEMO_PASSWORD, SEED_DEMO_PLAN (default: pro)
 *   SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD (admin is created ONLY if password is supplied)
 *
 * Refuses to run when NODE_ENV=production unless ALLOW_PROD_SEED=true.
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import User from '../src/models/User.js';
import Subscription from '../src/models/Subscription.js';
import Website from '../src/models/Website.js';
import AuditRun from '../src/models/AuditRun.js';
import { connectDB } from '../src/config/db.js';
import { getPlanConfig, isValidPlanId } from '../src/config/plans.js';

dotenv.config({ quiet: true });

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PROD_SEED !== 'true') {
  console.error('Refusing to seed in production without ALLOW_PROD_SEED=true.');
  process.exit(1);
}

const DEMO_EMAIL = (process.env.SEED_DEMO_EMAIL || 'reviewer@flowpilot.test').trim().toLowerCase();
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'FlowPilot!2027';
const DEMO_PLAN = isValidPlanId(process.env.SEED_DEMO_PLAN) ? process.env.SEED_DEMO_PLAN : 'pro';

const ADMIN_EMAIL = (process.env.SEED_ADMIN_EMAIL || 'admin@flowpilot.test').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD?.trim() || '';

const getUtcMonthStart = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));

const upsertUser = async ({ name, email, password, role, plan }) => {
  let user = await User.findOne({ email }).select('+password');
  if (!user) {
    user = await User.create({
      name,
      email,
      password,
      role,
      isActive: true,
      subscriptionPlan: plan,
    });
    console.log(`Created ${role} user: ${email}`);
  } else {
    console.log(`Existing ${role} user kept: ${email}`);
  }

  const now = new Date();
  const endDate =
    plan === 'free' ? null : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await Subscription.findOneAndUpdate(
    { user: user._id },
    {
      $setOnInsert: {
        user: user._id,
        plan,
        status: 'active',
        startDate: now,
        endDate,
        billingCycle: 'monthly',
        paymentProvider: plan === 'free' ? null : 'seed',
        paymentReference: plan === 'free' ? null : `seed_${role}`,
        auditsUsedThisMonth: 1,
        usagePeriodStart: getUtcMonthStart(now),
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return user;
};

const run = async () => {
  await connectDB();

  const demoUser = await upsertUser({
    name: 'FlowPilot Reviewer',
    email: DEMO_EMAIL,
    password: DEMO_PASSWORD,
    role: 'user',
    plan: DEMO_PLAN,
  });

  const planConfig = getPlanConfig(DEMO_PLAN);
  const sampleUrl = 'https://example.com';

  let site = await Website.findOne({ user: demoUser._id, normalizedUrl: sampleUrl });
  if (!site) {
    site = await Website.create({
      user: demoUser._id,
      name: 'Example Demo Site',
      url: sampleUrl,
      normalizedUrl: sampleUrl,
      status: 'active',
      schedule: planConfig.shortestScheduleMinutes <= 60 ? 'hourly' : 'daily',
      verificationStatus: 'verified',
      nextAuditAt: new Date(Date.now() + 60 * 60 * 1000),
      lastAuditAt: new Date(),
      latestScore: 84,
      isPausedByPlan: false,
    });
    console.log(`Created sample website: ${sampleUrl}`);
  }

  const seedRunKey = `seed:${site._id}:initial`;
  let auditRun = await AuditRun.findOne({ idempotencyKey: seedRunKey });
  if (!auditRun) {
    auditRun = await AuditRun.create({
      website: site._id,
      user: demoUser._id,
      status: 'completed',
      trigger: 'manual',
      priority: planConfig.queuePriority,
      idempotencyKey: seedRunKey,
      attempt: 1,
      maxAttempts: 3,
      durationMs: 420,
      pagesScanned: 1,
      overallScore: 84,
      categoryScores: {
        seo: 80,
        performance: 92,
        security: 85,
        accessibility: 85,
        content: 75,
      },
      issues: [
        {
          category: 'seo',
          severity: 'warning',
          code: 'MISSING_META_DESCRIPTION',
          message: 'Homepage is missing a meta description.',
          recommendation: 'Add a clear <meta name="description"> between 70 and 160 characters.',
        },
      ],
      checks: {
        isHttps: true,
        statusCode: 200,
        responseTimeMs: 180,
        pageSizeBytes: 1256,
        title: 'Example Domain',
        titleLength: 14,
        metaDescription: null,
        metaDescriptionLength: 0,
        h1Count: 1,
        totalImages: 0,
        imagesMissingAlt: 0,
        internalLinksCount: 1,
        robotsTxt: { found: false },
        sitemapXml: { found: false, urlCount: 0 },
        structuredData: { found: false, types: [] },
        pageSpeed: { available: false, skippedReason: 'PAGESPEED_API_KEY not configured' },
        pages: [{ url: sampleUrl, statusCode: 200, responseTimeMs: 180, pageSizeBytes: 1256 }],
      },
      aiStatus: planConfig.aiSuggestions ? 'completed' : 'skipped_plan',
      aiSuggestions: planConfig.aiSuggestions
        ? {
            summary: 'Seeded sample audit report. Click Run audit on a live site for fresh results.',
            suggestions: [
              {
                category: 'seo',
                priority: 'high',
                basis: 'verified_metadata',
                title: 'Add a descriptive meta description',
                recommendation: 'Include a 70–160 character summary to improve search snippets.',
              },
            ],
          }
        : null,
      startedAt: new Date(),
      completedAt: new Date(),
    });
    await Website.updateOne({ _id: site._id }, { $set: { latestAuditRunId: auditRun._id } });
    console.log('Created sample completed AuditRun.');
  }

  if (ADMIN_PASSWORD) {
    await upsertUser({
      name: 'FlowPilot Admin',
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      role: 'admin',
      plan: 'business',
    });
  } else {
    console.log('Skipped admin user seed (set SEED_ADMIN_PASSWORD to create one).');
  }

  console.log('\nSeed complete.');
  console.log(`Demo account: ${DEMO_EMAIL} (plan: ${DEMO_PLAN})`);
  await mongoose.connection.close();
};

run().catch(async (error) => {
  console.error('Seed failed:', error.message);
  await mongoose.connection.close().catch(() => {});
  process.exit(1);
});
