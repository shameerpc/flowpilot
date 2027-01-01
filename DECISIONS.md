# Architecture & Technical Decisions (`DECISIONS.md`)

This document records the architecture, engineering trade-offs, security controls, scoring logic, downgrade behavior, and scaling roadmap for FlowPilot. Every section reflects the actual implemented codebase.

---

## 1. Built vs Skipped (and why)

| Capability | Status | Notes / Why |
|---|---|---|
| Email/password auth, bcrypt (`12` rounds), JWT access/refresh rotation, replay revocation | **Built** | Full `httpOnly` cookie + Bearer fallback, atomic CAS rotation (`RefreshToken`). |
| Forgot / reset password (time-limited single-use SHA-256 token) | **Built (email mocked)** | Token lifecycle, rate limit, cookie clearing, and session revocation are real; `emailService.js` logs reset links in dev and is a no-op in prod until an SMTP provider (Resend/SES) is attached. |
| Role-based Admin Dashboard (`/admin` + 9 `/api/admin/*` endpoints) | **Built** | `authorize('admin')` server-side RBAC, user disable (self-disable blocked), websites, subscriptions, payments, audit logs, cron `JobLock` view. |
| Plan entitlements & server-side enforcement (`free` / `pro` / `business`) | **Built** | `plans.js`: Free (`1` site, Daily, no AI), Pro (`10` sites, Hourly, AI), Business (Unlimited, Every 15m, AI + priority queue). |
| Razorpay Test Mode checkout & Mock Billing fallback | **Built (mock active on demo)** | Full Razorpay `rzp_test_*` + HMAC-SHA256 `timingSafeEqual` + raw-body webhook handler (`WebhookEvent.eventId` dedupe) is built & tested. `BILLING_PROVIDER=mock` (or unset Razorpay keys) routes through a simulated checkout modal reusing the exact same `WebhookEvent` + `finalizePaidPaymentAndActivate` state-sync path. |
| Live URL reachability & SSRF-safe crawler (`axios` + `cheerio`) | **Built** | DNS/IP pinning, redirect cap (`5`), timeout (`8s`/`10s`), body cap (`2 MB`), `robots.txt` compliance, homepage + up to 5 internal pages. |
| Google PageSpeed Insights integration | **Optional / graceful skip** | Calls PSI when `PAGESPEED_API_KEY` is set and blends 50/50 into `performance`; skips cleanly with a status flag otherwise (no key needed for reviewers). |
| Deterministic 0–100 audit scoring & JSON report storage | **Built** | Stored in `AuditRun` (`overallScore`, `categoryScores`, `issues[]`, `checks`). No raw HTML persisted. |
| Background audit worker (`node-cron` + MongoDB `JobLock`) | **Built** | Off by default (`ENABLE_CRON_JOBS=true` to enable, always off in `test`), priority ordering (`priority: -1`), exponential backoff (`1m`, `5m`, `15m`). |
| Report-based AI suggestions (Free plan blocked server-side) | **Built** | OpenAI-compatible (`openrouter`, `gemini`, `groq`, `openai`). Sends structured JSON report (never raw HTML). Free returns `403 AI_NOT_AVAILABLE_ON_PLAN` / `aiStatus: 'skipped_plan'`. |
| Append-only Audit Logs with secret redaction | **Built** | `AuditLog` (`updatedAt: false`) + recursive key sanitization. |
| GitHub Actions CI | **Built** | `.github/workflows/ci.yml` (client lint/build + server tests against MongoDB 8). |
| Playwright / headless browser rendering | **Skipped** | Avoids heavy Chromium memory footprint on Render free/starter instances. `axios` + `cheerio` handles static/SSR HTML reliably; SPA client-only pages are a documented limitation. |
| Profile editing & multi-seat teams | **Skipped** | Out of assessment scope; profile view is read-only. |
| Frontend unit/E2E test suite | **Skipped** | Prioritized comprehensive backend integration tests (107 tests) + Oxlint + Vite build verification within timeline. |

---

## 2. Top 3 Hardest Trade-Offs

### Trade-Off 1: MongoDB `JobLock` + `node-cron` vs. Redis + BullMQ
- **Decision**: Use `node-cron` inside the Express process coordinated by atomic MongoDB lease locks (`JobLock` + `AuditRun` queue collection) instead of deploying Redis + BullMQ workers.
- **Why**: Zero extra paid infrastructure on Render/Atlas, works identically on standalone MongoDB without replica-set transactions, and stays simple for reviewers to run locally with a single MongoDB container.
- **Downside**: Couples background CPU/network I/O to the API process and polls MongoDB every minute (`* * * * *`). Not suitable for thousands of concurrent crawls without moving to a dedicated worker pool (see Section 7).

