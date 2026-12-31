import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.PORT = '5000';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/flowpilot-test-placeholder';
process.env.JWT_ACCESS_SECRET = 'test-only-access-secret-0123456789abcdef0123456789abcdef';
process.env.JWT_REFRESH_SECRET = 'test-only-refresh-secret-fedcba9876543210fedcba9876543210';
process.env.ACCESS_TOKEN_EXPIRES_IN = '15m';
process.env.REFRESH_TOKEN_EXPIRES_IN = '7d';
process.env.CLIENT_URL = 'http://localhost:5173';

const { default: app } = await import('../src/app.js');
const { connectDB, disconnectDB } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { default: User } = await import('../src/models/User.js');
const { default: Website } = await import('../src/models/Website.js');
const { default: Subscription } = await import('../src/models/Subscription.js');
const { default: mongoose } = await import('mongoose');
const { isPublicIpAddress } = await import('../src/utils/urlSafety.js');
const { createWebsiteForUser } = await import('../src/services/websiteService.js');

let mongoServer;

// Injected server-side DNS lookup for tests of non-routable/synthetic hostnames.
const PUBLIC_DNS_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

const registerAndGetToken = async (overrides = {}) => {
  const payload = {
    name: 'Website Tester',
    email: `web_${crypto.randomUUID()}@example.com`,
    password: 'Password123!',
    ...overrides,
  };

  const res = await request(app).post('/api/auth/register').send(payload).expect(201);
  const userId = res.body.data.user.id;
  const accessToken = jwt.sign(
    { sub: userId, role: 'user' },
    env.jwtAccessSecret,
    { expiresIn: '15m' }
  );

  return { userId, accessToken };
};

const upgradePlan = (token, plan) =>
  request(app)
    .post('/api/subscriptions/upgrade')
    .set('Authorization', `Bearer ${token}`)
    .send({ plan })
    .expect(200);

const postWebsite = (token, body) =>
  request(app)
    .post('/api/websites')
    .set(token ? { Authorization: `Bearer ${token}` } : {})
    .send(body);

