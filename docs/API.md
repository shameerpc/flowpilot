# FlowPilot API Reference

This reference documents the exact REST API implemented in `server/src/app.js`, `server/src/routes/`, `server/src/controllers/`, `server/src/validators/`, `server/src/middleware/`, and `server/src/services/`.

- **Local base URL**: `http://localhost:5000/api`
- **Format**: JSON (`express.json({ limit: '10kb' })`)
- **CORS**: Explicit origin allowlist from `CLIENT_URL` (`env.corsOrigins` — single origin or comma-separated exact origins, normalized via `URL.origin`, default `http://localhost:5173` outside production; required `https://` origins in production) with `credentials: true`. Allowed origins are reflected in `Access-Control-Allow-Origin` with `Access-Control-Allow-Credentials: true` and `Vary: Origin`; disallowed origins receive no `Access-Control-Allow-Origin` header. `*` wildcards are rejected at startup. Requests without an `Origin` header (health checks, CLI tools) are allowed through without CORS headers.
- **Proxy trust**: `trust proxy` set to `1` (single Render reverse-proxy hop) so `req.ip` reflects the real client IP for rate limiting.
- **Security headers**: `helmet()` with `x-powered-by` disabled
- **Authentication**: Protected endpoints accept either `Authorization: Bearer <accessToken>` (checked first) or the HTTP-only `accessToken` cookie.

## Response envelopes

### Success envelope

```json
{
  "success": true,
  "message": "Human-readable message",
  "data": {}
}
```

Endpoints without a payload (`logout`, `forgot-password`, `reset-password`, `delete website`) return `"data": null`.

### Error envelope

Handled centrally by `server/src/middleware/errorMiddleware.js`:

```json
{
  "success": false,
  "message": "Human-readable error message",
  "code": "ERROR_CODE"
}
```

When `ApiError.details` (or Mongoose validation details) is defined, an `errors` property is included:

```json
{
  "success": false,
  "message": "Validation failed",
  "code": "VALIDATION_ERROR",
  "errors": [
    { "field": "email", "message": "Please provide a valid email address" }
  ]
}
```

Note: for `403 WEBSITE_LIMIT_EXCEEDED`, `errors` is an object rather than an array (`{ plan, maxWebsites, currentCount, remaining }`).

### Common error codes

| Status | `code` | When returned |
|---:|---|---|
| `400` | `VALIDATION_ERROR` | Zod request body validation failed (or Mongoose `ValidationError` fallback) |
| `400` | `INVALID_VALUE` | Mongoose `CastError` fallback |
| `400` | `INVALID_JSON` | Malformed JSON request body (`entity.parse.failed`) |
| `401` | `UNAUTHORIZED` | Missing access/refresh token, or user belonging to token no longer exists |
| `401` | `TOKEN_EXPIRED` | Access or refresh token has expired |
| `401` | `INVALID_TOKEN` | Malformed/invalid access or refresh token, wrong token type, missing DB token, or refresh replay/race rejection |
| `403` | `ACCOUNT_DISABLED` | Authenticated user has `isActive: false` |
| `404` | `ROUTE_NOT_FOUND` | Unknown route (`Route <METHOD> <originalUrl> not found`) |
| `409` | `DUPLICATE_KEY` | Non-email MongoDB duplicate key fallback (`err.code === 11000`) |
| `413` | `PAYLOAD_TOO_LARGE` | Request body exceeds `10kb` (`entity.too.large`) |
| `429` | `RATE_LIMIT_EXCEEDED` | Rate limit exceeded on `POST /api/auth/forgot-password` (no global rate limiter is configured) |
| `500` | `INTERNAL_SERVER_ERROR` | Unhandled server error (details suppressed from response) |

## Cookies

Set by `server/src/controllers/authController.js` on `POST /api/auth/login` and `POST /api/auth/refresh`:

| Cookie | `httpOnly` | `secure` | `sameSite` | `path` | `maxAge` |
|---|---|---|---|---|---|
| `accessToken` | `true` | `true` in production, `false` otherwise | `'none'` in production, `'lax'` otherwise | `/` | `ACCESS_TOKEN_EXPIRES_IN` |
| `refreshToken` | `true` | `true` in production, `false` otherwise | `'none'` in production, `'lax'` otherwise | `/api/auth` | `REFRESH_TOKEN_EXPIRES_IN` |

