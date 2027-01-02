import axios from 'axios';
import * as cheerio from 'cheerio';
import mongoose from 'mongoose';
import AuditRun from '../models/AuditRun.js';
import Website from '../models/Website.js';
import { getPlanConfig, SCHEDULE_MINUTES } from '../config/plans.js';
import { resolveEffectiveAccess } from './subscriptionService.js';
import { recordAuditLog } from './auditLogService.js';
import { generateSuggestionsFromAuditReport } from './aiSuggestionService.js';
import { ssrfSafeFetch, FLOWPILOT_USER_AGENT } from '../utils/urlSafety.js';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_INTERNAL_PAGES = 5;
const MAX_SAMPLE_LINKS = 10;
const RETRY_BACKOFF_MS = Object.freeze([60_000, 5 * 60_000, 15 * 60_000]); // 1m, 5m, 15m

export const computeRetryDelayMs = (attempt) => {
  const index = Math.min(Math.max(0, attempt - 1), RETRY_BACKOFF_MS.length - 1);
  return RETRY_BACKOFF_MS[index];
};

export const isTransientAuditError = (error) => {
  const code = error?.code || '';
  if (
    ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(
      code
    )
  ) {
    return true;
  }
  const status = error?.statusCode || error?.response?.status;
  if (status === 429 || (typeof status === 'number' && status >= 500 && status <= 599)) {
    return true;
  }
  return false;
};

// Minimal RFC-style robots.txt parser honoring Allow/Disallow for FlowPilotBot and *.
export const parseRobotsTxt = (content, userAgent = 'flowpilotbot') => {
  const rules = { specific: [], wildcard: [] };
  if (typeof content !== 'string' || !content.trim()) {
    return rules;
  }

  let activeGroups = [];
  let sawRuleInGroup = false;
  const uaToken = userAgent.toLowerCase().split('/')[0];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;

    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;

    const directive = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (directive === 'user-agent') {
      if (sawRuleInGroup) {
        activeGroups = [];
        sawRuleInGroup = false;
      }
      const target = value.toLowerCase();
      if (target === '*' ) {
        activeGroups.push('wildcard');
      } else if (uaToken.includes(target) || target.includes(uaToken)) {
        activeGroups.push('specific');
      }
    } else if (directive === 'disallow' || directive === 'allow') {
      sawRuleInGroup = true;
      if (!value) continue; // Empty Disallow allows everything.
      for (const group of activeGroups) {
        rules[group].push({ type: directive, path: value });
      }
    }
  }

  return rules;
};

export const isPathAllowedByRobots = (rules, pathname = '/') => {
  const applicable =
    rules?.specific?.length > 0 ? rules.specific : rules?.wildcard || [];
  if (applicable.length === 0) return true;

  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  let bestMatch = null;

  for (const rule of applicable) {
    if (cleanPath.startsWith(rule.path)) {
      if (!bestMatch || rule.path.length > bestMatch.path.length) {
        bestMatch = rule;
      } else if (rule.path.length === bestMatch.path.length && rule.type === 'allow') {
        bestMatch = rule;
      }
    }
  }

  return bestMatch ? bestMatch.type === 'allow' : true;
};

const clampScore = (score) => Math.max(0, Math.min(100, Math.round(score)));

