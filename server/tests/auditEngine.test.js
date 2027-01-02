import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/flowpilot-test-placeholder';
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-0123456789abcdef0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'test-only-refresh-secret-fedcba9876543210fedcba9876543210';
process.env.ACCESS_TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
process.env.CLIENT_URL = 'http://localhost:5173';
process.env.RAZORPAY_KEY_ID = 'rzp_test_auditkey';
process.env.RAZORPAY_KEY_SECRET = 'test_audit_razorpay_secret_123456';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test_audit_webhook_secret_123456';

const { default: app } = await import('../src/app.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { default: User } = await import('../src/models/User.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: Website } = await import('../src/models/Website.js');
const { default: AuditRun } = await import('../src/models/AuditRun.js');
const { default: WebhookEvent } = await import('../src/models/WebhookEvent.js');
const { default: AuditLog } = await import('../src/models/AuditLog.js');
const { checkUrlReachability } = await import('../src/utils/urlSafety.js');
const { createWebsiteForUser } = await import('../src/services/websiteService.js');
const { upgradeSubscriptionPlan } = await import('../src/services/subscriptionService.js');
const { computeWebhookSignature, processRazorpayWebhook } = await import('../src/services/paymentService.js');
const {
  parseRobotsTxt,
  isPathAllowedByRobots,
  computeAuditScores,
  runWebsiteAudit,
  enqueueAuditRun,
  executeAuditRun,
} = await import('../src/services/auditService.js');
const { dispatchScheduledAuditsJob } = await import('../src/services/cronJobs.js');

const PUBLIC_DNS_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];
let mongoServer;