Cookies are cleared with matching `httpOnly`, `secure`, `sameSite`, and `path` attributes (`maxAge` omitted) on `POST /api/auth/logout`, whenever `POST /api/auth/refresh` throws an error, and on successful `POST /api/auth/reset-password/:token`.

**Cross-site / CSRF note**: when frontend and API are on different sites (e.g. `*.vercel.app` and `*.onrender.com`), `SameSite=None; Secure` cookies can be sent on cross-site simple requests from other origins. Browser CORS preflights block cross-origin JSON-body and `PATCH`/`DELETE` calls from disallowed origins, and non-JSON form bodies fail Zod body validation (`400 VALIDATION_ERROR`). However, bodyless simple `POST`s to `/api/auth/logout` and `/api/auth/refresh` can be triggered cross-site (logout CSRF / forced token rotation; neither leaks tokens to an attacker). Safari and Firefox may block third-party `SameSite=None` cookies altogether on cross-site hosting domains; serving frontend and API under the same parent domain (e.g. `app.example.com` and `api.example.com`) avoids third-party cookie blocking.

---

## Health

### `GET /api/health`

- **Auth**: None
- **Request**: None
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "FlowPilot API is running",
    "data": {
      "status": "ok",
      "database": "connected",
      "timestamp": "2026-12-31T08:19:48.000Z"
    }
  }
  ```
  `data.database` is `"connected"` when `mongoose.connection.readyState === 1`, otherwise `"disconnected"`.

---

## Authentication (`/api/auth`)

### User object (`toSafeUser`)

All auth responses that return a user use this shape (`password`, `passwordResetTokenHash`, `passwordResetExpiresAt`, and `__v` are excluded):

```json
{
  "id": "665f1a2b3c4d5e6f7a8b9c0d",
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "role": "user",
  "isActive": true,
  "subscriptionPlan": "free",
  "createdAt": "2026-12-31T08:00:00.000Z",
  "updatedAt": "2026-12-31T08:00:00.000Z"
}
```

### `POST /api/auth/register`

- **Auth**: None
- **Body** (validated by `registerSchema`; extra fields such as `role` are stripped):
  - `name` (string, required, trimmed, 2–100 chars)
  - `email` (string, required, trimmed, valid email, max 255 chars, lowercased)
  - `password` (string, required, 8–72 chars; bcrypt processes at most 72 bytes)
- **Behavior**: Creates the user with default `role: "user"`, `isActive: true`, `subscriptionPlan: "free"`. Does **not** set auth cookies and does **not** eagerly create a `Subscription` document (created lazily on first subscription/website access).
- **Success (`201`)**:
  ```json
  {
    "success": true,
    "message": "Registration successful",
    "data": {
      "user": { "...safeUser" }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid or missing fields
  - `409 EMAIL_EXISTS` — `"Email is already registered"`

### `POST /api/auth/login`

- **Auth**: None
- **Body** (validated by `loginSchema`):
  - `email` (string, required, trimmed, valid email, max 255 chars, lowercased)
  - `password` (string, required, 1–72 chars)
- **Behavior**: Verifies bcrypt password hash and active account status. Signs an access JWT (`HS256` default in `jsonwebtoken`, payload `{ sub, role }`) and refresh JWT (`HS256`, payload `{ sub, jti, tokenType: "refresh" }`), stores only the SHA-256 hash of the refresh token in MongoDB, and sets `accessToken` and `refreshToken` cookies.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Login successful",
    "data": {
      "user": { "...safeUser" }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid or missing fields
  - `401 INVALID_CREDENTIALS` — `"Invalid email or password"`
  - `403 ACCOUNT_DISABLED` — `"This account has been disabled"`

### `POST /api/auth/refresh`

- **Auth**: Requires `refreshToken` HTTP-only cookie
- **Body**: None
- **Behavior**: Verifies the refresh JWT (`HS256`, `tokenType === "refresh"`), checks the stored SHA-256 token hash in MongoDB, checks revocation and explicit `expiresAt`, loads the user, and rotates the token via atomic compare-and-swap (`isRevoked: false` → `true` with `replacedByTokenHash`) before persisting the successor token hash. Sets new `accessToken` and `refreshToken` cookies.
  - On replay of an already-revoked token outside a concurrent in-flight rotation overlap, all remaining active refresh tokens for that user are revoked.
  - On **any** error, both auth cookies are cleared.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Token refresh successful",
    "data": {
      "user": { "...safeUser" }
    }
  }
  ```
- **Errors**:
  - `401 UNAUTHORIZED` — `"Refresh token is required"` or `"User belonging to this token no longer exists"`
  - `401 TOKEN_EXPIRED` — `"Refresh token has expired"`
  - `401 INVALID_TOKEN` — `"Invalid refresh token"` (invalid JWT, wrong claims, missing DB record, user mismatch, revoked replay, or lost concurrent rotation race)
  - `403 ACCOUNT_DISABLED` — `"This account has been disabled"`

### `POST /api/auth/logout`

- **Auth**: None (reads `refreshToken` cookie if present)
- **Body**: None
- **Behavior**: Idempotent. If a `refreshToken` cookie is present, revokes its stored SHA-256 hash if still active (works even if the JWT has already expired). Always clears both auth cookies.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Logout successful",
    "data": null
  }
  ```

### `GET /api/auth/me`

- **Auth**: Required (`authenticate`)
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "User profile retrieved successfully",
    "data": {
      "user": { "...safeUser" }
    }
  }
  ```
- **Errors**:
  - `401 UNAUTHORIZED` — missing token or user no longer exists
  - `401 TOKEN_EXPIRED` — `"Access token has expired"`
  - `401 INVALID_TOKEN` — `"Invalid access token"`
  - `403 ACCOUNT_DISABLED` — `"This account has been disabled"`

### `POST /api/auth/forgot-password`

- **Auth**: None
- **Rate limit**: `forgotPasswordLimiter` — **10 requests per 15 minutes** per IP (`standardHeaders: "draft-7"`, `legacyHeaders: false`)
- **Body** (validated by `forgotPasswordSchema`):
  - `email` (string, required, trimmed, valid email, max 255 chars, lowercased)
- **Behavior**: Always returns the same generic success message to prevent account enumeration. If the user exists, generates a random 32-byte hex token (64 chars), stores only its SHA-256 hash and a 15-minute expiry (replacing any previous outstanding reset token), and invokes `sendPasswordResetEmail`.
  - In non-production, `emailService.js` logs the reset URL (`${CLIENT_URL}/reset-password/${token}`) to the console and appends it to an in-memory `developmentEmailOutbox` (capped at 50 entries).
  - In production, no external email provider is integrated yet; the function returns without logging or exposing the token.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "If an account with that email exists, a password reset link has been sent.",
    "data": null
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid email payload
  - `429 RATE_LIMIT_EXCEEDED` — `"Too many password reset requests, please try again later."`

### `POST /api/auth/reset-password/:token`

- **Auth**: None
- **Path parameter**:
  - `token` (string, must match `/^[0-9a-f]{64}$/`)
- **Body** (validated by `resetPasswordSchema`):
  - `password` (string, required, 8–72 chars)
- **Behavior**: Atomically finds and clears a matching non-expired `passwordResetTokenHash` (single-use enforcement), updates `user.password` via `user.save()` (triggers bcrypt hashing hook), revokes all active refresh tokens for that user, and clears both auth cookies (`accessToken`, `refreshToken`) with matching path/security flags.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Password reset successful",
    "data": null
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid password length/type
  - `400 INVALID_RESET_TOKEN` — `"Invalid or expired password reset token"` (bad format, unknown token, expired, or already used)

---

## Plans (`/api/plans`)

### `GET /api/plans`

- **Auth**: None
- **Behavior**: Returns the centralized plan catalog defined in `server/src/config/plans.js`.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Available plans retrieved successfully",
    "data": {
      "plans": [
        { "id": "free", "name": "Free", "maxWebsites": 1, "monthlyAudits": 5 },
        { "id": "pro", "name": "Pro", "maxWebsites": 10, "monthlyAudits": 100 },
        { "id": "business", "name": "Business", "maxWebsites": 50, "monthlyAudits": 500 }
      ]
    }
  }
  ```

---

## Subscriptions (`/api/subscriptions`)

### Subscription object (`toPublicSubscription`)

```json
{
  "id": "665f1a2b3c4d5e6f7a8b9c0e",
  "plan": "free",
  "effectivePlan": "free",
  "status": "active",
  "isActive": true,
  "isExpired": false,
  "startDate": "2026-12-31T08:00:00.000Z",
  "endDate": null,
  "billingCycle": "monthly",
  "paymentProvider": null,
  "paymentReference": null,
  "limits": {
    "maxWebsites": 1,
    "monthlyAudits": 5
  },
  "usage": {
    "auditsUsed": 0,
    "monthlyAuditLimit": 5,
    "remainingAudits": 5,
    "periodStart": "2026-12-01T00:00:00.000Z",
    "periodEnd": "2027-01-01T00:00:00.000Z"
  },
  "createdAt": "2026-12-31T08:00:00.000Z",
  "updatedAt": "2026-12-31T08:00:00.000Z"
}
```

Note: The subscription API does **not** return the user's current website count; the frontend computes website usage from `GET /api/websites`.

### `GET /api/subscriptions/me`

- **Auth**: Required (`authenticate`)
- **Behavior**: Resolves authoritative backend subscription state via `resolveEffectiveAccess`:
  1. Upserts a default `free` subscription (`status: "active"`, `billingCycle: "monthly"`, `endDate: null`) if none exists.
  2. Lazily resets `auditsUsedThisMonth` to `0` if `usagePeriodStart` is outside the current UTC calendar month.
  3. Lazily transitions `active` subscriptions whose `endDate <= now` to `expired`.
  4. Computes `effectivePlan` (`plan` if entitled, otherwise `"free"`). Cancelled subscriptions keep entitlement until `endDate` if set.
  5. Mirrors `effectivePlan` to `User.subscriptionPlan`.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Subscription retrieved successfully",
    "data": {
      "subscription": { "...publicSubscription" }
    }
  }
  ```
- **Errors**:
  - `401` / `403 ACCOUNT_DISABLED` — auth middleware errors
  - `404 SUBSCRIPTION_NOT_FOUND` — defensive fallback if subscription disappears during resolution

### `POST /api/subscriptions/upgrade`

- **Availability**: **Non-production only** (development/test simulation; no payment provider). Blocked by `requireUpgradeSimulationAllowed` middleware **before** authentication and validation when `NODE_ENV === "production"`, and re-checked inside `upgradeSubscriptionPlan`. Not exposed in the frontend UI.
- **Auth**: Required (`authenticate`)
- **Body** (validated by `upgradeSubscriptionSchema`, `z.strictObject` — unknown fields rejected):
  - `plan` (string, required): `"free"`, `"pro"`, or `"business"`
  - `billingCycle` (string, optional, default `"monthly"`): `"monthly"` or `"yearly"`
- **Behavior**:
  - Resets `auditsUsedThisMonth` only if the current UTC usage period is stale (mid-month plan changes preserve existing usage).
  - Sets `status: "active"`, `startDate: now`, `billingCycle`, and `plan`.
  - For `free`: `endDate: null`, `paymentProvider: null`, `paymentReference: null`.
  - For `pro` / `business`: `endDate` set to +1 month (monthly) or +12 months (yearly, day clamped), `paymentProvider: "development"`, `paymentReference: "dev_<uuid>"`.
  - Does **not** block downgrades when existing website count exceeds the target plan limit (subsequent website creations are blocked by `403 WEBSITE_LIMIT_EXCEEDED`).
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Subscription updated successfully (development simulation)",
    "data": {
      "subscription": { "...publicSubscription" }
    }
  }
  ```