// Deterministic category scores (0-100) and structured issues list derived solely from checks.
export const computeAuditScores = (checks) => {
  const issues = [];
  let seo = 100;
  let performance = 100;
  let security = 100;
  let accessibility = 100;
  let content = 100;

  const addIssue = (category, severity, code, message, recommendation) => {
    issues.push({ category, severity, code, message, recommendation });
  };

  // --- Security ---
  if (!checks.isHttps) {
    security -= 40;
    addIssue(
      'security',
      'critical',
      'NO_HTTPS',
      'Website does not use HTTPS.',
      'Enable TLS/SSL and redirect all HTTP traffic to HTTPS.'
    );
  }
  const headers = checks.securityHeaders || {};
  if (checks.isHttps && !headers.hsts) {
    security -= 15;
    addIssue(
      'security',
      'warning',
      'MISSING_HSTS',
      'Strict-Transport-Security (HSTS) header is missing.',
      'Add a Strict-Transport-Security header to enforce HTTPS connections.'
    );
  }
  if (!headers.xContentTypeOptions) {
    security -= 10;
    addIssue(
      'security',
      'info',
      'MISSING_X_CONTENT_TYPE_OPTIONS',
      'X-Content-Type-Options header is missing.',
      'Set X-Content-Type-Options: nosniff on responses.'
    );
  }
  if (!headers.csp) {
    security -= 10;
    addIssue(
      'security',
      'info',
      'MISSING_CSP',
      'Content-Security-Policy header is not detected.',
      'Consider configuring a Content-Security-Policy to reduce XSS risk.'
    );
  }

  // --- SEO ---
  if (!checks.title) {
    seo -= 25;
    addIssue(
      'seo',
      'critical',
      'MISSING_TITLE',
      'Homepage is missing a <title> tag.',
      'Add a unique, descriptive <title> between 30 and 60 characters.'
    );
  } else if (checks.titleLength < 20 || checks.titleLength > 65) {
    seo -= 8;
    addIssue(
      'seo',
      'warning',
      'TITLE_LENGTH',
      `Homepage <title> length is ${checks.titleLength} characters (ideal: 30-60).`,
      'Refine the page title to stay concise and descriptive.'
    );
  }

  if (!checks.metaDescription) {
    seo -= 20;
    addIssue(
      'seo',
      'warning',
      'MISSING_META_DESCRIPTION',
      'Homepage is missing a meta description.',
      'Add a clear <meta name="description"> between 70 and 160 characters.'
    );
  } else if (checks.metaDescriptionLength < 50 || checks.metaDescriptionLength > 165) {
    seo -= 6;
    addIssue(
      'seo',
      'info',
      'META_DESCRIPTION_LENGTH',
      `Meta description length is ${checks.metaDescriptionLength} characters (ideal: 70-160).`,
      'Adjust meta description length for better search snippet display.'
    );
  }

  if (!checks.robotsTxt?.found) {
    seo -= 10;
    addIssue(
      'seo',
      'info',
      'MISSING_ROBOTS_TXT',
      'robots.txt was not found.',
      'Add a /robots.txt file to guide search engine crawlers.'
    );
  }
  if (!checks.sitemapXml?.found) {
    seo -= 12;
    addIssue(
      'seo',
      'warning',
      'MISSING_SITEMAP',
      'sitemap.xml was not found.',
      'Publish a valid /sitemap.xml and reference it in robots.txt.'
    );
  }
  if (!checks.structuredData?.found) {
    seo -= 10;
    addIssue(
      'seo',
      'info',
      'MISSING_STRUCTURED_DATA',
      'No schema.org JSON-LD structured data detected on the homepage.',
      'Add relevant JSON-LD schema.org markup (e.g. Organization, WebSite, Article).'
    );
  }

  // --- Performance ---
  if (checks.statusCode >= 400) {
    performance -= 40;
    addIssue(
      'performance',
      'critical',
      'HTTP_ERROR_STATUS',
      `Homepage returned HTTP ${checks.statusCode}.`,
      'Ensure the homepage responds with HTTP 200 OK.'
    );
  }
  if (checks.responseTimeMs > 2500) {
    performance -= 30;
    addIssue(
      'performance',
      'critical',
      'SLOW_RESPONSE',
      `Homepage response time was ${checks.responseTimeMs}ms (>2500ms).`,
      'Optimize TTFB with caching, CDN edge delivery, and faster server rendering.'
    );
  } else if (checks.responseTimeMs > 1000) {
    performance -= 15;
    addIssue(
      'performance',
      'warning',
      'MODERATE_RESPONSE_TIME',
      `Homepage response time was ${checks.responseTimeMs}ms (>1000ms).`,
      'Aim for under 600-800ms response time.'
    );
  }

  const pageSizeKb = Math.round((checks.pageSizeBytes || 0) / 1024);
  if (pageSizeKb > 500) {
    performance -= 20;
    addIssue(
      'performance',
      'warning',
      'LARGE_HTML_DOCUMENT',
      `Homepage HTML document is ${pageSizeKb} KB (>500 KB).`,
      'Reduce inline scripts/styles and enable Brotli/Gzip compression.'
    );
  } else if (pageSizeKb > 200) {
    performance -= 8;
    addIssue(
      'performance',
      'info',
      'HEAVY_HTML_DOCUMENT',
      `Homepage HTML document is ${pageSizeKb} KB.`,
      'Consider trimming unnecessary markup and payload size.'
    );
  }

  // Blend in PageSpeed Insights score if available.
  if (checks.pageSpeed?.available && Number.isFinite(checks.pageSpeed.performanceScore)) {
    performance = Math.round(performance * 0.5 + checks.pageSpeed.performanceScore * 0.5);
  }

  // --- Accessibility ---
  if (!checks.htmlLang) {
    accessibility -= 15;
    addIssue(
      'accessibility',
      'warning',
      'MISSING_HTML_LANG',
      'Root <html> element is missing a lang attribute.',
      'Add e.g. <html lang="en"> so screen readers choose the right pronunciation.'
    );
  }
  if (checks.totalImages > 0 && checks.imagesMissingAlt > 0) {
    const ratio = checks.imagesMissingAlt / checks.totalImages;
    const penalty = Math.min(40, Math.round(ratio * 40));
    accessibility -= penalty;
    addIssue(
      'accessibility',
      ratio > 0.5 ? 'critical' : 'warning',
      'IMAGES_MISSING_ALT',
      `${checks.imagesMissingAlt} of ${checks.totalImages} image(s) are missing alt text.`,
      'Provide descriptive alt attributes on meaningful images and alt="" on decorative ones.'
    );
  }
  if (checks.h1Count === 0) {
    accessibility -= 15;
    addIssue(
      'accessibility',
      'warning',
      'MISSING_H1',
      'Homepage has no <h1> heading.',
      'Add a single descriptive <h1> heading summarizing the main topic.'
    );
  } else if (checks.h1Count > 1) {
    accessibility -= 8;
    addIssue(
      'accessibility',
      'info',
      'MULTIPLE_H1',
      `Homepage has ${checks.h1Count} <h1> elements.`,
      'Prefer one primary <h1> per page for a clear heading hierarchy.'
    );
  }

  // --- Content ---
  if (checks.wordCount < 50) {
    content -= 25;
    addIssue(
      'content',
      'warning',
      'THIN_CONTENT',
      `Homepage contains only ~${checks.wordCount} visible words.`,
      'Add clear value proposition copy and helpful content for visitors and search engines.'
    );
  } else if (checks.wordCount < 150) {
    content -= 10;
    addIssue(
      'content',
      'info',
      'LIGHT_CONTENT',
      `Homepage contains ~${checks.wordCount} visible words.`,
      'Consider expanding key sections to answer common visitor questions.'
    );
  }
  if ((checks.internalLinksCount || 0) === 0) {
    content -= 15;
    addIssue(
      'content',
      'warning',
      'NO_INTERNAL_LINKS',
      'No same-origin internal links found on the homepage.',
      'Add clear navigation links to core pages to improve discoverability.'
    );
  }
  if (!checks.h1Count) {
    content -= 15;
  }

  const categoryScores = {
    seo: clampScore(seo),
    performance: clampScore(performance),
    security: clampScore(security),
    accessibility: clampScore(accessibility),
    content: clampScore(content),
  };

  const overallScore = clampScore(
    categoryScores.seo * 0.25 +
      categoryScores.performance * 0.2 +
      categoryScores.security * 0.2 +
      categoryScores.accessibility * 0.2 +
      categoryScores.content * 0.15
  );

  return { overallScore, categoryScores, issues };
};