describe('Website management APIs', { concurrency: false }, () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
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
    ]);
  });

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    await Promise.all([
      User.deleteMany({}),
      Subscription.deleteMany({}),
      Website.deleteMany({}),
    ]);
  });

  after(async () => {
    process.env.NODE_ENV = 'test';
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

  describe('Authentication, schema and indexes', () => {
    it('Requires authentication on every website endpoint', async () => {
      const someId = new mongoose.Types.ObjectId().toString();

      await request(app).post('/api/websites').send({ name: 'A', url: 'https://example.com' }).expect(401);
      await request(app).get('/api/websites').expect(401);
      await request(app).get(`/api/websites/${someId}`).expect(401);
      await request(app).patch(`/api/websites/${someId}`).send({ name: 'B' }).expect(401);
      await request(app).delete(`/api/websites/${someId}`).expect(401);

      // Invalid token and disabled account are also rejected.
      await request(app)
        .get('/api/websites')
        .set('Authorization', 'Bearer invalid.jwt.token')
        .expect(401);

      const { userId, accessToken } = await registerAndGetToken();
      await User.updateOne({ _id: userId }, { $set: { isActive: false } });
      const disabled = await request(app)
        .get('/api/websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(403);
      assert.equal(disabled.body.code, 'ACCOUNT_DISABLED');
      assert.equal(await Website.countDocuments({}), 0);
    });

    it('Creates compound unique index on (user, normalizedUrl) and never trusts owner or verification fields', async () => {
      const indexes = await Website.collection.indexes();
      const uniqueCompound = indexes.find(
        (index) => index.key?.user === 1 && index.key?.normalizedUrl === 1 && index.unique
      );
      assert.ok(uniqueCompound, 'Expected unique index on { user: 1, normalizedUrl: 1 }');

      const { userId, accessToken } = await registerAndGetToken();
      const victim = await registerAndGetToken();

      // Forged ownership or server-managed fields are rejected and never applied.
      for (const forged of [
        { name: 'My Site', url: 'https://example.com', user: victim.userId },
        { name: 'My Site', url: 'https://example.com', userId: victim.userId },
        { name: 'My Site', url: 'https://example.com', owner: victim.userId },
        { name: 'My Site', url: 'https://example.com', verificationStatus: 'verified' },
        { name: 'My Site', url: 'https://example.com', lastAuditAt: new Date().toISOString() },
        { name: 'My Site', url: 'https://example.com', normalizedUrl: 'https://spoofed.com' },
      ]) {
        const res = await postWebsite(accessToken, forged).expect(400);
        assert.equal(res.body.code, 'VALIDATION_ERROR');
      }

      assert.equal(await Website.countDocuments({}), 0);

      // Service-level calls also validate input rather than trusting raw objects.
      await assert.rejects(
        createWebsiteForUser(userId, { name: 'Forged', url: 'https://example.com', user: victim.userId }),
        (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
      );

      const res = await postWebsite(accessToken, {
        name: '  FlowPilot Marketing  ',
        url: 'https://example.com',
      }).expect(201);

      assert.equal(res.body.success, true);
      const site = res.body.data.website;
      assert.equal(site.user, userId);
      assert.notEqual(site.user, victim.userId);
      assert.equal(site.name, 'FlowPilot Marketing');
      assert.equal(site.url, 'https://example.com');
      assert.equal(site.normalizedUrl, 'https://example.com');
      assert.equal(site.status, 'active');
      assert.equal(site.verificationStatus, 'pending');
      assert.equal(site.lastAuditAt, null);
      assert.ok(site.createdAt);
      assert.ok(site.updatedAt);
      assert.ok(site.id);
    });
  });

  describe('URL validation and normalization', () => {
    it('Normalizes missing schemes, case, default ports, trailing dots and fragments', async () => {
      const { accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'business');

      const cases = [
        { input: 'EXAMPLE.com', expected: 'https://example.com' },
        { input: 'https://EXAMPLE.com:443/path/sub/?b=2#section', expected: 'https://example.com/path/sub/?b=2' },
        { input: 'http://example.org:80', expected: 'http://example.org' },
        { input: 'www.example.net.', expected: 'https://www.example.net' },
        { input: 'http://iana.org/some-page?x=1', expected: 'http://iana.org/some-page?x=1' },
      ];

      for (const item of cases) {
        const res = await postWebsite(accessToken, { name: item.input, url: item.input }).expect(201);
        assert.equal(res.body.data.website.url, item.expected);
        assert.equal(res.body.data.website.normalizedUrl, item.expected);
      }

      assert.equal(await Website.countDocuments({}), cases.length);
    });

    it('Rejects invalid URLs, unsupported schemes, credentials, and invalid field values', async () => {
      const { accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'business');

      const invalidUrls = [
        '',
        '   ',
        'not a valid url',
        'http://',
        'https://',
        'ftp://example.com',
        'file:///C:/Windows/win.ini',
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'ws://example.com',
        'ssh://example.com',
        'https://user:password@example.com',
        'https://example.com:99999',
        'https://exa mple.com',
        'https://-badlabel.com',
        'https://badlabel-.com',
        'https://123.abc',
        `https://example.com/${'a'.repeat(2050)}`,
      ];

      for (const url of invalidUrls) {
        const res = await postWebsite(accessToken, { name: 'Test', url });
        assert.equal(res.status, 400, `Expected 400 for URL: ${JSON.stringify(url)}`);
        assert.ok(['VALIDATION_ERROR', 'INVALID_URL', 'URL_NOT_ALLOWED', 'URL_DNS_UNRESOLVABLE'].includes(res.body.code));
        assert.equal(res.body.success, false);
      }

      // Field-level schema errors
      const badBodies = [
        { url: 'https://example.com' },
        { name: '', url: 'https://example.com' },
        { name: '   ', url: 'https://example.com' },
        { name: 'x'.repeat(101), url: 'https://example.com' },
        { name: 'Test' },
        { name: 'Test', url: 12345 },
        { name: 'Test', url: null },
      ];
      for (const body of badBodies) {
        await postWebsite(accessToken, body).expect(400);
      }

      assert.equal(await Website.countDocuments({}), 0);
    });
  });

  describe('SSRF protection', () => {
    it('Blocks localhost, loopback subdomains, internal hostnames and unqualified names', async () => {
      const { accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'business');

      const blockedHosts = [
        'http://localhost',
        'localhost:5000',
        'http://localhost:5000/admin',
        'https://LOCALHOST./',
        'http://app.localhost',
        'http://printer.local',
        'http://secret.internal',
        'http://router.lan',
        'http://nas.home',
        'http://intranet',
        'http://metadata',
        'http://metadata.google.internal',
        'http://instance-data',
        'http://kubernetes.default.svc',
      ];

      for (const url of blockedHosts) {
        const res = await postWebsite(accessToken, { name: 'Internal', url });
        assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'URL_NOT_ALLOWED');
        // Safe error messages never leak internal IPs or DNS internals.
        assert.ok(!/\b127\.0\.0\.1\b|\b10\.\d+\.\d+\.\d+\b|\b192\.168\b/.test(res.body.message));
      }

      assert.equal(await Website.countDocuments({}), 0);
    });

    it('Blocks private, loopback, link-local, CGNAT, reserved and obfuscated IP literals', async () => {
      const { accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'business');

      const blockedIps = [
        'http://127.0.0.1/',
        'http://127.1.2.3:8080/x',
        'http://10.0.0.5/',
        'http://10.255.255.255/',
        'http://172.16.0.1/',
        'http://172.31.255.254/',
        'http://192.168.1.100/',
        'http://169.254.169.254/latest/meta-data/',
        'http://169.254.170.2/',
        'http://100.100.100.200/',
        'http://100.64.0.1/',
        'http://0.0.0.0/',
        'http://255.255.255.255/',
        'http://192.0.2.10/',
        'http://198.51.100.1/',
        'http://203.0.113.5/',
        'http://224.0.0.1/',
        // Obfuscated IPv4 encodings
        'http://2130706433/',
        'http://0x7f000001/',
        'http://0177.0.0.1/',
        'http://127.1/',
        // IPv6 literals and embedded IPv4 forms
        'http://[::1]/',
        'http://[::]/',
        'http://[fe80::1]/',
        'http://[fc00::1234]/',
        'http://[fd00:ec2::254]/',
        'http://[::ffff:127.0.0.1]/',
        'http://[::ffff:7f00:1]/',
        'http://[64:ff9b::7f00:1]/',
        'http://[2002:7f00:1::]/',
      ];

      for (const url of blockedIps) {
        const res = await postWebsite(accessToken, { name: 'IP Test', url });
        assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'URL_NOT_ALLOWED');
        assert.ok(!res.body.message.includes('127.0.0.1'));
        assert.ok(!res.body.message.includes('169.254.169.254'));
      }

      assert.equal(await Website.countDocuments({}), 0);
    });

    it('Does not falsely block public IPs adjacent to private CIDR boundaries and accepts public IPv6', async () => {
      const publicBoundaryIps = [
        '172.32.0.1',
        '172.15.255.254',
        '192.169.0.1',
        '192.167.255.254',
        '100.128.0.1',
        '100.63.255.254',
        '8.8.8.8',
        '192.0.43.8',
      ];
      for (const ip of publicBoundaryIps) {
        assert.equal(isPublicIpAddress(ip), true, `Expected ${ip} to be public`);
      }

      assert.equal(isPublicIpAddress('2606:4700:4700::1111'), true);
      assert.equal(isPublicIpAddress('not-an-ip'), false);

      // Public IPv6 literal registration works via HTTP (no DNS lookup needed for IPs).
      const { accessToken } = await registerAndGetToken();
      const res = await postWebsite(accessToken, {
        name: 'Public IPv6',
        url: 'http://[2606:4700:4700::1111]/dns',
      }).expect(201);
      assert.equal(res.body.data.website.normalizedUrl, 'http://[2606:4700:4700::1111]/dns');
    });

    it('Blocks DNS responses pointing to private IPs, mixed round-robin rebinding, and DNS failures', async () => {
      const { userId } = await registerAndGetToken();

      const attemptWithRecords = (records) =>
        createWebsiteForUser(
          userId,
          { name: 'DNS Check', url: `https://rebind-${crypto.randomUUID()}.flowpilot-check.com` },
          { lookup: async () => records }
        );

      // Only private/loopback/link-local records
      for (const records of [
        [{ address: '127.0.0.1', family: 4 }],
        [{ address: '10.1.2.3', family: 4 }],
        [{ address: '192.168.0.20', family: 4 }],
        [{ address: '169.254.169.254', family: 4 }],
        [{ address: '::1', family: 6 }],
        [{ address: '::ffff:127.0.0.1', family: 6 }],
        [{ address: 'fd00::5', family: 6 }],
      ]) {
        await assert.rejects(
          attemptWithRecords(records),
          (err) => err.statusCode === 400 && err.code === 'URL_NOT_ALLOWED'
        );
      }

      // DNS rebinding: mixed public + private answers (in both orders) must be rejected.
      const publicRec = { address: '93.184.216.34', family: 4 };
      const privateRec = { address: '192.168.1.50', family: 4 };
      await assert.rejects(
        attemptWithRecords([publicRec, privateRec]),
        (err) => err.statusCode === 400 && err.code === 'URL_NOT_ALLOWED'
      );
      await assert.rejects(
        attemptWithRecords([privateRec, publicRec]),
        (err) => err.statusCode === 400 && err.code === 'URL_NOT_ALLOWED'
      );

      // DNS lookup failures, timeouts, and empty answers fail closed with safe messages.
      await assert.rejects(
        createWebsiteForUser(
          userId,
          { name: 'NXDOMAIN', url: 'https://nxdomain.flowpilot-check.com' },
          {
            lookup: async () => {
              const err = new Error('queryA ENOTFOUND secret-internal-dns');
              err.code = 'ENOTFOUND';
              throw err;
            },
          }
        ),
        (err) => err.statusCode === 400 && err.code === 'URL_DNS_UNRESOLVABLE' && !err.message.includes('secret-internal')
      );
      await assert.rejects(
        createWebsiteForUser(
          userId,
          { name: 'Empty DNS', url: 'https://empty.flowpilot-check.com' },
          { lookup: async () => [] }
        ),
        (err) => err.statusCode === 400 && err.code === 'URL_DNS_UNRESOLVABLE'
      );

      // Error messages never leak the resolved private IP address.
      await assert.rejects(
        attemptWithRecords([{ address: '169.254.169.254', family: 4 }]),
        (err) => !err.message.includes('169.254.169.254')
      );

      assert.equal(await Website.countDocuments({}), 0);
    });
  });

  describe('Duplicate websites', () => {
    it('Prevents duplicate URLs per user (even with cosmetic variants) and allows same URL across different users', async () => {
      const userA = await registerAndGetToken();
      const userB = await registerAndGetToken();
      await upgradePlan(userA.accessToken, 'pro');

      const first = await postWebsite(userA.accessToken, {
        name: 'Main',
        url: 'https://example.com',
      }).expect(201);
      const firstId = first.body.data.website.id;

      const variants = [
        'https://example.com/',
        'https://EXAMPLE.COM:443',
        'https://example.com./',
        'example.com',
        'https://example.com/#features',
      ];

      for (const variant of variants) {
        const res = await postWebsite(userA.accessToken, { name: 'Dup', url: variant }).expect(409);
        assert.equal(res.body.success, false);
        assert.equal(res.body.code, 'WEBSITE_EXISTS');
      }

      assert.equal(await Website.countDocuments({ user: userA.userId }), 1);

      // A different user may register the exact same URL.
      const otherUserRes = await postWebsite(userB.accessToken, {
        name: 'Same URL Other Owner',
        url: 'https://example.com/',
      }).expect(201);
      assert.equal(otherUserRes.body.data.website.user, userB.userId);
      assert.notEqual(otherUserRes.body.data.website.id, firstId);
      assert.equal(await Website.countDocuments({}), 2);
    });

    it('Returns 409 (not plan-limit 403) for duplicates on a Free account even at its limit', async () => {
      const { accessToken } = await registerAndGetToken();

      await postWebsite(accessToken, { name: 'Only Free Site', url: 'https://example.com' }).expect(201);
      // Same URL variant at Free limit -> 409, distinct URL at Free limit -> 403.
      const dup = await postWebsite(accessToken, { name: 'Dup Variant', url: 'HTTPS://EXAMPLE.COM:443/' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.code, 'WEBSITE_EXISTS');

      const distinct = await postWebsite(accessToken, { name: 'Other', url: 'https://example.org' });
      assert.equal(distinct.status, 403);
      assert.equal(distinct.body.code, 'WEBSITE_LIMIT_EXCEEDED');

      // Concurrent identical URLs on a fresh Free user: 1 created, rest 409, count stays 1.
      const fresh = await registerAndGetToken();
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          postWebsite(fresh.accessToken, { name: `Race ${i}`, url: 'https://example.net' })
        )
      );
      assert.equal(results.filter((r) => r.status === 201).length, 1);
      assert.equal(results.filter((r) => r.status === 409).length, 9);
      assert.equal(await Website.countDocuments({ user: fresh.userId }), 1);
    });

    it('Handles concurrent identical submissions with exactly one winner and 409 for the rest', async () => {
      const { accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'pro');

      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          postWebsite(accessToken, { name: `Concurrent Dup ${i}`, url: 'https://example.com' })
        )
      );

      const statuses = results.map((res) => res.status).sort((a, b) => a - b);
      assert.equal(statuses.filter((code) => code === 201).length, 1);
      assert.equal(statuses.filter((code) => code === 409).length, 11);
      assert.equal(await Website.countDocuments({}), 1);
    });
  });

  describe('Subscription website limits and concurrency', () => {
    it('Enforces Free (1), Pro (10) and Business (50) limits and frees slots on deletion', async () => {
      const { userId, accessToken } = await registerAndGetToken();

      // Free: 1 allowed, 2nd blocked.
      await postWebsite(accessToken, { name: 'Free Site', url: 'https://example.com' }).expect(201);
      const freeBlocked = await postWebsite(accessToken, {
        name: 'Second Free Site',
        url: 'https://example.org',
      }).expect(403);
      assert.equal(freeBlocked.body.code, 'WEBSITE_LIMIT_EXCEEDED');

      // Client-supplied plan or tampered User.subscriptionPlan cannot bypass backend limits.
      await User.updateOne({ _id: userId }, { $set: { subscriptionPlan: 'business' } });
      await postWebsite(accessToken, {
        name: 'Bypass Attempt',
        url: 'https://example.net',
        plan: 'business',
      }).expect(400); // strict body rejects `plan`
      await postWebsite(accessToken, {
        name: 'Bypass Attempt 2',
        url: 'https://example.net',
      }).expect(403); // Subscription doc is still Free

      // Pro: fill up to 10 total, then 11th blocked over HTTP.
      await upgradePlan(accessToken, 'pro');
      await Promise.all(
        Array.from({ length: 9 }, (_, i) =>
          createWebsiteForUser(
            userId,
            { name: `Pro Site ${i}`, url: `https://pro-${i}.flowpilot-limit-test.com` },
            { lookup: PUBLIC_DNS_LOOKUP }
          )
        )
      );
      assert.equal(await Website.countDocuments({ user: userId }), 10);

      const proBlocked = await postWebsite(accessToken, {
        name: 'Pro Overflow',
        url: 'https://example.net',
      }).expect(403);
      assert.equal(proBlocked.body.code, 'WEBSITE_LIMIT_EXCEEDED');
      assert.equal(proBlocked.body.errors.maxWebsites, 10);

      // Business: fill up to 50 total, then 51st blocked over HTTP.
      await upgradePlan(accessToken, 'business');
      await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          createWebsiteForUser(
            userId,
            { name: `Biz Site ${i}`, url: `https://biz-${i}.flowpilot-limit-test.com` },
            { lookup: PUBLIC_DNS_LOOKUP }
          )
        )
      );
      assert.equal(await Website.countDocuments({ user: userId }), 50);

      const bizBlocked = await postWebsite(accessToken, {
        name: 'Business Overflow',
        url: 'https://example.net',
      }).expect(403);
      assert.equal(bizBlocked.body.code, 'WEBSITE_LIMIT_EXCEEDED');
      assert.equal(bizBlocked.body.errors.maxWebsites, 50);

      // Deleting one website frees a real slot so adding a new one succeeds.
      const listed = await request(app)
        .get('/api/websites')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      const firstId = listed.body.data.websites[0].id;
      await request(app)
        .delete(`/api/websites/${firstId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      await postWebsite(accessToken, {
        name: 'Replacement After Delete',
        url: 'https://example.net',
      }).expect(201);
      assert.equal(await Website.countDocuments({ user: userId }), 50);
    });

    it('Enforces exact limits under 20-way concurrent HTTP creation on Free and Pro plans', async () => {
      // Free plan: 20 concurrent creates -> exactly 1 succeeds.
      const freeUser = await registerAndGetToken();
      const freeResults = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          postWebsite(freeUser.accessToken, {
            name: `Concurrent Free ${i}`,
            url: `https://example.com/free-${i}`,
          })
        )
      );
      assert.equal(freeResults.filter((res) => res.status === 201).length, 1);
      assert.equal(freeResults.filter((res) => res.status === 403).length, 19);
      for (const res of freeResults.filter((r) => r.status === 403)) {
        assert.equal(res.body.code, 'WEBSITE_LIMIT_EXCEEDED');
      }
      assert.equal(await Website.countDocuments({ user: freeUser.userId }), 1);

      // Pro plan: 20 concurrent creates -> exactly 10 succeed.
      const proUser = await registerAndGetToken();
      await upgradePlan(proUser.accessToken, 'pro');
      const proResults = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          postWebsite(proUser.accessToken, {
            name: `Concurrent Pro ${i}`,
            url: `https://example.org/pro-${i}`,
          })
        )
      );
      assert.equal(proResults.filter((res) => res.status === 201).length, 10);
      assert.equal(proResults.filter((res) => res.status === 403).length, 10);
      assert.equal(await Website.countDocuments({ user: proUser.userId }), 10);
    });

    it('Enforces Business limit of 50 under 60 concurrent HTTP creation requests', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'business');

      const results = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          postWebsite(accessToken, {
            name: `Business Concurrent ${i}`,
            url: `https://example.net/business-${i}`,
          })
        )
      );

      assert.equal(results.filter((res) => res.status === 201).length, 50);
      assert.equal(results.filter((res) => res.status === 403).length, 10);
      assert.equal(await Website.countDocuments({ user: userId }), 50);
    });

    it('Blocks new website creation when subscription expires to Free limits', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'pro');

      await Promise.all(
        Array.from({ length: 3 }, (_, i) =>
          createWebsiteForUser(
            userId,
            { name: `Pro Existing ${i}`, url: `https://keep-${i}.flowpilot-expiry-test.com` },
            { lookup: PUBLIC_DNS_LOOKUP }
          )
        )
      );

      // Simulate Pro subscription expiry (endDate in past).
      await Subscription.updateOne(
        { user: userId },
        { $set: { endDate: new Date(Date.now() - 60_000), status: 'active' } }
      );

      const blocked = await postWebsite(accessToken, {
        name: 'Post Expiry Site',
        url: 'https://example.com',
      }).expect(403);
      assert.equal(blocked.body.code, 'WEBSITE_LIMIT_EXCEEDED');
      assert.equal(blocked.body.errors.plan, 'free');
      assert.equal(blocked.body.errors.maxWebsites, 1);

      // Existing websites are preserved (feature never deletes user data on expiry).
      assert.equal(await Website.countDocuments({ user: userId }), 3);
    });
  });

  describe('Ownership isolation and CRUD details', () => {
    it('Scopes list, detail, update and delete strictly to the authenticated owner', async () => {
      const userA = await registerAndGetToken();
      const userB = await registerAndGetToken();
      await upgradePlan(userA.accessToken, 'pro');
      await upgradePlan(userB.accessToken, 'pro');

      const a1 = (
        await postWebsite(userA.accessToken, { name: 'A Site 1', url: 'https://example.com' }).expect(201)
      ).body.data.website;
      const a2 = (
        await postWebsite(userA.accessToken, { name: 'A Site 2', url: 'https://example.org' }).expect(201)
      ).body.data.website;
      const b1 = (
        await postWebsite(userB.accessToken, { name: 'B Site 1', url: 'https://example.net' }).expect(201)
      ).body.data.website;

      // Lists are isolated.
      const listA = await request(app)
        .get('/api/websites')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(200);
      assert.equal(listA.body.data.count, 2);
      assert.equal(listA.body.data.websites.length, 2);
      for (const site of listA.body.data.websites) {
        assert.equal(site.user, userA.userId);
      }
      assert.deepEqual(
        listA.body.data.websites.map((s) => s.id).sort(),
        [a1.id, a2.id].sort()
      );

      const listB = await request(app)
        .get('/api/websites')
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(200);
      assert.equal(listB.body.data.count, 1);
      assert.equal(listB.body.data.websites[0].id, b1.id);

      // Cross-user read/update/delete return identical 404 as non-existent IDs (no existence leak).
      const nonexistentId = new mongoose.Types.ObjectId().toString();
      const missingRes = await request(app)
        .get(`/api/websites/${nonexistentId}`)
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(404);

      const crossGet = await request(app)
        .get(`/api/websites/${a1.id}`)
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(404);
      assert.equal(crossGet.body.code, 'WEBSITE_NOT_FOUND');
      assert.equal(crossGet.body.message, missingRes.body.message);
      assert.equal(crossGet.body.code, missingRes.body.code);

      const crossPatch = await request(app)
        .patch(`/api/websites/${a1.id}`)
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .send({ name: 'Taken Over', url: 'https://example.net' })
        .expect(404);
      assert.equal(crossPatch.body.code, 'WEBSITE_NOT_FOUND');

      await request(app)
        .delete(`/api/websites/${a1.id}`)
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .expect(404);

      // Malformed ObjectIds also return clean 404 without casting errors leaking.
      await request(app)
        .get('/api/websites/not-an-object-id')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .expect(404);

      // User A's data is untouched by User B's attempts.
      const a1InDb = await Website.findById(a1.id).lean();
      assert.ok(a1InDb);
      assert.equal(a1InDb.name, 'A Site 1');
      assert.equal(a1InDb.user.toString(), userA.userId);
      assert.equal(await Website.countDocuments({ user: userA.userId }), 2);
    });

    it('Updates name, status and URL with validation and duplicate protection', async () => {
      const { userId, accessToken } = await registerAndGetToken();
      await upgradePlan(accessToken, 'pro');

      const created = (
        await postWebsite(accessToken, { name: 'Original', url: 'https://example.com' }).expect(201)
      ).body.data.website;
      const second = (
        await postWebsite(accessToken, { name: 'Second', url: 'https://example.org' }).expect(201)
      ).body.data.website;

      // Update name + status.
      const renamed = await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: '  Renamed Site  ', status: 'inactive' })
        .expect(200);
      assert.equal(renamed.body.data.website.name, 'Renamed Site');
      assert.equal(renamed.body.data.website.status, 'inactive');
      assert.equal(renamed.body.data.website.url, 'https://example.com');
      assert.equal(renamed.body.data.website.verificationStatus, 'pending');

      // Mark verified directly to verify unchanged vs changed URL behavior.
      await Website.updateOne({ _id: created.id }, { $set: { verificationStatus: 'verified' } });

      // Submitting an equivalent URL (same after normalization) preserves verificationStatus.
      const unchangedUrl = await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ url: 'HTTPS://EXAMPLE.COM:443/#fragment' })
        .expect(200);
      assert.equal(unchangedUrl.body.data.website.url, 'https://example.com');
      assert.equal(unchangedUrl.body.data.website.normalizedUrl, 'https://example.com');
      assert.equal(unchangedUrl.body.data.website.verificationStatus, 'verified');

      // Submitting an equivalent URL alongside a name update preserves verificationStatus.
      const unchangedUrlWithRename = await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Renamed Again', url: 'https://example.com/' })
        .expect(200);
      assert.equal(unchangedUrlWithRename.body.data.website.name, 'Renamed Again');
      assert.equal(unchangedUrlWithRename.body.data.website.verificationStatus, 'verified');

      // Restore name for subsequent assertions, then verify a real URL change resets status.
      await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Renamed Site' })
        .expect(200);

      // Update URL: normalizes, re-runs SSRF checks, resets verificationStatus.
      const urlChanged = await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ url: 'HTTP://WWW.Example.COM:80/new-path#hash', status: 'active' })
        .expect(200);
      assert.equal(urlChanged.body.data.website.url, 'http://www.example.com/new-path');
      assert.equal(urlChanged.body.data.website.normalizedUrl, 'http://www.example.com/new-path');
      assert.equal(urlChanged.body.data.website.status, 'active');
      assert.equal(urlChanged.body.data.website.verificationStatus, 'pending');

      // SSRF on update URL is blocked and original values remain intact.
      await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ url: 'http://169.254.169.254/latest/meta-data' })
        .expect(400);
      await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ url: 'http://127.0.0.1:8080' })
        .expect(400);

      // Duplicate URL against another owned website -> 409 and unchanged.
      const dupUpdate = await request(app)
        .patch(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ url: second.normalizedUrl })
        .expect(409);
      assert.equal(dupUpdate.body.code, 'WEBSITE_EXISTS');

      // Forbidden fields and invalid payloads -> 400.
      for (const badBody of [
        {},
        { status: 'archived' },
        { verificationStatus: 'verified' },
        { user: userId },
        { lastAuditAt: new Date().toISOString() },
        { normalizedUrl: 'https://spoof.example.com' },
        { name: 'Changed', user: new mongoose.Types.ObjectId().toString() },
      ]) {
        const res = await request(app)
          .patch(`/api/websites/${created.id}`)
          .set('Authorization', `Bearer ${accessToken}`)
          .send(badBody);
        assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
        assert.equal(res.body.code, 'VALIDATION_ERROR');
      }

      // Patch non-existent website -> 404.
      await request(app)
        .patch(`/api/websites/${new mongoose.Types.ObjectId()}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ name: 'Ghost' })
        .expect(404);

      // Final DB state matches last legitimate update.
      const inDb = await Website.findById(created.id).lean();
      assert.equal(inDb.name, 'Renamed Site');
      assert.equal(inDb.url, 'http://www.example.com/new-path');
      assert.equal(inDb.status, 'active');
      assert.equal(inDb.verificationStatus, 'pending');
    });

    it('Deletes only own website, returns 404 on repeat delete, and is never a crawling endpoint', async () => {
      const { userId, accessToken } = await registerAndGetToken();

      const created = (
        await postWebsite(accessToken, { name: 'Delete Me', url: 'https://example.com' }).expect(201)
      ).body.data.website;

      // Website registration never triggered audits or changed audit metadata.
      assert.equal(created.lastAuditAt, null);
      assert.equal(created.verificationStatus, 'pending');

      const del = await request(app)
        .delete(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      assert.equal(del.body.success, true);
      assert.equal(del.body.data, null);
      assert.equal(await Website.countDocuments({ user: userId }), 0);

      await request(app)
        .get(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(404);
      await request(app)
        .delete(`/api/websites/${created.id}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(404);
    });
  });
});