- **Errors**:
  - `403 UPGRADE_SIMULATION_DISABLED` — `"Development plan upgrade simulation is not available in production"`
  - `400 VALIDATION_ERROR` — invalid `plan`, invalid `billingCycle`, or unexpected extra fields
  - `400 INVALID_PLAN` / `400 INVALID_BILLING_CYCLE` — service-level validation
  - `401` / `403 ACCOUNT_DISABLED` — auth middleware errors

---

## Websites (`/api/websites`)

All `/api/websites` endpoints require authentication (`router.use(authenticate)`). Every query is scoped to `req.user._id`.

### Website object (`toPublicWebsite`)

```json
{
  "id": "665f1a2b3c4d5e6f7a8b9c0f",
  "user": "665f1a2b3c4d5e6f7a8b9c0d",
  "name": "Example Site",
  "url": "https://example.com",
  "normalizedUrl": "https://example.com",
  "status": "active",
  "verificationStatus": "pending",
  "lastAuditAt": null,
  "createdAt": "2026-12-31T08:00:00.000Z",
  "updatedAt": "2026-12-31T08:00:00.000Z"
}
```

### URL safety rules (`server/src/utils/urlSafety.js`)

Applied to `url` on create and on update when `url` is provided (no HTTP requests are made to the target URL):
- Must be a string, 1–2048 chars, with no control characters (`\u0000-\u001f`, `\u007f`).
- Defaults bare `host[:port]` shorthand to `https://`. Rejects any non-`http:`/`https:` scheme.
- Rejects embedded credentials (`username`/`password`).
- Strips hash fragments (`#...`), lowercases hostname, removes trailing dots on hostname, removes lone trailing `/`.
- Rejects localhost/internal/unqualified hostnames, blocked suffixes (`.local`, `.internal`, `.localhost`, `.lan`, `.home`, `.corp`, `.intranet`, `.private`, `.svc`, `.cluster`, `.docker`, `.test`, `.invalid`, `.localdomain`), numeric TLDs, and non-public IPv4/IPv6 literals (including loopback, RFC1918, link-local/metadata, CGNAT, multicast, reserved, and IPv4-mapped/NAT64/6to4 transition addresses).
- Performs DNS resolution (`all: true, verbatim: true`, 5s timeout) and rejects if resolution fails/times out (`URL_DNS_UNRESOLVABLE`) or **any** returned record is non-public (`URL_NOT_ALLOWED`).