const extractPageSignals = (html, baseUrl) => {
  const $ = cheerio.load(html || '');
  const title = $('title').first().text().replace(/\s+/g, ' ').trim();
  const metaDescription = (
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();

  const htmlLang = ($('html').attr('lang') || '').trim() || null;

  const headingCounts = { h1: 0, h2: 0, h3: 0, h4: 0, h5: 0, h6: 0 };
  for (const tag of Object.keys(headingCounts)) {
    headingCounts[tag] = $(tag).length;
  }

  const imgs = $('img');
  let imagesMissingAlt = 0;
  imgs.each((_, el) => {
    const alt = $(el).attr('alt');
    if (alt === undefined) {
      imagesMissingAlt += 1;
    }
  });

  // Extract JSON-LD schema.org types safely.
  const schemaTypes = new Set();
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of nodes) {
        const typeVal = node?.['@type'];
        if (typeof typeVal === 'string') schemaTypes.add(typeVal);
        else if (Array.isArray(typeVal)) {
          for (const item of typeVal) {
            if (typeof item === 'string') schemaTypes.add(item);
          }
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks during extraction.
    }
  });

  // Extract same-origin internal links.
  const base = new URL(baseUrl);
  const internalLinkSet = new Set();
  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(href)) return;
    try {
      const resolved = new URL(href, base);
      if (
        (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
        resolved.origin === base.origin
      ) {
        resolved.hash = '';
        const clean = resolved.toString();
        if (clean !== base.toString()) {
          internalLinkSet.add(clean);
        }
      }
    } catch {
      // Skip malformed hrefs.
    }
  });

  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const wordCount = bodyText ? bodyText.split(' ').filter(Boolean).length : 0;

  return {
    title,
    titleLength: title.length,
    metaDescription,
    metaDescriptionLength: metaDescription.length,
    htmlLang,
    h1Count: headingCounts.h1,
    headingCounts,
    totalImages: imgs.length,
    imagesMissingAlt,
    structuredData: {
      found: schemaTypes.size > 0,
      types: [...schemaTypes].slice(0, 10),
    },
    internalLinks: [...internalLinkSet],
    wordCount,
  };
};