### Trade-Off 2: Cross-Origin `httpOnly` Cookies vs. `localStorage` Bearer JWT
- **Decision**: Store JWT access/refresh tokens in `httpOnly` cookies (`SameSite=None; Secure` in production, `refreshToken` scoped to `/api/auth`) instead of saving tokens in `localStorage`.
- **Why**: Eliminates XSS token exfiltration directly from JavaScript and supports scoped refresh cookies.
- **Downside**: Default `*.vercel.app` ↔ `*.onrender.com` deployments sit on different registrable domains, so Safari (ITP) and Firefox (ETP Strict) treat cookies as third-party and may drop them. Proper production fix is placing frontend and API on same-parent custom subdomains (`app.yourdomain.com` / `api.yourdomain.com`).

### Trade-Off 3: Razorpay Test Mode Order Verification vs. Full Recurring Billing Engine
- **Decision**: Implement full server-side order creation, HMAC-SHA256 `timingSafeEqual` verification, raw-body webhooks, idempotency, and downgrade/lifecycle handling using Razorpay Test Mode (`rzp_test_*`) one-time orders + webhook-driven subscription events (`subscription.charged`, `subscription.updated`, `subscription.cancelled`, `subscription.halted`), rather than managing live autopay mandates.
- **Why**: Proves cryptographic payment integrity, webhook deduplication, and atomic single-activation without requiring real merchant KYC, live cards, or risky billing charges.
- **Downside**: Automatic card re-billing/dunning emails and invoice PDFs are deferred until Live Mode approval.

---

## 3. How Idempotency, Token Rotation & Webhook Sync Work

### A. Background Job & Audit Run Idempotency (`JobLock` + `AuditRun.idempotencyKey`)
- **Cron lease (`JobLock`)**: Before any job executes, `acquireJobLock()` runs an atomic `findOneAndUpdate` requiring `lockUntil === null || lockUntil <= now`, writing a unique UUID `lockToken` and future `lockUntil` lease. Two instances or overlapping ticks cannot both win the lock. `releaseJobLock()` filters by `{ jobName, lockToken }` so a slow crashed worker cannot clobber a newer holder's lock.
- **Audit run deduplication (`AuditRun.idempotencyKey`)**: Scheduled runs compute a deterministic window key:
  `"<websiteId>:<floor(nowMs / (scheduleMinutes * 60000))>"` (manual runs use `"manual:<websiteId>:<minuteBucket>"`).
  A unique index on `idempotencyKey` ensures duplicate ticks or crashes never insert duplicate `AuditRun` documents (`11000` returns the existing run with `created: false`).
- **Execution claim & retries**: `executeAuditRun()` atomically claims `{ _id, status: 'queued', nextRetryAt <= now }` → `status: 'running'` while incrementing `attempt`. Transient network/timeout/`429`/`5xx` failures reset `status: 'queued'` with exponential backoff (`1m`, `5m`, `15m`, max `3` attempts).

### B. Refresh Token Rotation & Replay Detection (`RefreshToken`)
- Raw refresh JWTs are **never** stored; MongoDB holds only SHA-256 `tokenHash` with a TTL index on `expiresAt`.
- On `POST /api/auth/refresh`, an atomic compare-and-swap transitions `isRevoked: false` → `true` and stores `replacedByTokenHash` before inserting the successor token hash.
- If a second request presents an already-revoked token outside a brief concurrent in-flight overlap, the server treats it as a **replay attack** and revokes all active refresh tokens for that user.

