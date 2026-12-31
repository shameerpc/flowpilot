# Architecture & Technical Decisions (`DECISIONS.md`)

This document records the key architecture, security, data-modeling, and deployment decisions implemented in FlowPilot. Every entry reflects the actual codebase and current deployment setup (frontend on Vercel, backend on Render, MongoDB database).

---

## ADR-001: Separate SPA Frontend (Vercel) and Stateless REST API (Render)

- **Context**: FlowPilot needs independent deployment and scaling for its React UI and Express/MongoDB API.
- **Decision**: Maintain a two-app repository (`client/` built with Vite 8 and deployed to Vercel; `server/` running Express 5 on Node.js and deployed to Render via `render.yaml`). SPA fallback routing is handled by `client/vercel.json` rewrites to `/index.html`.
- **Consequences**:
  - Clear separation of concerns and build pipelines.
  - Cross-origin requests require explicit CORS configuration (`origin: env.clientUrl`, `credentials: true`) and environment-aware cookie attributes (`sameSite: 'none'`, `secure: true` in production).

## ADR-002: HTTP-Only Access & Refresh Cookies with Bearer Fallback

- **Context**: Storing JWTs in `localStorage` exposes credentials to XSS attacks. At the same time, automated API tests and non-browser clients benefit from Bearer token support.
- **Decision**:
  - Issue short-lived access tokens (`accessToken`, path `/`, default `15m`) and longer-lived refresh tokens (`refreshToken`, path `/api/auth`, default `7d`) as `httpOnly` cookies on login and refresh.
  - Configure `secure: env.isProduction` and `sameSite: env.isProduction ? 'none' : 'lax'`.
  - In `authenticate` middleware (`server/src/middleware/authMiddleware.js`), check `Authorization: Bearer <token>` first and fall back to `req.cookies.accessToken`.
  - Clear both cookies with matching attributes on logout, refresh failure, and password reset.
- **Consequences**:
  - Browser JavaScript never reads or persists raw tokens.
  - Scoping `refreshToken` to `/api/auth` prevents it from being transmitted on unrelated API calls.
  - Cross-origin production deployment requires evaluating CSRF defenses (see `SECURITY.md`).

## ADR-003: Hashed Refresh Tokens with Atomic Rotation & Replay Detection

- **Context**: Long-lived refresh tokens must be revocable and resilient against theft and concurrent browser requests, including on standalone MongoDB instances that do not support multi-document transactions.
- **Decision**:
  - Persist only SHA-256 digests (`tokenHash`) in `RefreshToken` (`server/src/models/RefreshToken.js`), never raw JWTs.
  - Use a MongoDB TTL index on `expiresAt` (`expireAfterSeconds: 0`) for automatic cleanup while still enforcing `expiresAt` explicitly in code.
  - Rotate refresh tokens via an atomic single-document compare-and-swap (`isRevoked: false` → `true`, setting `replacedByTokenHash`) before inserting the successor token hash.
  - Distinguish concurrent in-flight rotation overlap from genuine later replay; on genuine replay, revoke all active refresh tokens for that user.
- **Consequences**:
  - Database compromise does not expose usable refresh tokens.
  - Concurrent 401 refresh races do not falsely log out active sessions.
  - Family revocation currently revokes all sessions for a user (no per-device `familyId` column yet).

## ADR-004: Single-Flight Axios Refresh Interceptor

- **Context**: When an access token expires while a page fires multiple parallel API calls (e.g., Dashboard loading websites, subscription, and plans), naive interceptors trigger parallel refresh requests that race against token rotation.
- **Decision**: In `client/src/services/api.js`, deduplicate concurrent refreshes using a shared module-level `refreshPromise`. Retry each failed non-auth request once (`_retry = true`). Only clear local session state on explicit `401`/`403` from refresh (or `403 ACCOUNT_DISABLED`), not on transient network/5xx errors.
- **Consequences**:
  - Prevents refresh storms and spurious logouts during temporary network blips.
  - Auth endpoints are explicitly excluded from interception to avoid infinite loops.

## ADR-005: Fail-Fast Environment Validation

- **Context**: Misconfigured secrets, weak JWT keys, or invalid duration formats should never silently boot a server into an insecure state.
- **Decision**: `server/src/config/env.js` validates required variables at module load time, enforces minimum 32-byte lengths for JWT secrets, requires distinct access and refresh secrets, parses positive duration strings strictly, validates `PORT`, and exports a frozen `env` object.
- **Consequences**:
  - Invalid deployments fail immediately during Render health checks rather than serving broken/insecure requests.

## ADR-006: Strict Zod Validation & Strip-by-Default Input Handling

- **Context**: Mass-assignment attacks (e.g., passing `role: 'admin'`, `user: victimId`, `verificationStatus: 'verified'`, or forged payment fields) are a common risk in Express/Mongoose APIs.
- **Decision**:
  - Auth schemas (`authValidator.js`) replace `req.body` with Zod-parsed output, stripping unvalidated fields such as `role`.
  - Website and subscription schemas (`websiteValidator.js`, `subscriptionValidator.js`) use `z.strictObject` to actively reject unexpected fields with `400 VALIDATION_ERROR`.
- **Consequences**:
  - Server-controlled fields cannot be forged via request bodies.