const fetchOptionalPageSpeed = async (url, { apiKey = env.pagespeedApiKey, httpClient = axios } = {}) => {
  if (!apiKey) {
    return {
      available: false,
      skippedReason: 'PAGESPEED_API_KEY not configured',
      performanceScore: null,
      lcpMs: null,
      cls: null,
      inpMs: null,
    };
  }

  try {
    const response = await httpClient.get(
      'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
      {
        params: { url, key: apiKey, strategy: 'mobile', category: 'performance' },
        timeout: 15_000,
      }
    );
    const lighthouse = response?.data?.lighthouseResult;
    const rawScore = lighthouse?.categories?.performance?.score;
    const audits = lighthouse?.audits || {};
    return {
      available: true,
      skippedReason: null,
      performanceScore: Number.isFinite(rawScore) ? Math.round(rawScore * 100) : null,
      lcpMs: audits['largest-contentful-paint']?.numericValue ?? null,
      cls: audits['cumulative-layout-shift']?.numericValue ?? null,
      inpMs: audits['interaction-to-next-paint']?.numericValue ?? null,
    };
  } catch {
    return {
      available: false,
      skippedReason: 'PageSpeed Insights request failed',
      performanceScore: null,
      lcpMs: null,
      cls: null,
      inpMs: null,
    };
  }
};