const registerAndLogin = async () => {
  const credentials = {
    name: 'Audit Engine Tester',
    email: `eng_${crypto.randomUUID()}@example.com`,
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

const SAMPLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>FlowPilot Test Website — Fast and Reliable</title>
    <meta name="description" content="A comprehensive test website homepage with proper metadata, headings, schema.org markup, and internal links." />
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"FlowPilot Test"}</script>
  </head>
  <body>
    <h1>Welcome to FlowPilot Test Website</h1>
    <p>${'Helpful descriptive homepage content explaining features and value clearly. '.repeat(25)}</p>
    <img src="/hero.png" alt="Hero illustration" />
    <img src="/missing-alt.png" />
    <a href="/about">About</a>
    <a href="/pricing">Pricing</a>
    <a href="/private">Private</a>
  </body>
</html>`;

const makeMockFetch = (responses = {}) => async (url) => {
  if (responses[url] instanceof Error) throw responses[url];
  if (typeof responses[url] === 'function') return responses[url](url);
  if (responses[url]) return responses[url];
  return {
    url,
    statusCode: 404,
    headers: {},
    data: '',
    responseTimeMs: 120,
    pageSizeBytes: 0,
    redirects: 0,
  };
};

describe('Phase A: Audit engine, schedules, downgrade, and subscription webhooks', { concurrency: false }, () => {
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
      Website.syncIndexes(),
      AuditRun.syncIndexes(),
      WebhookEvent.syncIndexes(),
      AuditLog.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
      AuditRun.deleteMany({}),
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

  it('Enforces schedule limits per plan on create and update', async () => {
    const { cookieHeader } = await registerAndLogin();

    // Free user: daily allowed, hourly / every_15m rejected with 403.
    const freeHourly = await request(app)
      .post('/api/websites')
      .set('Cookie', cookieHeader)
      .send({ name: 'Free Site', url: 'https://93.184.216.34', schedule: 'hourly' })
      .expect(403);
    assert.equal(freeHourly.body.code, 'SCHEDULE_NOT_ALLOWED_ON_PLAN');

    const site = (
      await request(app)
        .post('/api/websites')
        .set('Cookie', cookieHeader)
        .send({ name: 'Free Site', url: 'https://93.184.216.34', schedule: 'daily' })
        .expect(201)
    ).body.data.website;
    assert.equal(site.schedule, 'daily');

    // Upgrade to Pro: hourly allowed, every_15m rejected.
    await request(app)
      .post('/api/subscriptions/upgrade')
      .set('Cookie', cookieHeader)
      .send({ plan: 'pro' })
      .expect(200);

    await request(app)
      .patch(`/api/websites/${site.id}`)
      .set('Cookie', cookieHeader)
      .send({ schedule: 'every_15m' })
      .expect(403);

    const proHourly = await request(app)
      .patch(`/api/websites/${site.id}`)
      .set('Cookie', cookieHeader)
      .send({ schedule: 'hourly' })
      .expect(200);
    assert.equal(proHourly.body.data.website.schedule, 'hourly');

    // Upgrade to Business: every_15m allowed.
    await request(app)
      .post('/api/subscriptions/upgrade')
      .set('Cookie', cookieHeader)
      .send({ plan: 'business' })
      .expect(200);

    const biz15m = await request(app)
      .patch(`/api/websites/${site.id}`)
      .set('Cookie', cookieHeader)
      .send({ schedule: 'every_15m' })
      .expect(200);
    assert.equal(biz15m.body.data.website.schedule, 'every_15m');
  });

  it('Pauses excess websites (keeping oldest N active) and clamps schedules on downgrade', async () => {
    const { user } = await registerAndLogin();
    await upgradeSubscriptionPlan(user.id, { plan: 'business' });

    const createdSites = [];
    for (let i = 0; i < 4; i++) {
      const site = await createWebsiteForUser(
        user.id,
        {
          name: `Site ${i}`,
          url: `https://down-${i}.flowpilot-test.com`,
          schedule: 'every_15m',
        },
        { lookup: PUBLIC_DNS_LOOKUP }
      );
      createdSites.push(site);
    }

    // Downgrade Business -> Free (maxWebsites: 1, shortestSchedule: daily).
    await upgradeSubscriptionPlan(user.id, { plan: 'free' });

    const afterSites = await Website.find({ user: user.id }).sort({ createdAt: 1, _id: 1 }).lean();
    assert.equal(afterSites[0].isPausedByPlan, false);
    assert.equal(afterSites[1].isPausedByPlan, true);
    assert.equal(afterSites[2].isPausedByPlan, true);
    assert.equal(afterSites[3].isPausedByPlan, true);
    assert.ok(afterSites.every((s) => s.schedule === 'daily'));

    // Creating a new website while over limit is blocked.
    await assert.rejects(
      createWebsiteForUser(
        user.id,
        { name: 'Overflow', url: 'https://overflow.flowpilot-test.com' },
        { lookup: PUBLIC_DNS_LOOKUP }
      ),
      (err) => err.statusCode === 403 && err.code === 'WEBSITE_LIMIT_EXCEEDED'
    );

    // Re-upgrading to Business (unlimited) unpauses all websites.
    await upgradeSubscriptionPlan(user.id, { plan: 'business' });
    const unpausedCount = await Website.countDocuments({ user: user.id, isPausedByPlan: false });
    assert.equal(unpausedCount, 4);
  });

  it('Handles subscription.charged, subscription.updated, subscription.cancelled, and subscription.halted webhooks', async () => {
    const { user } = await registerAndLogin();
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    const sendEvent = async (eventId, bodyObj) => {
      const rawBody = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      return processRazorpayWebhook({
        rawBody,
        signature: computeWebhookSignature(rawBody, webhookSecret),
        eventIdHeader: eventId,
      });
    };

    // Charged -> activates Pro
    await sendEvent('evt_sub_charged_1', {
      event: 'subscription.charged',
      payload: {
        subscription: {
          entity: {
            id: 'sub_rzp_1',
            notes: { userId: user.id, plan: 'pro', billingCycle: 'monthly' },
          },
        },
      },
    });
    assert.equal((await Subscription.findOne({ user: user.id })).plan, 'pro');

    // Duplicate event ignored
    const dup = await sendEvent('evt_sub_charged_1', { event: 'subscription.charged' });
    assert.equal(dup.duplicate, true);

    // Updated -> Business
    await sendEvent('evt_sub_upd_1', {
      event: 'subscription.updated',
      payload: {
        subscription: {
          entity: {
            id: 'sub_rzp_1',
            notes: { userId: user.id, plan: 'business', billingCycle: 'yearly' },
          },
        },
      },
    });
    assert.equal((await Subscription.findOne({ user: user.id })).plan, 'business');

    // Cancelled -> status cancelled
    await sendEvent('evt_sub_cancel_1', {
      event: 'subscription.cancelled',
      payload: { subscription: { entity: { id: 'sub_rzp_1', notes: { userId: user.id } } } },
    });
    assert.equal((await Subscription.findOne({ user: user.id })).status, 'cancelled');

    // Halted -> status expired + downgrade policies applied
    await sendEvent('evt_sub_halt_1', {
      event: 'subscription.halted',
      payload: { subscription: { entity: { id: 'sub_rzp_1', notes: { userId: user.id } } } },
    });
    assert.equal((await Subscription.findOne({ user: user.id })).status, 'expired');
  });

  it('Enforces live HTTP reachability check with HEAD->GET fallback and blocks SSRF redirects', async () => {
    // 405 on HEAD falls back to GET 200.
    let methods = [];
    const fallbackClient = {
      request: async (cfg) => {
        methods.push(cfg.method);
        return {
          status: cfg.method === 'HEAD' ? 405 : 200,
          headers: {},
          data: 'ok',
        };
      },
    };
    const ok = await checkUrlReachability('https://example.com', {
      lookup: PUBLIC_DNS_LOOKUP,
      httpClient: fallbackClient,
    });
    assert.equal(ok.reachable, true);
    assert.deepEqual(methods, ['HEAD', 'GET']);

    // 404 rejected cleanly with 400 URL_UNREACHABLE.
    const notFoundClient = {
      request: async () => ({ status: 404, headers: {}, data: '' }),
    };
    await assert.rejects(
      checkUrlReachability('https://example.com', {
        lookup: PUBLIC_DNS_LOOKUP,
        httpClient: notFoundClient,
      }),
      (err) => err.statusCode === 400 && err.code === 'URL_UNREACHABLE'
    );

    // Redirect to internal metadata IP blocked by SSRF check.
    const ssrfRedirectClient = {
      request: async () => ({
        status: 302,
        headers: { location: 'http://127.0.0.1:8080/internal' },
        data: '',
      }),
    };
    await assert.rejects(
      checkUrlReachability('https://example.com', {
        lookup: PUBLIC_DNS_LOOKUP,
        httpClient: ssrfRedirectClient,
      }),
      (err) => err.statusCode === 400 && err.code === 'URL_NOT_ALLOWED'
    );
  });

  it('Parses robots.txt and computes deterministic 0-100 audit scores', () => {
    const robots = parseRobotsTxt(
      'User-agent: *\nDisallow: /private\nAllow: /private/public\n'
    );
    assert.equal(isPathAllowedByRobots(robots, '/about'), true);
    assert.equal(isPathAllowedByRobots(robots, '/private'), false);
    assert.equal(isPathAllowedByRobots(robots, '/private/public'), true);

    const goodScore = computeAuditScores({
      isHttps: true,
      securityHeaders: { hsts: true, xContentTypeOptions: true, csp: true },
      title: 'Great Website Title That Fits Perfectly',
      titleLength: 39,
      metaDescription: 'A clear, helpful meta description that summarizes the page concisely for search engines.',
      metaDescriptionLength: 88,
      robotsTxt: { found: true },
      sitemapXml: { found: true },
      structuredData: { found: true },
      statusCode: 200,
      responseTimeMs: 250,
      pageSizeBytes: 30_000,
      htmlLang: 'en',
      totalImages: 4,
      imagesMissingAlt: 0,
      h1Count: 1,
      wordCount: 400,
      internalLinksCount: 5,
      pageSpeed: { available: false },
    });
    assert.equal(goodScore.overallScore, 100);
    assert.equal(goodScore.issues.length, 0);

    const badScore = computeAuditScores({
      isHttps: false,
      securityHeaders: {},
      title: '',
      titleLength: 0,
      metaDescription: '',
      metaDescriptionLength: 0,
      robotsTxt: { found: false },
      sitemapXml: { found: false },
      structuredData: { found: false },
      statusCode: 500,
      responseTimeMs: 3500,
      pageSizeBytes: 600_000,
      htmlLang: null,
      totalImages: 2,
      imagesMissingAlt: 2,
      h1Count: 0,
      wordCount: 10,
      internalLinksCount: 0,
      pageSpeed: { available: false },
    });
    assert.ok(badScore.overallScore < 40);
    assert.ok(badScore.issues.some((i) => i.code === 'NO_HTTPS'));
    assert.ok(badScore.issues.some((i) => i.code === 'MISSING_TITLE'));
    assert.ok(badScore.issues.some((i) => i.code === 'IMAGES_MISSING_ALT'));
  });

  it('Crawls robots.txt, homepage + allowed internal pages, sitemap.xml, and skips PageSpeed gracefully', async () => {
    const fetchFn = makeMockFetch({
      'https://example.com/robots.txt': {
        url: 'https://example.com/robots.txt',
        statusCode: 200,
        headers: {},
        data: 'User-agent: *\nDisallow: /private\n',
        responseTimeMs: 40,
        pageSizeBytes: 32,
      },
      'https://example.com': {
        url: 'https://example.com',
        statusCode: 200,
        headers: { 'strict-transport-security': 'max-age=31536000' },
        data: SAMPLE_HTML,
        responseTimeMs: 180,
        pageSizeBytes: SAMPLE_HTML.length,
      },
      'https://example.com/sitemap.xml': {
        url: 'https://example.com/sitemap.xml',
        statusCode: 200,
        headers: {},
        data: '<urlset><url><loc>https://example.com/</loc></url><url><loc>https://example.com/about</loc></url></urlset>',
        responseTimeMs: 50,
        pageSizeBytes: 120,
      },
      'https://example.com/about': {
        url: 'https://example.com/about',
        statusCode: 200,
        headers: {},
        data: '<html><head><title>About</title></head><body><h1>About</h1></body></html>',
        responseTimeMs: 110,
        pageSizeBytes: 80,
      },
      'https://example.com/pricing': {
        url: 'https://example.com/pricing',
        statusCode: 200,
        headers: {},
        data: '<html><head><title>Pricing</title></head><body><h1>Pricing</h1></body></html>',
        responseTimeMs: 95,
        pageSizeBytes: 84,
      },
    });

    const report = await runWebsiteAudit(
      { url: 'https://example.com', normalizedUrl: 'https://example.com' },
      { fetchFn, pagespeedApiKey: null }
    );

    assert.equal(report.pagesScanned, 3); // homepage + /about + /pricing (/private skipped via robots.txt!)
    assert.equal(report.checks.robotsTxt.found, true);
    assert.equal(report.checks.sitemapXml.urlCount, 2);
    assert.deepEqual(report.checks.structuredData.types, ['WebSite']);
    assert.equal(report.checks.imagesMissingAlt, 1);
    assert.equal(report.checks.pageSpeed.available, false);
    assert.ok(report.overallScore > 60 && report.overallScore <= 100);
  });

  it('Creates idempotent AuditRun records, honors Business priority, retries transient failures, and skips AI on Free', async () => {
    const freeUser = await registerAndLogin();
    const bizUser = await registerAndLogin();
    await upgradeSubscriptionPlan(bizUser.user.id, { plan: 'business' });

    const freeSite = await createWebsiteForUser(
      freeUser.user.id,
      { name: 'Free Site', url: 'https://free-q.flowpilot-test.com' },
      { lookup: PUBLIC_DNS_LOOKUP }
    );
    const bizSite = await createWebsiteForUser(
      bizUser.user.id,
      { name: 'Biz Site', url: 'https://biz-q.flowpilot-test.com', schedule: 'every_15m' },
      { lookup: PUBLIC_DNS_LOOKUP }
    );

    // Manual enqueue API returns 202 and deduplicates within window.
    const q1 = await request(app)
      .post(`/api/websites/${freeSite.id}/audits`)
      .set('Cookie', freeUser.cookieHeader)
      .expect(202);
    const q2 = await request(app)
      .post(`/api/websites/${freeSite.id}/audits`)
      .set('Cookie', freeUser.cookieHeader)
      .expect(202);
    assert.equal(q1.body.data.duplicate, false);
    assert.equal(q2.body.data.duplicate, true);
    assert.equal(q1.body.data.run.aiStatus, 'skipped_plan');

    // Ownership isolation on audit history/detail.
    await request(app)
      .get(`/api/websites/${freeSite.id}/audits`)
      .set('Cookie', bizUser.cookieHeader)
      .expect(404);

    // Enqueue Business run AFTER Free run — Business (priority 3) must run FIRST!
    const bizEnq = await enqueueAuditRun(bizUser.user.id, bizSite, { trigger: 'manual' });
    assert.equal(bizEnq.run.priority, 3);

    const processedOrder = [];
    const mockFetch = async (url) => {
      processedOrder.push(url);
      if (url.endsWith('/robots.txt') || url.endsWith('/sitemap.xml')) {
        return { url, statusCode: 404, headers: {}, data: '', responseTimeMs: 20, pageSizeBytes: 0 };
      }
      return {
        url,
        statusCode: 200,
        headers: {},
        data: SAMPLE_HTML,
        responseTimeMs: 120,
        pageSizeBytes: SAMPLE_HTML.length,
      };
    };

    const mockAiHttp = {
      post: async (_url, body) => {
        // Verify structured JSON report sent, NOT raw HTML!
        assert.ok(!body.messages[1].content.includes('<!doctype html>'));
        assert.ok(body.messages[1].content.includes('overallScore'));
        return {
          data: {
            model: 'mock-free-model',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: 'Audit report analyzed.',
                    suggestions: [
                      {
                        category: 'seo',
                        title: 'Add sitemap.xml',
                        recommendation: 'Create a sitemap.xml file.',
                        priority: 'medium',
                        basis: 'verified_metadata',
                        verificationNote: 'Confirm /sitemap.xml returns HTTP 200.',
                      },
                    ],
                  }),
                },
              },
            ],
          },
        };
      },
    };

    const dispatchRes = await dispatchScheduledAuditsJob({
      now: new Date(Date.now() + 60_000),
      executeOptions: {
        fetchFn: mockFetch,
        pagespeedApiKey: null,
        aiHttpClient: mockAiHttp,
        aiApiKey: 'mock-ai-key',
      },
    });
    assert.ok(dispatchRes.completedCount >= 2);
    assert.ok(processedOrder[0].includes('biz-q.flowpilot-test.com'));

    const bizRunAfter = await AuditRun.findById(bizEnq.run.id).lean();
    assert.equal(bizRunAfter.status, 'completed');
    assert.equal(bizRunAfter.aiStatus, 'completed');
    assert.equal(bizRunAfter.aiSuggestions.suggestions.length, 1);

    const freeRunAfter = await AuditRun.findById(q1.body.data.run.id).lean();
    assert.equal(freeRunAfter.status, 'completed');
    assert.equal(freeRunAfter.aiStatus, 'skipped_plan');

    // Transient failure schedules exponential backoff retry without crashing worker.
    const retryRun = await enqueueAuditRun(freeUser.user.id, freeSite, {
      idempotencyKey: 'retry-test-key-1',
    });
    const retryOutcome = await executeAuditRun(retryRun.run.id, {
      fetchFn: async () => {
        throw Object.assign(new Error('Connection timed out'), { code: 'ETIMEDOUT' });
      },
    });
    assert.equal(retryOutcome.status, 'retrying');
    assert.ok(retryOutcome.nextRetryAt instanceof Date);

    // Detail endpoint returns full report.
    const detailRes = await request(app)
      .get(`/api/websites/${freeSite.id}/audits/${q1.body.data.run.id}`)
      .set('Cookie', freeUser.cookieHeader)
      .expect(200);
    assert.ok(detailRes.body.data.run.checks);
    assert.ok(Number.isFinite(detailRes.body.data.run.overallScore));

    // Stale 'running' audits are recovered automatically (requeued or failed if max attempts reached).
    const { recoverStaleAuditRuns } = await import('../src/services/cronJobs.js');
    const staleStart = new Date(Date.now() - 15 * 60_000);
    const requeueDoc = await AuditRun.create({
      website: freeSite.id,
      user: freeUser.user.id,
      status: 'running',
      trigger: 'manual',
      priority: 1,
      idempotencyKey: 'stale-requeue-1',
      attempt: 1,
      maxAttempts: 3,
      startedAt: staleStart,
      aiStatus: 'skipped_plan',
    });
    const failDoc = await AuditRun.create({
      website: freeSite.id,
      user: freeUser.user.id,
      status: 'running',
      trigger: 'manual',
      priority: 1,
      idempotencyKey: 'stale-fail-1',
      attempt: 3,
      maxAttempts: 3,
      startedAt: staleStart,
      aiStatus: 'skipped_plan',
    });

    const recovery = await recoverStaleAuditRuns({ now: new Date() });
    assert.equal(recovery.recoveredCount, 2);
    assert.equal(recovery.requeuedCount, 1);
    assert.equal(recovery.failedCount, 1);
    assert.equal((await AuditRun.findById(requeueDoc._id).lean()).status, 'queued');
    assert.equal((await AuditRun.findById(failDoc._id).lean()).status, 'failed');
  });

  it('Pinned DNS agent supports Node 20/22 { all: true } and legacy lookup signatures', async () => {
    const { createPinnedAgents } = await import('../src/utils/urlSafety.js');
    const { httpAgent, httpsAgent } = createPinnedAgents({ address: '93.184.216.34', family: 4 });
    const lookup = httpsAgent.options.lookup;
    assert.equal(typeof httpAgent.options.lookup, 'function');

    await new Promise((resolve, reject) => {
      lookup('example.com', { all: true }, (err, results) => {
        try {
          assert.equal(err, null);
          assert.deepEqual(results, [{ address: '93.184.216.34', family: 4 }]);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });

    await new Promise((resolve, reject) => {
      lookup('example.com', {}, (err, address, family) => {
        try {
          assert.equal(err, null);
          assert.equal(address, '93.184.216.34');
          assert.equal(family, 4);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });

    await new Promise((resolve, reject) => {
      lookup('example.com', (err, address, family) => {
        try {
          assert.equal(err, null);
          assert.equal(address, '93.184.216.34');
          assert.equal(family, 4);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });
});
