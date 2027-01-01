# Security Policy & Practices (`SECURITY.md`)

This document describes the security controls implemented in FlowPilot, known gaps to address before commercial launch, and how to report vulnerabilities.

---

## Reporting a Vulnerability

Do **not** open a public issue containing exploit details or secrets. Report security issues privately to the repository maintainers with affected endpoints, minimal reproduction steps (local/test accounts only), impact, and any suggested fix.

---

## Implemented Security Controls

### 1. Authentication & Session Security
- **Password hashing**: `bcryptjs` with salt rounds `12` via Mongoose `pre('save')` hook; `password` uses `select: false` and is stripped in `toJSON`.
- **Distinct strong secrets**: `server/src/config/env.js` refuses to boot unless `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are each at least `32` bytes and strictly different.
- **Algorithm pinning**: Both access (`authMiddleware.js`) and refresh (`authService.js`) JWT verification explicitly pin `{ algorithms: ['HS256'] }`.
- **HTTP-only cookies**: `accessToken` (`path: '/'`) and `refreshToken` (`path: '/api/auth'`) use `httpOnly: true`, `secure: true` in production, and `sameSite: 'none'` (prod) / `'lax'` (dev/test). Cleared with matching flags on logout, refresh error, and password reset.
- **Refresh-token rotation & replay detection**: Only SHA-256 hashes persist in MongoDB (`RefreshToken`). Atomic compare-and-swap rotates tokens; replay outside an in-flight concurrent overlap revokes the user's active refresh tokens.
- **Account disabling**: Inactive users (`isActive: false`) receive `403 ACCOUNT_DISABLED` at login, refresh, and every protected request.
- **Password reset**: 32-byte random hex token stored solely as a SHA-256 hash with `15m` expiry, single-use atomic consumption, generic non-enumerating `/forgot-password` response, full refresh-token revocation, and auth cookie clearing on reset. Reset links are never logged in production.

### 2. Authorization & Data Isolation
- **Strict RBAC**: `authorize('admin')` protects all 9 `/api/admin/*` endpoints on the backend (`403` for regular users, `401` when unauthenticated). Admins cannot disable their own account.
- **Registration role protection**: `User.role` defaults to `'user'` and is stripped by Zod on registration.
- **Ownership enforcement**: Website CRUD, audit run history/details, AI suggestions, and user audit logs strictly filter by authenticated owner (`user: req.user._id` / `actor: req.user._id`). Invalid IDs, missing docs, and foreign records return uniform `404`.
- **Free-plan AI enforcement (server-side)**: `aiSuggestionService.js` strictly blocks Free plan users with `403 AI_NOT_AVAILABLE_ON_PLAN`, and background audits set `aiStatus: 'skipped_plan'` so UI bypasses cannot access paid features.
- **Plan limit enforcement (server-side)**: Website limits (`1` / `10` / Unlimited) use a per-user lease lock counting live documents; audit schedules (`daily` / `hourly` / `every_15m`) are validated server-side and clamped automatically on downgrade.

### 3. Input Validation, Headers & Secret Hygiene
- **Security headers**: `helmet()` enabled; `x-powered-by` disabled.
- **CORS allowlist**: Exact origins parsed from `CLIENT_URL` (`env.corsOrigins`) with `credentials: true`; wildcards (`*`), paths, and non-HTTPS/localhost origins are rejected in production.
- **Request limits**: `express.json({ limit: '10kb' })`; raw webhook route mounted earlier with `express.raw({ type: 'application/json', limit: '100kb' })`.
- **Strict Zod schemas**: `z.strictObject` rejects unexpected/forged fields on website, subscription, and payment payloads.
- **Error hygiene**: Centralized `errorHandler` hides stack traces and internal error strings on unknown `500` responses.
- **Audit log sanitization**: `sanitizeMetadata` recursively redacts keys containing `password`, `token`, `secret`, `cookie`, `authorization`, `signature`, `apikey`, `card`, or `cvv`.
- **Secrets management**: `.gitignore` excludes `.env`, `.env.*` (except `.env.example`), `.vercel/`, `node_modules/`, and `dist/`. Render uses `sync: false` for all secrets. No card numbers, CVVs, or payment secrets are stored in MongoDB.

### 4. SSRF Protection, DNS/IP Pinning & Crawler Safety (`urlSafety.js`, `auditService.js`)
- **Scheme & host validation**: Allows only `http:`/`https:`, rejects embedded credentials, control chars, `localhost`, internal suffixes (`.local`, `.internal`, `.localhost`, `.lan`, `.svc`, `.cluster`, `.docker`, etc.), unqualified hostnames, and numeric TLDs.
- **CIDR blocklist & unwrapping**: Blocks loopback, RFC1918 private, link-local/cloud metadata (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), multicast, reserved, and IPv6 unique local (`fc00::/7`) ranges, unwrapping IPv4-mapped (`::ffff:`), NAT64 (`64:ff9b::`), and 6to4 (`2002::`) prefixes.
- **DNS validation & IP pinning**: Resolves all records (`all: true`, `5s` timeout), fails closed if *any* record is non-public, and pins connections to the validated IP via custom HTTP/HTTPS agents (`createPinnedAgents`) to prevent DNS-rebinding TOCTOU.
- **Redirect, timeout & body caps**: Manual redirect loop capped at `5` hops (re-running SSRF/DNS validation on every hop), `8s` reachability probe timeout, `10s` per-page crawler timeout, `2 MB` max HTML body size (`64 KB`/`256 KB` for reachability probes), and explicit `FlowPilotBot/1.0` User-Agent.
- **`robots.txt` compliance**: Parses and honors `Allow` / `Disallow` rules for `FlowPilotBot` and `*` before crawling up to `5` same-origin internal pages.

### 5. Payment & Webhook Integrity (`paymentService.js`)
- **Test Mode guard**: Order creation rejects non-`rzp_test_*` keys (`503 PAYMENT_TEST_MODE_ONLY`).
- **HMAC-SHA256 verification**: Both checkout callbacks (`/api/payments/verify`) and raw-body webhooks (`/api/payments/webhook`) verify signatures with `crypto.timingSafeEqual`.
- **Idempotency & single-activation**: `WebhookEvent.eventId` unique index deduplicates retries; atomic status transition guarantees concurrent verify + webhook deliveries activate a subscription at most once.

### 6. AI Provider Security (`aiSuggestionService.js`)
- API keys (`AI_API_KEY` / `OPENAI_API_KEY`) stay strictly server-side.
- Prompts contain only verified website metadata / structured JSON audit reports — **never raw HTML** and **never user PII** (no name, email, password, or tokens).
- Structured AI responses are validated with Zod before persistence; provider errors/timeouts are sanitized.

### 7. Rate Limiting & Environment Guards
- `POST /api/auth/forgot-password`: `10` requests / `15` min per IP.
- `POST /api/websites/:id/suggestions`: `10` requests / `15` min per user.
- `trust proxy` is pinned to `1` (Render's single proxy hop), never permissive `true`.
- `POST /api/subscriptions/upgrade` (dev simulation) is blocked in production (`403 UPGRADE_SIMULATION_DISABLED`) at both middleware and service layers.
- `ENABLE_CRON_JOBS` defaults to `false` and is forced off when `NODE_ENV === 'test'`.

---

## Known Security Gaps & Hardening Roadmap

1. **Broader rate limiting**: `/login`, `/register`, `/refresh`, `/reset-password/:token`, and `POST /api/websites/:id/audits` do not yet have dedicated rate limiters, and the existing limiters use an in-memory store (per-instance, resets on restart). Add auth/audit limiters and migrate to a Redis-backed store when scaling horizontally.
2. **CSRF `Origin` / `Sec-Fetch-Site` check on cookie POST endpoints**: Data-mutating routes using JSON bodies + `z.strictObject` are protected from simple HTML form posts, but bodyless endpoints (`POST /api/auth/logout`, `POST /api/auth/refresh`) remain reachable via low-impact cross-site simple POSTs when `SameSite=None` cookies are used. Adding strict `Origin` validation for cookie-authenticated state-changing requests is recommended as a defense-in-depth hardening step.
3. **Third-party cookie partitioning (`*.vercel.app` ↔ `*.onrender.com`)**: Safari (ITP) and Firefox (ETP Strict) block/partition cross-site cookies on default hosting domains. Moving frontend and API to same-parent custom subdomains (e.g., `app.yourdomain.com` / `api.yourdomain.com`) resolves this cleanly.
4. **Production email delivery**: `emailService.js` has no SMTP/transactional email provider yet; password reset emails are intentionally no-ops in production.
5. **Razorpay Live Mode**: Intentionally gated off until merchant approval, live webhook verification, and final public pricing are confirmed.
6. **Per-device refresh-token family ID**: Replay detection currently revokes all active refresh tokens for a user rather than only the compromised device family.