// Executes the full website audit crawl (robots.txt + homepage + up to 5 internal pages).
export const runWebsiteAudit = async (website, options = {}) => {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn || ssrfSafeFetch;
  const targetUrl = website.normalizedUrl || website.url;
  const origin = new URL(targetUrl).origin;

  // 1. Fetch robots.txt first and respect crawling directives.
  let robotsRules = { specific: [], wildcard: [] };
  let robotsFound = false;
  try {
    const robotsRes = await fetchFn(`${origin}/robots.txt`, {
      method: 'GET',
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: 256 * 1024,
      userAgent: FLOWPILOT_USER_AGENT,
      lookup: options.lookup,
      httpClient: options.httpClient,
    });
    if (robotsRes.statusCode >= 200 && robotsRes.statusCode < 300 && robotsRes.data) {
      robotsFound = true;
      robotsRules = parseRobotsTxt(robotsRes.data, FLOWPILOT_USER_AGENT);
    }
  } catch {
    // Missing/unreachable robots.txt should not crash the audit.
  }

  const targetPathname = new URL(targetUrl).pathname || '/';
  const allowsHomepage = isPathAllowedByRobots(robotsRules, targetPathname);
  if (!allowsHomepage) {
    throw new ApiError(
      403,
      'Website robots.txt disallows crawling the homepage',
      'ROBOTS_DISALLOWED'
    );
  }

  // 2. Fetch homepage with strict timeout, size cap, and SSRF protection.
  const homeRes = await fetchFn(targetUrl, {
    method: 'GET',
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBytes: MAX_HTML_BYTES,
    userAgent: FLOWPILOT_USER_AGENT,
    lookup: options.lookup,
    httpClient: options.httpClient,
  });

  if (homeRes.statusCode === 403 || homeRes.statusCode === 406) {
    throw new ApiError(
      homeRes.statusCode,
      `Crawler blocked by target website (HTTP ${homeRes.statusCode})`,
      'CRAWLER_BLOCKED'
    );
  }

  const signals = extractPageSignals(homeRes.data, homeRes.url);
  const resHeaders = homeRes.headers || {};
  const securityHeaders = {
    hsts: Boolean(resHeaders['strict-transport-security']),
    xContentTypeOptions: Boolean(resHeaders['x-content-type-options']),
    csp: Boolean(resHeaders['content-security-policy']),
    xFrameOptions: Boolean(resHeaders['x-frame-options']),
  };

  // 3. Check sitemap.xml.
  let sitemapFound = false;
  let sitemapUrlCount = 0;
  try {
    const sitemapRes = await fetchFn(`${origin}/sitemap.xml`, {
      method: 'GET',
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: 512 * 1024,
      userAgent: FLOWPILOT_USER_AGENT,
      lookup: options.lookup,
      httpClient: options.httpClient,
    });
    if (sitemapRes.statusCode >= 200 && sitemapRes.statusCode < 300 && sitemapRes.data) {
      sitemapFound = true;
      const matches = sitemapRes.data.match(/<loc>/gi);
      sitemapUrlCount = matches ? matches.length : 0;
    }
  } catch {
    // Missing sitemap is reported in issues, not fatal.
  }

  // 4. Crawl up to 5 allowed same-origin internal pages.
  const crawledPages = [
    {
      url: homeRes.url,
      statusCode: homeRes.statusCode,
      responseTimeMs: homeRes.responseTimeMs,
      pageSizeBytes: homeRes.pageSizeBytes,
      title: signals.title,
      h1Count: signals.h1Count,
      imagesMissingAlt: signals.imagesMissingAlt,
    },
  ];

  const internalCandidates = signals.internalLinks
    .filter((link) => {
      try {
        return isPathAllowedByRobots(robotsRules, new URL(link).pathname || '/');
      } catch {
        return false;
      }
    })
    .slice(0, MAX_INTERNAL_PAGES);

  for (const pageUrl of internalCandidates) {
    try {
      const pageRes = await fetchFn(pageUrl, {
        method: 'GET',
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_HTML_BYTES,
        userAgent: FLOWPILOT_USER_AGENT,
        lookup: options.lookup,
        httpClient: options.httpClient,
      });
      const pageSignals = extractPageSignals(pageRes.data, pageRes.url);
      crawledPages.push({
        url: pageRes.url,
        statusCode: pageRes.statusCode,
        responseTimeMs: pageRes.responseTimeMs,
        pageSizeBytes: pageRes.pageSizeBytes,
        title: pageSignals.title,
        h1Count: pageSignals.h1Count,
        imagesMissingAlt: pageSignals.imagesMissingAlt,
      });
    } catch {
      crawledPages.push({ url: pageUrl, statusCode: null, error: 'Failed to fetch page' });
    }
  }

  // 5. Optional PageSpeed Insights (gracefully skipped when PAGESPEED_API_KEY is unset).
  const pageSpeed = await fetchOptionalPageSpeed(homeRes.url, {
    apiKey: options.pagespeedApiKey !== undefined ? options.pagespeedApiKey : env.pagespeedApiKey,
    httpClient: options.httpClient,
  });

  const checks = {
    url: homeRes.url,
    isHttps: homeRes.url.startsWith('https://'),
    statusCode: homeRes.statusCode,
    responseTimeMs: homeRes.responseTimeMs,
    pageSizeBytes: homeRes.pageSizeBytes,
    redirects: homeRes.redirects || 0,
    title: signals.title,
    titleLength: signals.titleLength,
    metaDescription: signals.metaDescription,
    metaDescriptionLength: signals.metaDescriptionLength,
    htmlLang: signals.htmlLang,
    h1Count: signals.h1Count,
    headingCounts: signals.headingCounts,
    totalImages: signals.totalImages,
    imagesMissingAlt: signals.imagesMissingAlt,
    wordCount: signals.wordCount,
    internalLinksCount: signals.internalLinks.length,
    internalLinksSample: signals.internalLinks.slice(0, MAX_SAMPLE_LINKS),
    securityHeaders,
    robotsTxt: {
      found: robotsFound,
      allowsCrawling: allowsHomepage,
    },
    sitemapXml: {
      found: sitemapFound,
      urlCount: sitemapUrlCount,
    },
    structuredData: signals.structuredData,
    pages: crawledPages,
    pageSpeed,
  };

  const { overallScore, categoryScores, issues } = computeAuditScores(checks);
  const durationMs = Math.max(0, Date.now() - startedAt);

  return {
    overallScore,
    categoryScores,
    issues,
    checks,
    pagesScanned: crawledPages.length,
    durationMs,
  };
};