### `POST /api/websites`

- **Auth**: Required (`authenticate`)
- **Body** (validated by `createWebsiteSchema`, `z.strictObject` — server-controlled fields rejected):
  - `name` (string, required, trimmed, 1–100 chars)
  - `url` (string, required, trimmed, 1–2048 chars)
  - `status` (string, optional, default `"active"`): `"active"` or `"inactive"`
- **Behavior**:
  1. Validates/normalizes URL and checks SSRF/DNS safety *before* acquiring any lock.
  2. Performs a fast-path duplicate check for `(req.user._id, normalizedUrl)` so duplicates return `409` even when at plan limit.
  3. Ensures the user's `Subscription` document exists, then acquires a short-lived per-user lease lock (`websiteLockToken`/`websiteLockUntil`, 30s lease, 15s wait) on `Subscription`.
  4. Re-checks duplicates and enforces `checkWebsiteLimit` inside the lock against the real `Website.countDocuments({ user: req.user._id })` count.
  5. Inserts the website with `user: req.user._id`, `verificationStatus: "pending"`, `lastAuditAt: null`. Compound unique index `(user, normalizedUrl)` backs duplicate protection.
- **Success (`201`)**:
  ```json
  {
    "success": true,
    "message": "Website added successfully",
    "data": {
      "website": { "...publicWebsite" }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid/missing fields or unexpected extra fields
  - `400 INVALID_URL` — malformed URL, unsupported scheme, embedded credentials, or invalid hostname
  - `400 URL_NOT_ALLOWED` — internal/localhost/private hostname, non-public IP literal, or DNS resolves to non-public address
  - `400 URL_DNS_UNRESOLVABLE` — DNS lookup failed, returned no records, or timed out
  - `403 WEBSITE_LIMIT_EXCEEDED` — includes `errors: { plan, maxWebsites, currentCount, remaining }`
  - `409 WEBSITE_EXISTS` — `"This website is already registered in your account"`
  - `503 WEBSITE_CREATE_BUSY` — `"Website creation is temporarily busy, please try again shortly"`
  - `401` / `403 ACCOUNT_DISABLED` — auth middleware errors

### `GET /api/websites`

- **Auth**: Required (`authenticate`)
- **Query parameters**: None
- **Behavior**: Returns all websites owned by `req.user._id`, sorted by `{ createdAt: -1, _id: -1 }`.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Websites retrieved successfully",
    "data": {
      "websites": [ { "...publicWebsite" } ],
      "count": 1
    }
  }
  ```