### C. Payment & Webhook Sync (`Payment` + `WebhookEvent.eventId`)
- `POST /api/payments/webhook` mounts `express.raw({ type: 'application/json', limit: '100kb' })` **before** `express.json()` so HMAC-SHA256 verification runs against the exact raw bytes using `crypto.timingSafeEqual`.
- Before mutating state, `WebhookEvent.create({ eventId })` inserts into a uniquely indexed collection (using Razorpay's event header, falling back to SHA-256 of the raw body). Duplicate deliveries hit `11000` and return `{ received: true, duplicate: true }`.
- Both `/api/payments/verify` and webhook capture call the same atomic `finalizePaidPaymentAndActivate()` helper, transitioning `Payment.status` to `'paid'` at most once so simultaneous frontend callback + webhook delivery never double-extend a subscription.

---

## 4. Audit Scoring Logic (0–100)

Implemented deterministically in `server/src/services/auditService.js` (`computeAuditScores`). Each category starts at `100`, applies deductions from verified crawl metrics, and clamps to `[0, 100]`.

**Overall Score Formula:**

```text
overallScore = clamp(
  seo * 0.25 +
  performance * 0.20 +
  security * 0.20 +
  accessibility * 0.20 +
  content * 0.15
)
```

| Category (Weight) | Condition | Deduction | Issue Code |
|---|---|---:|---|
| **Security (20%)** | Not HTTPS | `-40` | `NO_HTTPS` |
| | HTTPS without `Strict-Transport-Security` | `-15` | `MISSING_HSTS` |
| | Missing `X-Content-Type-Options` | `-10` | `MISSING_X_CONTENT_TYPE_OPTIONS` |
| | Missing `Content-Security-Policy` | `-10` | `MISSING_CSP` |
| **SEO (25%)** | Missing `<title>` | `-25` | `MISSING_TITLE` |
| | `<title>` `< 20` or `> 65` chars | `-8` | `TITLE_LENGTH` |
| | Missing meta description | `-20` | `MISSING_META_DESCRIPTION` |
| | Meta description `< 50` or `> 165` chars | `-6` | `META_DESCRIPTION_LENGTH` |
| | Missing `/robots.txt` | `-10` | `MISSING_ROBOTS_TXT` |
| | Missing `/sitemap.xml` | `-12` | `MISSING_SITEMAP` |
| | No JSON-LD `schema.org` markup | `-10` | `MISSING_STRUCTURED_DATA` |
| **Performance (20%)** | Homepage HTTP status `>= 400` | `-40` | `HTTP_ERROR_STATUS` |
| | Response time `> 2500ms` (else `> 1000ms`) | `-30` (or `-15`) | `SLOW_RESPONSE` / `MODERATE_RESPONSE_TIME` |
| | HTML size `> 500 KB` (else `> 200 KB`) | `-20` (or `-8`) | `LARGE_HTML_DOCUMENT` / `HEAVY_HTML_DOCUMENT` |
| | Optional PageSpeed Insights available | 50/50 blend with PSI score | — |
| **Accessibility (20%)** | Missing `<html lang="...">` | `-15` | `MISSING_HTML_LANG` |
| | Images missing `alt` | proportional up to `-40` (`round(ratio * 40)`) | `IMAGES_MISSING_ALT` |
| | `0` `<h1>` elements (else `> 1`) | `-15` (or `-8`) | `MISSING_H1` / `MULTIPLE_H1` |
| **Content (15%)** | Word count `< 50` (else `< 150`) | `-25` (or `-10`) | `THIN_CONTENT` / `LIGHT_CONTENT` |
| | Zero same-origin internal links | `-15` | `NO_INTERNAL_LINKS` |
| | Missing `<h1>` | `-15` | *(covered by `MISSING_H1`)* |

---

## 5. Downgrade Behavior (Example: Business with 40 Websites → Free)

Implemented centrally in `applyPlanDowngradePolicies(userId, targetPlanId)` (`server/src/services/subscriptionService.js`), triggered automatically on lazy expiry, plan upgrades/downgrades, and webhook cancellation/downgrade events:

1. **No data is deleted**: All 40 websites and their audit histories remain intact.
2. **Oldest `N` stay active**: Sorted by `{ createdAt: 1, _id: 1 }`, the oldest `1` website (Free limit) keeps `isPausedByPlan: false`; the remaining `39` are marked `isPausedByPlan: true`.
3. **Scheduled audits stop on paused sites**: `dispatchScheduledAuditsJob` filters `{ status: 'active', isPausedByPlan: { $ne: true } }`. The UI displays a clear `Paused by plan` badge and disables the status toggle on paused sites.
4. **Schedules clamp down**: Every website on `hourly` or `every_15m` is clamped to `daily` (Free's shortest allowed interval). For Business → Pro, `every_15m` clamps to `hourly`.
5. **New website creation blocked**: `checkWebsiteLimit` compares real `Website.countDocuments({ user })` (`40`) against `maxWebsites` (`1`) and returns `403 WEBSITE_LIMIT_EXCEEDED`.
6. **AI suggestions blocked**: Server returns `403 AI_NOT_AVAILABLE_ON_PLAN`, and audits store `aiStatus: 'skipped_plan'`.
7. **Re-upgrading restores access**: Moving back to Business (`maxWebsites: null`) sets `isPausedByPlan: false` on all paused sites immediately.

---

## 6. Stack Changes & Mocked / Optional Services

- **Stack**: Standard MERN (MongoDB/Mongoose 9, Express 5, React 19, Vite 8, Node 20+). Tailwind CSS 4 for styling, Zod 4 for strict request validation, Oxlint for fast static checks.
- **Email delivery (`server/src/services/emailService.js`)**: *Mocked in dev / no-op in prod*. Prints password reset URLs to the console in non-production and suppresses logging in production until SMTP (e.g., Resend / Postmark / SES) is wired.
- **Google PageSpeed Insights (`PAGESPEED_API_KEY`)**: *Optional*. Gracefully skipped with `pageSpeed: { available: false, skippedReason }` when unset so reviewers need no Google Cloud key.
- **AI provider (`AI_PROVIDER`, `AI_API_KEY`)**: *Gracefully optional*. Supports free-tier OpenAI-compatible providers (`openrouter`, `gemini`, `groq`) plus `openai`. Returns `503` (or `aiStatus: 'failed'` on background runs) without crashing if no key is configured.
- **Billing (`BILLING_PROVIDER=mock | razorpay`)**: Full **Razorpay Test Mode** (`rzp_test_*`) order creation, HMAC-SHA256 verification, and raw-body webhook handling are implemented and tested. Because Razorpay account onboarding/KYC friction can block Test Mode keys during evaluation, the demo deployment enables **`BILLING_PROVIDER=mock`** (also used automatically when `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are both unset). Mock checkout creates real `Payment` docs (`provider: 'mock'`) and runs the **exact same `WebhookEvent` deduplication + `finalizePaidPaymentAndActivate` state-sync path** (including downgrade pause/schedule-clamp logic), with `Pay (Test Mode)`, `Simulate Failure`, and `Cancel` buttons. Setting `BILLING_PROVIDER=razorpay` + valid `rzp_test_*` keys switches back to real Razorpay Checkout with zero code changes, and `POST /api/payments/mock-confirm` is strictly rejected (`403 MOCK_BILLING_DISABLED`) while Razorpay is active.

---

## 7. Scaling to 10,000 Users & First Bottleneck

**Realistic first bottleneck**: **In-process `node-cron` crawling + outbound network I/O on a single Render API instance**, followed closely by **MongoDB write contention / storage growth on `AuditRun`**.

Suppose 10k users own an average of 3 websites each (30,000 sites), with 10% on Hourly/15-min schedules (~3,000–6,000 audits/hour):
- Running `axios` + `cheerio` crawls (up to 6 pages × 10s timeout per site) inside the Express web process spikes event-loop latency and memory, starving login/API requests.
- `MAX_DUE_SITES_PER_TICK = 25` and `MAX_RUNS_PROCESSED_PER_TICK = 10` per minute caps throughput at `600` audits/hour per tick.

**Concrete migration path:**
1. **Extract a dedicated worker fleet with BullMQ + Redis**: Replace the MongoDB polling loop in `cronJobs.js` with separate queues (`audits-priority` for Business, `audits-default` for Pro/Free) so API containers stay stateless and latency-predictable.
2. **Enforce per-domain rate limiting & concurrency caps**: Prevent overwhelming a single target host while scaling total outbound concurrency horizontally across worker pods.
3. **Add `AuditRun` retention / TTL & hot/cold split**: Store compact summaries on `Website` and archive full `checks` JSON payloads older than 90 days to object storage (S3/R2) or a capped TTL collection; serve dashboard reads from indexed fields / secondary read replicas.
4. **Distributed rate limiting**: Move `express-rate-limit` from in-memory store to Redis when running multiple API replicas.
5. **Same-parent custom domains + CDN**: Move Vercel (`app.yourdomain.com`) and Render (`api.yourdomain.com`) under one parent domain to eliminate third-party cookie partitioning issues and cache static assets at the edge.

---

## Architecture Decision Records (ADRs)

### ADR-001: Separate SPA Frontend (Vercel) and Stateless REST API (Render)
Maintain a two-app repo (`client/` Vite 8 on Vercel, `server/` Express 5 on Render via `render.yaml`) with SPA fallback rewrites in `client/vercel.json`.

### ADR-002: HTTP-Only Access & Refresh Cookies with Bearer Fallback
`accessToken` (`path: '/'`) and `refreshToken` (`path: '/api/auth'`) use `httpOnly: true`, `secure: env.isProduction`, `sameSite: env.isProduction ? 'none' : 'lax'`. `authenticate` checks `Authorization: Bearer` first, then `req.cookies.accessToken`, pinning `{ algorithms: ['HS256'] }`.

### ADR-003: Hashed Refresh Tokens with Atomic Rotation & Replay Detection
SHA-256 `tokenHash` only in `RefreshToken` with TTL cleanup; atomic CAS rotation prevents race losses on standalone MongoDB; genuine replay revokes active refresh tokens for the user.

### ADR-004: Single-Flight Axios Refresh Interceptor
`client/src/services/api.js` shares one `refreshPromise` across concurrent `401` responses, retrying each non-auth request once (`_retry = true`) and clearing local session only on explicit `401`/`403` from refresh or `ACCOUNT_DISABLED`.

### ADR-005: Fail-Fast Environment Validation
`server/src/config/env.js` validates required vars, JWT secret byte length (`>= 32`) & distinctness, duration formats, `PORT`, and production `CLIENT_URL` origins before booting.

### ADR-006: Strict Zod Validation & Strip-by-Default Input Handling
Auth schemas strip unexpected fields (blocking `role: 'admin'` self-assignment); website/subscription/payment schemas use `z.strictObject` to reject forged server-controlled fields.

### ADR-007: Ownership-Scoped Queries & Non-Leaking 404s
All website and audit queries filter by `{ user: req.user._id }` (and `audit-logs` by `{ actor: req.user._id }`). Invalid IDs, missing records, and foreign records uniformly return `404`.

### ADR-008: Server-Side URL Normalization, SSRF Protection & Live Reachability
`server/src/utils/urlSafety.js` blocks non-HTTP(S) schemes, embedded credentials, internal hostnames, private/link-local/CGNAT/reserved IPv4/IPv6 CIDRs (including `::ffff:`, `64:ff9b::`, `2002::`), checks DNS (`all: true`, 5s timeout), pins resolved IPs via custom HTTP/HTTPS agents, caps redirects (`5`), timeouts (`8s`/`10s`), and response sizes, and re-validates every redirect hop.

### ADR-009: Per-User Lease Lock for Website Plan Limits
Short-lived lease fields on each user's `Subscription` document serialize duplicate check + real `Website.countDocuments({ user })` + insert on standalone MongoDB without counter drift.

### ADR-010: Centralized Plan Config, Lazy UTC Resets & Atomic Quotas
All plan limits/pricing live solely in `server/src/config/plans.js`. Monthly audit windows reset lazily in UTC via atomic CAS; quota consumption uses atomic conditional `$inc`.

### ADR-011: Append-Only Audit Logs with Recursive Secret Redaction
`AuditLog` (`updatedAt: false`) written via `recordAuditLog()` strips secrets (`password`, `token`, `secret`, `cookie`, `authorization`, `signature`, `apikey`, `card`, `cvv`) and never breaks primary user actions on write failure.

### ADR-012: Partial-Failure-Tolerant Dashboard & Lean Frontend State
Uses React local state + `AuthContext` with `Promise.allSettled()` so partial API outages show `—` and Retry rather than blank screens or fake zeros.

### ADR-013: Asynchronous Audit Queue (Never Crawl in HTTP Handlers)
`POST /api/websites/:id/audits` strictly validates ownership and enqueues an idempotent `AuditRun` (`202 Accepted`). Actual crawling runs in the background worker (`cronJobs.js`), preventing slow external sites from tying up HTTP threads.

### ADR-014: Structured Report-Only AI Prompts & Free-Plan Block
AI suggestions receive sanitized JSON audit metadata (`categoryScores`, `issues`, `checks`) — never raw HTML and never user PII. `aiSuggestionService.js` strictly enforces `plan !== 'free'` server-side (`403 AI_NOT_AVAILABLE_ON_PLAN`).

### ADR-015: Defense-in-Depth Admin RBAC
All `/api/admin/*` endpoints chain `authenticate` + `authorize('admin')`, never trusting frontend route guards (`RoleRoute`). Admins cannot deactivate their own account, and all admin status changes log to `AuditLog`.