export const toPublicAuditRun = (doc) => ({
  id: doc._id.toString(),
  website: doc.website.toString(),
  user: doc.user.toString(),
  status: doc.status,
  trigger: doc.trigger,
  priority: doc.priority,
  idempotencyKey: doc.idempotencyKey,
  attempt: doc.attempt,
  maxAttempts: doc.maxAttempts,
  nextRetryAt: doc.nextRetryAt ?? null,
  errorReason: doc.errorReason ?? null,
  durationMs: doc.durationMs ?? null,
  pagesScanned: doc.pagesScanned ?? 0,
  overallScore: doc.overallScore ?? null,
  categoryScores: doc.categoryScores || null,
  issues: Array.isArray(doc.issues) ? doc.issues : [],
  checks: doc.checks ?? null,
  aiSuggestions: doc.aiSuggestions ?? null,
  aiStatus: doc.aiStatus,
  aiError: doc.aiError ?? null,
  startedAt: doc.startedAt ?? null,
  completedAt: doc.completedAt ?? null,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

// Creates an idempotent queued AuditRun record (never crawls inside HTTP request handlers).
export const enqueueAuditRun = async (
  userId,
  website,
  { trigger = 'manual', idempotencyKey = null, now = new Date() } = {}
) => {
  const { planId, planConfig } = await resolveEffectiveAccess(userId, { now });
  const priority = planConfig.queuePriority;
  const aiStatus = planConfig.aiSuggestions ? 'pending' : 'skipped_plan';

  const scheduleMinutes = SCHEDULE_MINUTES[website.schedule] || 1440;
  const key =
    idempotencyKey ||
    (trigger === 'scheduled'
      ? `${website.id || website._id}:${Math.floor(now.getTime() / (scheduleMinutes * 60_000))}`
      : `manual:${website.id || website._id}:${Math.floor(now.getTime() / 60_000)}`);

  try {
    const run = await AuditRun.create({
      website: website.id || website._id,
      user: userId,
      status: 'queued',
      trigger,
      priority,
      idempotencyKey: key,
      attempt: 0,
      maxAttempts: 3,
      aiStatus,
    });
    return { run: toPublicAuditRun(run), created: true, planId };
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await AuditRun.findOne({ idempotencyKey: key }).lean();
      if (existing) {
        return { run: toPublicAuditRun(existing), created: false, planId };
      }
    }
    throw error;
  }
};

// Claims and executes a single queued AuditRun with retry backoff and optional AI suggestions.
export const executeAuditRun = async (auditRunId, options = {}) => {
  const now = options.now || new Date();

  const claimed = await AuditRun.findOneAndUpdate(
    {
      _id: auditRunId,
      status: 'queued',
      $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
    },
    {
      $set: { status: 'running', startedAt: now, errorReason: null },
      $inc: { attempt: 1 },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!claimed) {
    return { status: 'skipped', reason: 'not_claimable' };
  }

  const website = await Website.findById(claimed.website).lean();
  if (!website) {
    await AuditRun.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'failed',
          errorReason: 'Website no longer exists',
          completedAt: new Date(),
        },
      }
    );
    return { status: 'failed', reason: 'website_missing' };
  }

  try {
    const result = await runWebsiteAudit(website, options);
    const { planConfig } = await resolveEffectiveAccess(claimed.user, { now: new Date() });

    let aiStatus = 'skipped_plan';
    let aiSuggestions = null;
    let aiError = null;

    if (planConfig.aiSuggestions) {
      try {
        const aiResult = await generateSuggestionsFromAuditReport(
          claimed.user,
          website,
          result,
          { httpClient: options.aiHttpClient, apiKey: options.aiApiKey }
        );
        aiStatus = 'completed';
        aiSuggestions = aiResult;
      } catch (err) {
        aiStatus = 'failed';
        aiError = String(err?.message || 'AI suggestion generation failed').slice(0, 300);
        if (env.nodeEnv !== 'test') {
          console.error(
            `[audit] AI suggestions failed for run ${claimed._id} (${website.url}): ${aiError}`
          );
        }
      }
    }

    const completedAt = new Date();
    await AuditRun.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'completed',
          durationMs: result.durationMs,
          pagesScanned: result.pagesScanned,
          overallScore: result.overallScore,
          categoryScores: result.categoryScores,
          issues: result.issues,
          checks: result.checks,
          aiStatus,
          aiSuggestions,
          aiError,
          nextRetryAt: null,
          completedAt,
        },
      }
    );

    await Website.updateOne(
      { _id: website._id },
      {
        $set: {
          lastAuditAt: completedAt,
          latestScore: result.overallScore,
          latestAuditRunId: claimed._id,
          verificationStatus: 'verified',
        },
      }
    );

    await recordAuditLog({
      actor: claimed.user,
      action: 'audit.completed',
      resourceType: 'website',
      resourceId: website._id.toString(),
      metadata: {
        auditRunId: claimed._id.toString(),
        overallScore: result.overallScore,
        pagesScanned: result.pagesScanned,
        aiStatus,
      },
    });

    return { status: 'completed', auditRunId: claimed._id.toString(), overallScore: result.overallScore };
  } catch (error) {
    const reason = String(error?.message || 'Audit failed unexpectedly').slice(0, 500);
    const shouldRetry = isTransientAuditError(error) && claimed.attempt < claimed.maxAttempts;

    if (shouldRetry) {
      const nextRetryAt = new Date(Date.now() + computeRetryDelayMs(claimed.attempt));
      await AuditRun.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: 'queued',
            nextRetryAt,
            errorReason: `Attempt ${claimed.attempt} failed (retrying): ${reason}`,
          },
        }
      );
      return { status: 'retrying', auditRunId: claimed._id.toString(), nextRetryAt, errorReason: reason };
    }

    await AuditRun.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'failed',
          errorReason: reason,
          nextRetryAt: null,
          completedAt: new Date(),
        },
      }
    );

    await recordAuditLog({
      actor: claimed.user,
      action: 'audit.failed',
      resourceType: 'website',
      resourceId: website._id.toString(),
      status: 'failure',
      metadata: { auditRunId: claimed._id.toString(), attempt: claimed.attempt, reason },
    });

    return { status: 'failed', auditRunId: claimed._id.toString(), errorReason: reason };
  }
};