- **Errors**: `401` / `403 ACCOUNT_DISABLED`

### `GET /api/websites/:id`

- **Auth**: Required (`authenticate`)
- **Path parameter**: `id` (MongoDB ObjectId)
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Website retrieved successfully",
    "data": {
      "website": { "...publicWebsite" }
    }
  }
  ```
- **Errors**:
  - `404 WEBSITE_NOT_FOUND` — `"Website not found"` (also returned for invalid ObjectIds and websites belonging to another user)
  - `401` / `403 ACCOUNT_DISABLED`

### `PATCH /api/websites/:id`

- **Auth**: Required (`authenticate`)
- **Path parameter**: `id` (MongoDB ObjectId)
- **Body** (validated by `updateWebsiteSchema`, `z.strictObject` — at least one field must be provided):
  - `name` (string, optional, trimmed, 1–100 chars)
  - `url` (string, optional, trimmed, 1–2048 chars)
  - `status` (string, optional): `"active"` or `"inactive"`
- **Behavior**: Verifies ownership via `{ _id: websiteId, user: req.user._id }`. Whenever `url` is included in the payload, it re-runs URL safety/normalization; `url`, `normalizedUrl`, and `verificationStatus` (reset to `"pending"`) are only updated when the normalized URL actually changes. If no fields effectively change, the existing website is returned without a write.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Website updated successfully",
    "data": {
      "website": { "...publicWebsite" }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid fields, extra fields, or empty update body
  - `400 INVALID_URL` / `400 URL_NOT_ALLOWED` / `400 URL_DNS_UNRESOLVABLE` — when updating `url`
  - `404 WEBSITE_NOT_FOUND` — invalid ObjectId, missing website, or non-owner
  - `409 WEBSITE_EXISTS` — updated `normalizedUrl` already exists for this user
  - `401` / `403 ACCOUNT_DISABLED`

### `DELETE /api/websites/:id`

- **Auth**: Required (`authenticate`)
- **Path parameter**: `id` (MongoDB ObjectId)
- **Behavior**: Deletes the website matching `{ _id: websiteId, user: req.user._id }`.
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Website deleted successfully",
    "data": null
  }
  ```