## ADR-007: Ownership-Scoped Website Queries & Non-Leaking 404s

- **Context**: Users must never view, modify, or delete another user's websites, nor enumerate valid IDs.
- **Decision**:
  - Assign `user` exclusively from `req.user._id` on create.
  - Scope every read, update, and delete query by `{ _id: websiteId, user: req.user._id }`.
  - Return the identical `404 WEBSITE_NOT_FOUND` response for invalid ObjectIds, missing documents, and websites owned by other users.
- **Consequences**:
  - Prevents horizontal privilege escalation (IDOR) and ID probing.

## ADR-008: Server-Side URL Normalization & SSRF Protection

- **Context**: Accepting arbitrary user-supplied URLs introduces Server-Side Request Forgery (SSRF) risks, especially as FlowPilot evolves toward website verification and automated audits.
- **Decision**: `server/src/utils/urlSafety.js` validates and normalizes every URL on create and update before database writes without making outbound HTTP requests:
  - Only `http:` / `https:` schemes; rejects embedded credentials and control characters.
  - Blocks localhost, internal suffixes, unqualified hostnames, numeric TLDs, and non-public IPv4/IPv6 CIDR ranges (including unwrapping IPv4-mapped `::ffff:`, NAT64 `64:ff9b::`, and 6to4 `2002::` addresses).
  - Resolves DNS with a 5-second timeout and rejects if **any** returned record is non-public (mitigating round-robin DNS rebinding).
  - Preserves `verificationStatus` on `PATCH /api/websites/:id` when the normalized URL is unchanged, and resets it to `pending` when it actually changes.
- **Consequences**:
  - Protects against internal-network targeting at registration time.
  - Future HTTP crawlers/fetchers must additionally pin the resolved IP at connection time to close DNS-rebinding TOCTOU windows.

## ADR-009: Per-User Lease Lock for Website Plan Limits (Standalone-Compatible)

- **Context**: Enforcing plan website limits (`free: 1`, `pro: 10`, `business: 50`) via naive check-then-insert allows concurrent requests to exceed quotas. MongoDB transactions require a replica set.
- **Decision**:
  - Store short-lived lease fields (`websiteLockToken`, `websiteLockUntil`, `select: false`) on each user's singleton `Subscription` document.
  - Run URL validation and fast-path duplicate check *before* acquiring the lock so DNS latency does not hold locks.
  - Re-check duplicates and live `Website.countDocuments({ user })` *inside* the lock before inserting.
  - Back duplicate protection with a unique compound index `{ user: 1, normalizedUrl: 1 }`.
- **Consequences**:
  - Exact quota enforcement under heavy concurrency on both standalone MongoDB and replica sets without counter drift.

## ADR-010: Centralized Plan Config, Lazy UTC Resets & Atomic Audit Quotas

- **Context**: Plan limits and monthly usage windows must remain authoritative on the server and never trust client inputs or stale user profile mirrors.
- **Decision**:
  - Define all plan metadata solely in `server/src/config/plans.js`.
  - Lazily provision default `free` subscriptions on first access via atomic upsert (`resolveEffectiveAccess`).
  - Reset monthly audit usage lazily on UTC calendar-month boundaries via atomic CAS keyed on `usagePeriodStart`.
  - Consume monthly audits using atomic conditional `$inc` (`auditsUsedThisMonth <= monthlyAuditLimit - amount`).
  - Mirror `effectivePlan` to `User.subscriptionPlan` for auth profile compatibility, while never trusting it for enforcement.
  - Gate `POST /api/subscriptions/upgrade` behind non-production checks so simulated upgrades are impossible in production until Razorpay integration is enabled.

## ADR-011: Append-Only Audit Logs with Metadata Sanitization

- **Context**: Security reviews, user transparency, and upcoming admin workflows require a reliable trail of authentication, website, subscription, and administrative actions without leaking sensitive secrets.
- **Decision**:
  - Store immutable, timestamped events in `AuditLog` (`server/src/models/AuditLog.js`, `updatedAt: false`).
  - Write logs through `recordAuditLog()` in `server/src/services/auditLogService.js`, which recursively sanitizes/redacts sensitive keys (`password`, `token`, `secret`, `cookie`, `authorization`, `signature`, `apiKey`, `card`, `cvv`) and catches write errors so logging outages never break primary user actions.
  - Expose `GET /api/audit-logs` scoped strictly to `{ actor: req.user._id }` for authenticated users, with server-side pagination and filtering.
- **Consequences**:
  - Reliable activity history for users and a foundation for the upcoming Admin Dashboard.
  - Zero risk of accidentally persisting raw credentials or tokens inside metadata.

## ADR-012: Partial-Failure-Tolerant Dashboard & Frontend State Management

- **Context**: A single slow or failing endpoint should not blank out the entire workspace or display misleading zeros.
- **Decision**:
  - Use React local state + `AuthContext` instead of adding a heavy global state library.
  - Load Dashboard and Subscription resources concurrently with `Promise.allSettled()`.
  - Compute dashboard KPIs directly from the live websites array, displaying `—` when data is unavailable (`null`) rather than synthetic zeros.
- **Consequences**:
  - Lean frontend bundle, accurate metrics, and graceful degradation during partial outages.
