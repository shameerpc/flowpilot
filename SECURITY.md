# Security Policy & Practices (`SECURITY.md`)

This document describes the security controls currently implemented in FlowPilot, known gaps pending future phases, operational rules for contributors, and how to report vulnerabilities.

---

## Reporting a Vulnerability

If you discover a security issue in FlowPilot, **do not open a public issue** containing exploit details or secrets. Report it privately to the repository maintainers with:

- A description of the vulnerability and affected endpoint/component.
- Minimal reproduction steps (using test/local accounts only).
- Potential impact and any suggested remediation.

---

## Implemented Security Controls

### 1. Authentication & Session Security
- **Password hashing**: `bcryptjs` with salt rounds `12` via Mongoose `pre('save')` hook; `password` has `select: false` and is stripped in `toJSON`.
- **Distinct strong secrets**: `server/src/config/env.js` refuses to boot unless `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` are each at least 32 bytes and strictly different.
- **HTTP-only cookies**: `accessToken` (`path: '/'`) and `refreshToken` (`path: '/api/auth'`) are set with `httpOnly: true`, `secure: true` in production, and `sameSite: 'none'` (production) / `'lax'` (dev/test).
- **Refresh-token storage & rotation**: Only SHA-256 hashes are persisted in MongoDB. Tokens rotate via atomic compare-and-swap. Replay of a revoked token outside an in-flight concurrent rotation overlap revokes the user's active refresh-token family.
- **Account disabling**: Inactive users (`isActive: false`) are rejected with `403 ACCOUNT_DISABLED` at login, refresh, and every protected request.
- **Password reset**: 32-byte random hex token stored solely as a SHA-256 hash with a 15-minute expiry, atomic single-use consumption, generic non-enumerating response on `/forgot-password`, full refresh-token family revocation, and auth cookie clearing on completion. Reset tokens are never logged or exposed in production.

### 2. Authorization & Data Isolation
- **Authentication middleware**: Every `/api/websites`, `/api/subscriptions/me`, `/api/audit-logs`, and `/api/auth/me` route requires a valid access token and active database user record.
- **Ownership enforcement**: Website CRUD queries strictly include `{ user: req.user._id }`. Audit log queries on `GET /api/audit-logs` strictly filter by `{ actor: req.user._id }`.
- **Non-leaking error responses**: Missing records, non-owned website IDs, and malformed ObjectIds all return `404 WEBSITE_NOT_FOUND`.
- **Role protection**: `User.role` defaults to `'user'` and is stripped by Zod validation on registration so callers cannot self-assign `'admin'`.

### 3. Input Validation & Hardening
- **Request size limit**: `express.json({ limit: '10kb' })`.
- **Security headers**: `helmet()` enabled; `x-powered-by` disabled.
- **CORS allowlist**: Restricted to the single configured `CLIENT_URL` origin with `credentials: true`.
- **Strict schemas**: Zod validation runs before controllers on request bodies and query parameters; `z.strictObject` rejects unexpected/forged fields on website and subscription writes.
- **Error hygiene**: Centralized `errorHandler` maps library/database errors cleanly and suppresses stack traces and internal details on `500 INTERNAL_SERVER_ERROR`.
- **Audit log sanitization**: `sanitizeMetadata` strips keys containing `password`, `token`, `secret`, `cookie`, `authorization`, `signature`, `apikey`, `card`, or `cvv` before writing `AuditLog` documents.

### 4. SSRF Protection (`server/src/utils/urlSafety.js`)
- Allows only `http:` and `https:` URLs; rejects embedded credentials and control characters.
- Rejects localhost, internal domain suffixes (`.local`, `.internal`, `.localhost`, `.lan`, `.svc`, `.cluster`, `.docker`, etc.), unqualified hostnames, and numeric TLDs.
- Blocks non-public IPv4/IPv6 CIDR blocks (loopback, RFC1918, link-local/cloud metadata `169.254.0.0/16`, CGNAT `100.64.0.0/10`, multicast, reserved, unique local `fc00::/7`, etc.) and unwraps IPv4-mapped, NAT64, and 6to4 IPv6 transition prefixes.
- Resolves all DNS records (`all: true`, 5s timeout) and rejects if **any** record is non-public or if resolution fails/times out (fail closed).

### 5. Rate Limiting & Environment Guards
- `POST /api/auth/forgot-password` is rate-limited to `10` requests per `15` minutes per IP (`express-rate-limit`, draft-7 headers).
- `POST /api/subscriptions/upgrade` (development simulation) is blocked in production (`403 UPGRADE_SIMULATION_DISABLED`) at both route middleware and service level.

### 6. Secrets & Configuration Hygiene
- `.gitignore` excludes `.env`, `.env.*` (except `.env.example`), `.vercel/`, `node_modules/`, and build artifacts.
- Production secrets are managed via Render/Vercel environment settings (`sync: false` in `render.yaml`), never committed to git.
- Payment card numbers, CVVs, and raw payment secrets are never stored in MongoDB (`Subscription` stores non-sensitive provider reference strings only).

---

## Known Security Gaps & Planned Hardening

These items are documented transparently for ongoing hardening before full commercial launch:

1. **Broader rate limiting**: `/api/auth/forgot-password` (`10` req / `15` min per IP) and `/api/websites/:id/suggestions` (`10` req / `15` min per user) are rate-limited with an in-memory store. Add limits for `/login`, `/register`, `/refresh`, and `/reset-password/:token`, and consider a shared Redis store if running multiple Render instances. (`trust proxy: 1` is already enabled in `server/src/app.js`.)
2. **Cross-origin CSRF defense**: Production cookies use `sameSite: 'none'` for Vercel → Render cross-origin requests. Evaluate strict `Origin`/`Referer` validation on state-changing cookie-authenticated endpoints.
3. **Production email delivery**: `emailService.js` has no SMTP/transactional email integration yet; password resets are silently no-ops in production.
4. **SSRF TOCTOU protection for future outbound fetchers**: Any future crawler, verification runner, or live page-fetcher must pin/verify resolved IPs at socket connection time and reject redirects to non-public addresses.
5. **Razorpay Live Mode transition**: Order creation intentionally rejects non-`rzp_test_*` keys (`503 PAYMENT_TEST_MODE_ONLY`). Moving to Live Mode requires explicit approval, live key rotation, live webhook testing, and finalized public pricing.
6. **Already hardened (implemented)**:
   - Explicit `{ algorithms: ['HS256'] }` pinning on both access and refresh JWT verification.
   - Strict backend RBAC middleware (`authorize('admin')`) guarding all `/api/admin/*` endpoints.
   - Razorpay payment and raw-body webhook HMAC-SHA256 verification using `crypto.timingSafeEqual` with unique webhook event idempotency and atomic single-activation claims.
   - OpenAI API keys kept strictly server-side with zero user PII sent in prompts and strict Zod validation on structured AI responses.