- **Errors**:
  - `404 WEBSITE_NOT_FOUND` — invalid ObjectId, missing website, or non-owner
  - `401` / `403 ACCOUNT_DISABLED`

### `POST /api/websites/:id/suggestions`

- **Auth**: Required (`authenticate`)
- **Rate limit**: `aiSuggestionsLimiter` — **10 requests per 15 minutes** per authenticated user (`429 RATE_LIMIT_EXCEEDED`)
- **Path parameter**: `id` (MongoDB ObjectId)
- **Body** (validated by `generateSuggestionsSchema`, `z.strictObject` — no free-text prompt field allowed):
  - `focus` (optional, default `"all"`): `"all" | "seo" | "performance" | "security" | "accessibility" | "content"`
- **Behavior**:
  - Verifies website ownership (`404 WEBSITE_NOT_FOUND` otherwise).
  - Returns `503 AI_NOT_CONFIGURED` if `AI_API_KEY` is unset (or `OPENAI_API_KEY` is unset when `AI_PROVIDER=openai`; without consuming quota).
  - Checks monthly audit quota, calls the configured OpenAI-compatible Chat Completions endpoint (`AI_PROVIDER` / `AI_BASE_URL` / `AI_MODEL`) with verified website metadata only (no user PII), strictly validates JSON output with Zod, atomically consumes 1 monthly audit quota **only after the provider succeeds**, persists `AiSuggestion` history, and writes an `ai.suggestion_generated` audit log.
  - Provider failures are logged server-side (`[ai] Provider request failed ...`) with HTTP status, provider error code/type, and redacted message (never API keys).
- **Success (`201`)**:
  ```json
  {
    "success": true,
    "message": "AI suggestions generated successfully",
    "data": {
      "suggestion": {
        "id": "...",
        "website": "...",
        "model": "gpt-4o-mini",
        "focus": "all",
        "verifiedFacts": ["Protocol: HTTPS (verified from registered URL)"],
        "summary": "...",
        "suggestions": [
          {
            "category": "security",
            "title": "...",
            "recommendation": "...",
            "priority": "high",
            "basis": "verified_metadata",
            "verificationNote": "..."
          }
        ],
        "usage": { "promptTokens": 180, "completionTokens": 320, "totalTokens": 500 },
        "createdAt": "2026-12-31T17:00:00.000Z"
      },
      "usage": {
        "auditsUsed": 1,
        "monthlyAuditLimit": 5,
        "remainingAudits": 4
      }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid `focus` or extra fields (e.g. `prompt`)
  - `403 AUDIT_LIMIT_EXCEEDED` — monthly audit quota reached
  - `404 WEBSITE_NOT_FOUND` — invalid ID, missing, or non-owned website
  - `429 RATE_LIMIT_EXCEEDED` / `429 AI_RATE_LIMITED` / `429 AI_QUOTA_EXCEEDED` (provider billing/credit quota exhausted)
  - `502 AI_PROVIDER_ERROR` / `AI_PROVIDER_AUTH_ERROR` / `AI_INVALID_RESPONSE`
  - `503 AI_NOT_CONFIGURED`
  - `504 AI_TIMEOUT`

### `GET /api/websites/:id/suggestions`

- **Auth**: Required (`authenticate`)
- **Path parameter**: `id` (MongoDB ObjectId)
- **Query parameters**: `page` (`1..1000`, default `1`), `limit` (`1..50`, default `10`)
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "AI suggestions retrieved successfully",
    "data": {
      "configured": true,
      "history": [ { "...suggestionObject" } ],
      "pagination": { "page": 1, "limit": 10, "total": 1, "totalPages": 1 }
    }
  }
  ```