export const listAuditRunsForWebsite = async (userId, websiteId, { page = 1, limit = 10 } = {}) => {
  if (!mongoose.isValidObjectId(websiteId)) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }
  const owned = await Website.exists({ _id: websiteId, user: userId });
  if (!owned) {
    throw new ApiError(404, 'Website not found', 'WEBSITE_NOT_FOUND');
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const skip = (safePage - 1) * safeLimit;

  const filter = { website: websiteId, user: userId };
  const [docs, total] = await Promise.all([
    AuditRun.find(filter)
      .select('-checks')
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(safeLimit)
      .lean(),
    AuditRun.countDocuments(filter),
  ]);

  return {
    runs: docs.map(toPublicAuditRun),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: total === 0 ? 1 : Math.ceil(total / safeLimit),
    },
  };
};

export const getAuditRunDetail = async (userId, websiteId, runId) => {
  if (!mongoose.isValidObjectId(websiteId) || !mongoose.isValidObjectId(runId)) {
    throw new ApiError(404, 'Audit run not found', 'AUDIT_RUN_NOT_FOUND');
  }
  const doc = await AuditRun.findOne({ _id: runId, website: websiteId, user: userId }).lean();
  if (!doc) {
    throw new ApiError(404, 'Audit run not found', 'AUDIT_RUN_NOT_FOUND');
  }
  return toPublicAuditRun(doc);
};