- **Errors**: `400 VALIDATION_ERROR`, `404 WEBSITE_NOT_FOUND`, `401` / `403 ACCOUNT_DISABLED`

---

## Admin (`/api/admin` — Role `admin` Only)

All `/api/admin` endpoints require `authenticate` **and** `authorize('admin')`. Unauthenticated requests return `401`; non-admin users receive `403 FORBIDDEN`.

- `GET /api/admin/overview` — Aggregate counts for users, websites, subscriptions (active, expired, cancelled, Pro, Business), and payments (counts + verified INR `revenuePaise`).
- `GET /api/admin/users` — Paginated users (`page`, `limit`, `search`, `role`, `isActive`, `plan`); excludes passwords/reset tokens.
- `GET /api/admin/users/:id` — Safe user detail with subscription summary, website count, and payment count.
- `PATCH /api/admin/users/:id/status` — Body `z.strictObject({ isActive: boolean })`. Prevents self-disable (`400 CANNOT_DISABLE_SELF`), revokes refresh tokens when deactivating, and records `admin.user_activated` / `admin.user_deactivated`.
- `GET /api/admin/websites` — Paginated websites with owner summary (`page`, `limit`, `search`, `status`, `verificationStatus`).
- `GET /api/admin/subscriptions` — Paginated subscriptions with user summary (`page`, `limit`, `plan`, `status`, `billingCycle`).
- `GET /api/admin/payments` — Read-only paginated payment records (`page`, `limit`, `status`, `plan`, `billingCycle`); excludes secrets and receipts.
- `GET /api/admin/audit-logs` — System-wide paginated audit logs (`page`, `limit`, `action`, `resourceType`, `status`, `actor`).
- `GET /api/admin/cron-status` — Scheduler state and `JobLock` execution metadata (never exposes `lockToken`).

---

## Payments (`/api/payments` — Razorpay Test Mode)

Plan pricing (INR paise, configurable in `server/src/config/plans.js`):
- `free`: `0`
- `pro`: `49900` (₹499/mo), `499000` (₹4,990/yr)
- `business`: `149900` (₹1,499/mo), `1499000` (₹14,990/yr)

### `POST /api/payments/create-order`

- **Auth**: Required (`authenticate`)
- **Body** (`z.strictObject`): `plan` (`"pro" | "business"`), `billingCycle` (`"monthly" | "yearly"`, default `"monthly"`)
- **Behavior**: Computes amount strictly server-side, enforces Razorpay Test Mode (`rzp_test_*`), creates a Razorpay order, stores non-sensitive `Payment` metadata, logs `payment.order_created`, and returns `{ keyId, orderId, amount, currency, plan, billingCycle, receipt, payment }`.
- **Errors**: `400 VALIDATION_ERROR`, `502 PAYMENT_GATEWAY_ERROR`, `503 PAYMENT_NOT_CONFIGURED` / `PAYMENT_TEST_MODE_ONLY`, `504 PAYMENT_GATEWAY_TIMEOUT`.

### `POST /api/payments/verify`

- **Auth**: Required (`authenticate`)
- **Body** (`z.strictObject`): `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`
- **Behavior**: Ownership-checks the order, verifies HMAC-SHA256(`orderId|paymentId`, `RAZORPAY_KEY_SECRET`) via `crypto.timingSafeEqual`, atomically activates/extends the subscription once, and writes `payment.verified` + `subscription.upgraded` audit events. Safe/idempotent on repeat calls (`alreadyProcessed: true`).
- **Errors**: `400 INVALID_PAYMENT_SIGNATURE`, `404 PAYMENT_NOT_FOUND`, `409 PAYMENT_ALREADY_USED`, `503 PAYMENT_NOT_CONFIGURED`.

### `POST /api/payments/cancel`

- **Auth**: Required (`authenticate`)
- **Body** (`z.strictObject`): `razorpay_order_id`, `status` (`"cancelled" | "failed"`, default `"cancelled"`), optional `reason`, `code`
- **Behavior**: Transitions `created`/`pending` orders owned by the caller to `cancelled`/`failed`. Never downgrades a `paid` order and never activates a subscription.

### `GET /api/payments/history`

- **Auth**: Required (`authenticate`)
- **Query**: `page` (`1..1000`, default `1`), `limit` (`1..50`, default `10`)
- **Success (`200`)**: `{ payments, pagination }`.

### `POST /api/payments/webhook`

- **Auth**: None — verifies `x-razorpay-signature` against the **raw JSON body** (`express.raw`) using HMAC-SHA256 (`RAZORPAY_WEBHOOK_SECRET`) and `crypto.timingSafeEqual`.
- **Idempotency**: Deduplicates events by `x-razorpay-event-id` (or SHA-256 of raw body) in `WebhookEvent` and ensures single subscription activation with atomic `Payment.subscriptionActivatedAt` claim.
- **Handled events**: `payment.captured`, `order.paid`, `payment.failed`, `payment.authorized` (all others recorded as `ignored`).

---

## Audit Logs (`/api/audit-logs`)

### `GET /api/audit-logs`

- **Auth**: Required (`authenticate`)
- **Behavior**: Returns append-only activity logs strictly scoped to the authenticated user (`{ actor: req.user._id }`), sorted newest first. Sensitive keys (`password`, `token`, `secret`, `cookie`, `authorization`, `signature`, `apiKey`, `card`, `cvv`) are stripped from `metadata` before storage.
- **Query parameters** (validated by `listAuditLogsQuerySchema`):
  - `page` (integer, optional, default `1`, min `1`, max `10000`)
  - `limit` (integer, optional, default `20`, min `1`, max `100`)
  - `action` (string, optional, max 100 chars; case-insensitive substring match)
  - `resourceType` (enum, optional): `"user"`, `"website"`, `"subscription"`, `"payment"`, `"audit_log"`, `"ai_suggestion"`, `"system"`
  - `status` (enum, optional): `"success"`, `"failure"`
- **Success (`200`)**:
  ```json
  {
    "success": true,
    "message": "Audit logs retrieved successfully",
    "data": {
      "logs": [
        {
          "id": "665f1a2b3c4d5e6f7a8b9c10",
          "actor": "665f1a2b3c4d5e6f7a8b9c0d",
          "actorEmail": "ada@example.com",
          "actorRole": "user",
          "action": "website.created",
          "resourceType": "website",
          "resourceId": "665f1a2b3c4d5e6f7a8b9c0f",
          "status": "success",
          "metadata": {
            "name": "Example Site",
            "url": "https://example.com",
            "status": "active"
          },
          "ipAddress": "127.0.0.1",
          "userAgent": "Mozilla/5.0 ...",
          "createdAt": "2026-12-31T16:30:00.000Z"
        }
      ],
      "pagination": {
        "page": 1,
        "limit": 20,
        "total": 1,
        "totalPages": 1
      }
    }
  }
  ```
- **Errors**:
  - `400 VALIDATION_ERROR` — invalid query parameters
  - `401` / `403 ACCOUNT_DISABLED` — auth middleware errors

---

## Implemented middleware not currently mounted on active routes

- `enforceWebsiteLimit` and `enforceMonthlyAuditLimit` in `server/src/middleware/subscriptionMiddleware.js` (along with `checkMonthlyAuditLimit` and `consumeMonthlyAudits` in `server/src/services/subscriptionService.js`) exist and are covered by unit/integration tests in `server/tests/subscription.test.js`, but there are currently no audit-execution HTTP routes mounted in `server/src/app.js`.
- `POST /api/websites` enforces website limits inside `createWebsiteForUser`'s per-user lock rather than using `enforceWebsiteLimit` as route middleware, preventing concurrent requests from racing past check-then-insert.
