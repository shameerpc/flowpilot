# FlowPilot

FlowPilot is a full-stack web application for managing websites and monitoring workspace plan limits and usage. It provides HTTP-only cookie authentication with refresh-token rotation, website CRUD with ownership isolation and server-side SSRF protection, a dashboard built from live API data, a read-only account profile page, and a subscription/usage view backed by server-side plan enforcement.

## Project status

### Implemented
- **Backend API** (`server/`): Express 5 + MongoDB/Mongoose 9 API covering health checks, authentication, password reset, website management, plans, and subscriptions.
- **Frontend SPA** (`client/`): React 19 + Vite 8 + Tailwind CSS 4 interface with login, registration, forgot/reset password, dashboard, websites management, subscription/usage, and read-only profile pages.
- **Automated backend tests** (`server/tests/`): 75 `node:test` + Supertest tests covering auth, token rotation/replay protection, password reset, subscriptions/usage limits, website CRUD, SSRF protection, ownership isolation, and concurrency.
- **Frontend build & lint**: Vite production build (`npm run build`) and Oxlint (`npm run lint`).

### Not implemented / intentionally restricted
- **Audit execution engine**: No audit runner or audit HTTP endpoints exist yet. The subscription module already defines and tests monthly audit usage tracking and atomic consumption middleware (`enforceMonthlyAuditLimit`), but no active route consumes it yet.
- **Payment / billing provider**: No payment integration exists. `POST /api/subscriptions/upgrade` is a **development/test simulation endpoint only**; it is blocked in production (`403 UPGRADE_SIMULATION_DISABLED`) and intentionally not exposed in the frontend UI.
- **Profile editing**: The profile page is read-only (`GET /api/auth/me`); no update/delete account endpoints exist.
- **Website verification runner**: `verificationStatus` (`pending`, `verified`, `failed`) is stored and reset to `pending` whenever a website URL is updated, but no verification action endpoint exists yet.
- **Production email delivery**: Password reset links are logged to the console and pushed to an in-memory `developmentEmailOutbox` in non-production environments. In production, `sendPasswordResetEmail` returns without sending or logging tokens.
- **Role-based backend middleware / admin UI**: User roles (`user`, `admin`) exist in the database model, JWT payload, and frontend `RoleRoute` helper, but no backend role-authorization middleware or admin routes are currently mounted.
- **Frontend automated tests**: No frontend unit/E2E test runner is configured in `client/package.json`.

## Technology stack

### Frontend (`client/`)
- React `19.3.1`
- Vite `8.4.5` (`@vitejs/plugin-react`)
- React Router DOM `7.18.8`
- Axios `1.23.0`
- Tailwind CSS `4.3.5` (`@tailwindcss/vite`)
- Lucide React `1.97.0`
- React Hot Toast `2.6.1`
- Oxlint `1.100.0` (resolved from `^1.98.0`; static checks)

### Backend (`server/`)
- Node.js (ES modules)
- Express `5.3.0`
- MongoDB + Mongoose `9.13.7`
- `jsonwebtoken` `9.0.3`
- `bcryptjs` `3.0.3`
- Zod `4.6.7`
- `helmet` `9.0.0`, `cors` `2.8.6`, `cookie-parser` `1.4.7`, `express-rate-limit` `8.7.6`, `dotenv` `18.0.10`
- Dev / Test: `node --test`, Supertest `7.3.2`, `mongodb-memory-server` `12.1.0`, `nodemon` `3.1.15`

> **Note on unused backend dependencies**: `axios`, `cheerio`, and `node-cron` are currently declared in `server/package.json` but are not imported by any file in `server/`.

## Architecture overview

### Backend (`server/`)
The backend is a layered JSON REST API using DB-backed refresh tokens and HTTP-only cookies:

- `server/server.js`: Connects to MongoDB, starts the Express listener, and registers graceful `SIGINT`/`SIGTERM` shutdown handlers.
- `server/src/app.js`: Disables `x-powered-by`, sets `trust proxy` to `1` (single Render proxy hop), applies `helmet`, `cors` (`credentials: true`, explicit allowlist from `CLIENT_URL` via `env.corsOrigins`, never `*`), `express.json({ limit: '10kb' })`, `cookieParser`, mounts `/api/health`, `/api/auth`, `/api/plans`, `/api/subscriptions`, `/api/websites`, and registers `notFoundHandler` and `errorHandler`.
- `config/`: Startup environment validation (`env.js`, fails fast on missing/invalid config), MongoDB connection helper (`db.js`), and centralized plan catalog (`plans.js`).
- `models/`: Mongoose schemas and indexes (`User`, `RefreshToken`, `Website`, `Subscription`).
- `routes/`: Endpoint definitions and middleware wiring.
- `validators/`: Zod request-body schemas (using `z.strictObject` for website and subscription payloads).
- `middleware/`: JWT/cookie auth (`authMiddleware.js`), Zod validation (`validateMiddleware.js`), forgot-password rate limiting (`rateLimitMiddleware.js`), subscription/usage guards (`subscriptionMiddleware.js`), and central error handling (`errorMiddleware.js`).
- `controllers/`: Thin HTTP request/response wrappers using `asyncHandler`.
- `services/`: Business logic for auth/token lifecycle (`authService.js`), dev email outbox (`emailService.js`), website CRUD/locking/ownership (`websiteService.js`), and subscription access/limits/usage (`subscriptionService.js`).
- `utils/`: `ApiError`, `asyncHandler`, and `urlSafety.js` (URL normalization + SSRF/DNS validation).

### Frontend (`client/`)
The frontend is a React SPA organized around route guards, an auth context, and thin Axios service modules:

- `src/main.jsx`: Mounts `<App />` inside `StrictMode`.
- `src/App.jsx`: Wraps the app in `<BrowserRouter>`, `<AuthProvider>`, `<AppRoutes />`, and `<Toaster />`.
- `src/context/AuthContext.jsx`: Bootstraps the session via `GET /api/auth/me`, tracks `user`, `isAuthenticated`, and `isBootstrapping`, wires the Axios unauthorized handler, and exposes `login`, `register`, `logout`, `refreshUser`, and `clearSession`.
- `src/routes/`: `AppRoutes.jsx` defines public-only routes (`/login`, `/register`, `/forgot-password`, `/reset-password/:token`), protected workspace routes (`/dashboard`, `/websites`, `/subscription`, `/profile`), `/` redirect to `/dashboard`, and `*` 404 page.
- `src/layouts/DashboardLayout.jsx`: Responsive workspace shell with desktop sidebar, accessible mobile drawer (Escape to close), top header bar, user summary, and sign-out button.
- `src/services/`: Shared Axios instance with cookie credentials and refresh-token interceptor (`api.js`), plus `authService.js`, `websiteService.js`, and `subscriptionService.js`.
- `src/pages/`: Route views under `auth/`, `dashboard/`, `websites/`, `subscription/`, and `profile/`.
- `src/components/`: Reusable primitives under `ui/`, shared patterns under `common/`, dashboard cards under `dashboard/`, and `websites/WebsiteFormModal.jsx`.
- `src/utils/format.js`: API error extraction (`getApiErrorMessage`, `getApiErrorCode`, `getApiErrorDetails`, `getApiFieldErrors`) and date formatting helpers (including UTC formatting for audit periods).

State management uses React local state (`useState`, `useRef`, `useMemo`, `useCallback`) and `AuthContext`; no external state library (Redux, Zustand, React Query) is used.

## Folder structure

```text
flowpilot/
├── .gitignore
├── README.md
├── render.yaml                 # Render Blueprint for the backend (rootDir: server)
├── docs/
│   └── API.md                  # Endpoint-by-endpoint API reference
├── client/                     # React + Vite frontend
│   ├── .env.example
│   ├── .gitignore
│   ├── .oxlintrc.json
│   ├── index.html
│   ├── package.json
│   ├── vercel.json             # Vercel Vite build + SPA rewrite config
│   ├── vite.config.js
│   ├── public/
│   │   └── favicon.svg
│   └── src/
│       ├── App.jsx
│       ├── main.jsx
│       ├── index.css           # Tailwind v4 theme tokens
│       ├── assets/
│       │   └── vite.svg
│       ├── components/
│       │   ├── common/         # ConfirmDialog, ErrorState, LoadingSpinner, Modal, PageHeader, StatusBadge
│       │   ├── dashboard/      # RecentWebsitesCard, StatCard, SubscriptionCard
│       │   ├── ui/             # Alert, AuthLayout, Button, Card, EmptyState, Input, Logo, UsageBar
│       │   └── websites/       # WebsiteFormModal
│       ├── context/
│       │   └── AuthContext.jsx
│       ├── hooks/              # Empty directory (reserved)
│       ├── layouts/
│       │   └── DashboardLayout.jsx
│       ├── pages/
│       │   ├── auth/           # LoginPage, RegisterPage, ForgotPasswordPage, ResetPasswordPage
│       │   ├── dashboard/      # DashboardPage
│       │   ├── profile/        # ProfilePage
│       │   ├── subscription/   # SubscriptionPage
│       │   └── websites/       # WebsitesPage
│       ├── routes/             # AppRoutes, ProtectedRoute, PublicOnlyRoute, RoleRoute
│       ├── services/           # api, authService, subscriptionService, websiteService
│       └── utils/              # format.js
└── server/                     # Express + MongoDB backend
    ├── .env.example
    ├── docker-compose.yml      # Local MongoDB 8 container
    ├── package.json
    ├── server.js               # Entry point & graceful shutdown
    ├── src/
    │   ├── app.js
    │   ├── config/             # db.js, env.js, plans.js
    │   ├── controllers/        # authController, subscriptionController, websiteController
    │   ├── middleware/         # auth, error, rateLimit, subscription, validate
    │   ├── models/             # User, RefreshToken, Subscription, Website
    │   ├── routes/             # authRoutes, planRoutes, subscriptionRoutes, websiteRoutes
    │   ├── services/           # authService, emailService, subscriptionService, websiteService
    │   ├── utils/              # ApiError.js, asyncHandler.js, urlSafety.js
    │   └── validators/         # authValidator, subscriptionValidator, websiteValidator
    └── tests/                  # auth.test.js, subscription.test.js, website.test.js
```

## Database models and relationships

All user-owned records reference `User._id` via `ObjectId`:

- **`User`** (`server/src/models/User.js`)
  - Fields: `name`, `email` (unique, lowercase), `password` (`select: false`, bcrypt salt rounds `12` via `pre('save')`), `role` (`'user' | 'admin'`, default `'user'`), `isActive` (default `true`), `subscriptionPlan` (legacy mirror synced by `subscriptionService`, default `'free'`), `passwordResetTokenHash` (`select: false`, SHA-256 hex), `passwordResetExpiresAt` (`select: false`), `timestamps`.
  - Index: sparse index on `{ passwordResetTokenHash: 1 }`.
  - JSON transform strips `password`, `passwordResetTokenHash`, `passwordResetExpiresAt`, and `__v`.
- **`RefreshToken`** (`server/src/models/RefreshToken.js`)
  - Relationship: many-to-one with `User` (`user` ref).
  - Fields: `tokenHash` (unique, `select: false`, SHA-256 hex), `expiresAt`, `isRevoked`, `revokedAt`, `replacedByTokenHash`, `timestamps`.
  - Indexes: TTL index `{ expiresAt: 1 }` (`expireAfterSeconds: 0`) for automatic cleanup, and `{ user: 1, isRevoked: 1 }`.
- **`Subscription`** (`server/src/models/Subscription.js`)
  - Relationship: one-to-one with `User` (`user` unique ref). Lazily created on first access.
  - Fields: `plan` (`'free' | 'pro' | 'business'`), `status` (`'active' | 'cancelled' | 'expired'`), `startDate`, `endDate`, `billingCycle` (`'monthly' | 'yearly'`), `paymentProvider`, `paymentReference`, `auditsUsedThisMonth`, `usagePeriodStart`, plus internal lease fields `websiteLockToken` and `websiteLockUntil` (`select: false`), `timestamps`.
  - Index: `{ status: 1, endDate: 1 }`.
- **`Website`** (`server/src/models/Website.js`)
  - Relationship: many-to-one with `User` (`user` ref).
  - Fields: `name`, `url`, `normalizedUrl`, `status` (`'active' | 'inactive'`), `verificationStatus` (`'pending' | 'verified' | 'failed'`), `lastAuditAt`, `timestamps`.
  - Indexes: unique compound `{ user: 1, normalizedUrl: 1 }` (prevents duplicates per user while allowing different users to register the same URL), `{ user: 1, createdAt: -1 }`, `{ user: 1, status: 1 }`.

## Installation and setup

### Prerequisites
- Node.js (20+ recommended) and npm
- MongoDB (local instance or Docker via `server/docker-compose.yml`, image `mongo:8`)

### 1. Install dependencies

```bash
cd server
npm install

cd ../client
npm install
```

### 2. Configure environment variables

Copy the example templates and replace placeholder values locally. Never commit `.env` files or real secrets.

```powershell
# Windows PowerShell
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
```

#### Server (`server/.env`)

Validated strictly at startup by `server/src/config/env.js`:

| Variable | Required | Default | Description | Example placeholder |
|---|---:|---|---|---|
| `PORT` | No | `5000` | HTTP port (integer 1–65535) | `5000` |
| `MONGO_URI` | Yes | — | MongoDB connection string | `mongodb://127.0.0.1:27017/flowpilot` |
| `JWT_ACCESS_SECRET` | Yes | — | Access-token signing secret (min 32 bytes; must differ from refresh secret) | `replace-with-64-byte-hex-access-secret` |
| `JWT_REFRESH_SECRET` | Yes | — | Refresh-token signing secret (min 32 bytes; must differ from access secret) | `replace-with-64-byte-hex-refresh-secret` |
| `ACCESS_TOKEN_EXPIRES_IN` | Yes | — | Positive duration (`ms`, `s`, `m`, `h`, `d`, or seconds integer) | `15m` |
| `REFRESH_TOKEN_EXPIRES_IN` | Yes | — | Positive duration (`ms`, `s`, `m`, `h`, `d`, or seconds integer) | `7d` |
| `CLIENT_URL` | **Yes in production** (optional locally) | `http://localhost:5173` (non-production only) | Allowed CORS origin(s): a single origin or comma-separated exact origins (no wildcards, paths, queries, or credentials). The **first** entry is also the base URL for password reset links. Normalized with `URL.origin` so a trailing `/` is safe. In production, every entry must be a public `https://` origin (no `localhost`/`127.0.0.1`) | `http://localhost:5173` |
| `NODE_ENV` | No | `development` | Runtime mode (`development`, `test`, `production`). Set to `production` on Render | `development` |

> **Variable names matter**: the backend reads **`MONGO_URI`** (not `MONGODB_URI`) and **`CLIENT_URL`** (not `FRONTEND_URL`). `PORT` is read from `process.env.PORT` (default `5000` locally); Render injects `PORT` automatically, so do **not** set `PORT` in Render unless you have a specific reason. All `REQUIRED_VARIABLES` and JWT secret strength rules are enforced at startup in `server/src/config/env.js` — a missing or invalid variable aborts boot.

Generate strong secrets locally:

```bash
node -e "console.log(require('node:crypto').randomBytes(64).toString('hex'))"
```

#### Client (`client/.env`)

| Variable | Required | Default | Description | Example placeholder |
|---|---:|---|---|---|
| `VITE_API_URL` | **Yes in production** (optional locally) | `http://localhost:5000/api` (development only) | Base URL for Axios requests. Must include the `/api` suffix. In production builds there is **no** localhost fallback: if unset, `client/src/services/api.js` throws a clear configuration error and no localhost URL is emitted into the production bundle | `http://localhost:5000/api` (local) / `https://<your-render-service>.onrender.com/api` (prod) |

## Development commands

### MongoDB (optional Docker helper)

```bash
cd server
docker compose up -d
```

Starts MongoDB 8 (`container_name: flowpilot-mongodb`) on `localhost:27017` with persistent volume `mongodb_data`.

### Backend (`server/`)

```bash
npm run dev     # Start API with nodemon
npm start       # Start API with node
npm test        # Run backend tests (node --test)
```

### Frontend (`client/`)

```bash
npm run dev     # Start Vite dev server on http://localhost:5173
npm run build   # Build production bundle to client/dist/
npm run preview # Preview built bundle locally
npm run lint    # Run oxlint across src/
```

## API overview

Complete endpoint documentation (parameters, request/response shapes, cookie flags, and error codes) is in [`docs/API.md`](docs/API.md).

- **Health**: `GET /api/health`
- **Auth** (`/api/auth`):
  - `POST /api/auth/register`
  - `POST /api/auth/login`
  - `POST /api/auth/refresh`
  - `POST /api/auth/logout`
  - `GET /api/auth/me` *(auth)*
  - `POST /api/auth/forgot-password` *(rate-limited: 10 req / 15 min per IP)*
  - `POST /api/auth/reset-password/:token`
- **Plans** (`/api/plans`):
  - `GET /api/plans`
- **Subscriptions** (`/api/subscriptions`):
  - `GET /api/subscriptions/me` *(auth)*
  - `POST /api/subscriptions/upgrade` *(auth; non-production simulation only)*
- **Websites** (`/api/websites`, all *auth*):
  - `POST /api/websites`
  - `GET /api/websites`
  - `GET /api/websites/:id`
  - `PATCH /api/websites/:id`
  - `DELETE /api/websites/:id`

## Core application flows

### Authentication flow
1. **Register** (`POST /api/auth/register`): Zod validates and strips extra fields (e.g., `role`). Duplicate email returns `409 EMAIL_EXISTS`. Password is hashed via `User` `pre('save')` hook (`bcryptjs`, 12 salt rounds). Auth cookies are **not** set on register; the user is redirected to `/login`.
2. **Login** (`POST /api/auth/login`): Verifies password and `isActive`. Signs access JWT (`{ sub, role }`) and refresh JWT (`{ sub, jti, tokenType: 'refresh' }`, `HS256`), persists only the SHA-256 hash of the refresh token in `RefreshToken`, and sets HTTP-only `accessToken` (`path: '/'`) and `refreshToken` (`path: '/api/auth'`) cookies.
3. **Session bootstrap**: On app load, `AuthContext` calls `GET /api/auth/me` silently (`401`/`403` clears session; transient network/5xx errors do not clear an existing session).
4. **Protected API calls**: `authenticate` accepts `Authorization: Bearer <token>` first, then the `accessToken` cookie, verifies the JWT, loads the user, and rejects missing/disabled users (`401` / `403 ACCOUNT_DISABLED`).
5. **Silent refresh**: On `401` from non-auth endpoints, the Axios interceptor triggers a single shared `POST /api/auth/refresh` promise and retries the original request once. On refresh rejection (`401`/`403`), the backend clears cookies and `AuthContext` clears local session state.
6. **Logout** (`POST /api/auth/logout`): Idempotently revokes the refresh token hash (even if expired) and clears both cookies.
7. **Password reset**: `POST /api/auth/forgot-password` always returns a generic `200` message and stores a SHA-256 hash with a 15-minute expiry. `POST /api/auth/reset-password/:token` atomically consumes the token (single-use), hashes the new password via `save()`, revokes all active refresh tokens for that user, and clears auth cookies.

### Website management flow
1. All `/api/websites` endpoints require authentication via `router.use(authenticate)`.
2. `createWebsiteSchema` and `updateWebsiteSchema` use `z.strictObject` so server-controlled fields (`user`, `normalizedUrl`, `verificationStatus`, `lastAuditAt`) are rejected.
3. Before acquiring any DB lock, `urlSafety.js` validates syntax, scheme (`http`/`https`), absence of embedded credentials, host allowlist/blocklist, IPv4/IPv6 CIDR blocklists (including IPv4-mapped, NAT64, and 6to4 unwrapping), and DNS resolution (all returned records must be public, 5s timeout).
4. On create: a fast-path duplicate check ensures duplicate URLs return `409 WEBSITE_EXISTS` even at the plan limit; then a short-lived per-user lease lock on the user's `Subscription` document (30s lease, 15s wait) serializes duplicate check + `checkWebsiteLimit` (counting real `Website` documents) + insert.
5. On update: queries are scoped to `{ _id, user: req.user._id }`. Whenever `url` is provided, URL safety and normalization re-run; `verificationStatus` is reset to `'pending'` only when the normalized URL actually changes.
6. On delete: deletes strictly by `{ _id, user: req.user._id }`; invalid IDs, missing records, and other users' records all return `404 WEBSITE_NOT_FOUND`.

### Dashboard data flow
`DashboardPage.jsx` loads three endpoints concurrently via `Promise.allSettled()`:
- `GET /api/websites` (`websiteService.list()`)
- `GET /api/subscriptions/me` (`subscriptionService.getCurrent()`)
- `GET /api/plans` (`subscriptionService.getPlans()`)

All KPIs (`Total websites`, `Active websites`, `Verified websites`, `Needs attention = failed + inactive`) and the status/verification breakdowns are computed on the client via `computeWebsiteStats()` from the real websites array. Recent websites displays the latest 5 items (backend returns newest first). When `websites` has not loaded successfully (`null`), the UI renders `—` and unavailable notices rather than synthetic zeros.

### Subscription management
Plan definitions live solely in `server/src/config/plans.js`:

| Plan | `id` | `maxWebsites` | `monthlyAudits` |
|---|---|---:|---:|
| Free | `free` | 1 | 5 |
| Pro | `pro` | 10 | 100 |
| Business | `business` | 50 | 500 |

- `GET /api/subscriptions/me` lazily creates a default `free` subscription on first access, resets stale monthly usage periods in UTC, lazily marks expired active subscriptions as `expired`, resolves `effectivePlan` (falling back to `free` if not entitled), and mirrors `effectivePlan` to `User.subscriptionPlan`.
- `SubscriptionPage.jsx` combines `GET /api/subscriptions/me`, `GET /api/plans`, and `GET /api/websites` (since the subscription API does not return website count).
- `POST /api/subscriptions/upgrade` is restricted to non-production environments and is intentionally not wired to any frontend UI button.

## Important technical decisions

1. **HTTP-only access and refresh cookies**: Auth tokens are stored in `httpOnly` cookies rather than `localStorage`, preventing JavaScript/XSS access to token values. Cookie attributes adapt by environment (`secure: true, sameSite: 'none'` in production; `secure: false, sameSite: 'lax'` locally). The `refreshToken` cookie is scoped to `path: '/api/auth'` so it is only sent on auth routes, limiting exposure.
2. **Refresh-token rotation**: Only SHA-256 hashes of refresh tokens are persisted in MongoDB (never raw JWTs), with a TTL index for cleanup. On `POST /api/auth/refresh`, an atomic compare-and-swap transitions `isRevoked: false` → `true` and records `replacedByTokenHash` before inserting the successor token hash. This works on standalone MongoDB (without replica-set transactions), prevents two concurrent requests from both winning rotation, distinguishes concurrent in-flight overlaps from later replays, and revokes the user's active refresh tokens when a genuine replay is detected.
3. **Axios interceptors (`client/src/services/api.js`)**: Configured with `withCredentials: true` and a 15s timeout. On `401` from non-auth endpoints, a module-level `refreshPromise` deduplicates concurrent refresh attempts so multiple parallel calls share one `/auth/refresh` request, then each original request retries once (`_retry = true`). Auth endpoints are excluded to prevent infinite loops. Only explicit `401`/`403` from refresh (or `403 ACCOUNT_DISABLED`) clears the local session; transient network or 5xx errors keep the user signed in.
4. **Protected routes (`client/src/routes/`)**: `ProtectedRoute` waits for `isBootstrapping` before redirecting unauthenticated visitors to `/login` (preserving `location` in router state for post-login redirect). `PublicOnlyRoute` redirects authenticated users away from auth pages to `/dashboard`.
5. **Role-based authorization**: The backend `User` schema defines `role: ['user', 'admin']` (default `'user'`), embeds `role` in the access JWT payload, and strips unvalidated fields (including `role`) via Zod validation middleware so clients cannot self-escalate on registration. On the frontend, `RoleRoute.jsx` implements role-gated routing against `'user'`/`'admin'` (redirecting unauthorized users to `/dashboard`). However, **no backend role-check middleware and no active `<RoleRoute>` routes are currently mounted** because all implemented endpoints operate on the authenticated user's own resources.
6. **Website ownership validation**: `user` is always assigned from `req.user._id` on create, and strict Zod schemas reject client-supplied `user`/`userId`/`owner` fields. Every read, update, and delete query filters by both `{ _id: websiteId, user: req.user._id }`. Invalid ObjectIds, missing records, and records owned by another user all return the same `404 WEBSITE_NOT_FOUND` response to avoid leaking resource existence.
7. **URL validation and SSRF protection (`server/src/utils/urlSafety.js`)**: Validation runs server-side on every create/update path without issuing HTTP requests to target URLs. It blocks non-HTTP(S) schemes, embedded credentials, control characters, unqualified/internal hostnames, blocked suffixes, non-public IPv4/IPv6 CIDR ranges (including IPv4-mapped `::ffff:`, NAT64 `64:ff9b::`, and 6to4 `2002::` transition prefixes), numeric TLDs, and DNS answers where *any* resolved record is non-public (mitigating round-robin DNS rebinding). DNS failures and timeouts (5s) fail closed with generic messages that do not echo internal IPs.
8. **Dashboard statistics calculation**: Computed directly in `DashboardPage.jsx` from the `GET /api/websites` payload using `useMemo` rather than maintaining duplicated aggregate counters or mocking values. This guarantees counts match the real website list and cleanly distinguishes loading/error states (`null` → `—`) from a legitimate zero (`[]` → `0`).
9. **Partial API failure handling**: Both `DashboardPage.jsx` and `SubscriptionPage.jsx` fetch independent resources with `Promise.allSettled()`. If one endpoint fails while another succeeds, available data stays visible, unavailable metrics display `—`/fallback text instead of misleading zeros, and a warning banner/toast notifies the user with a Retry action. Fatal full-page errors only appear when primary data fails during initial load.
10. **Subscription usage calculations**: Plan limits and monthly audit windows are resolved strictly on the server in UTC calendar months (`getUsagePeriod`). Stale windows reset lazily using an atomic compare-and-swap keyed on the previous `usagePeriodStart`, preventing concurrent resets from wiping newly consumed audits. Audit consumption uses atomic conditional `$inc` (`auditsUsedThisMonth <= monthlyAuditLimit - amount`) so concurrent calls cannot exceed quota. Website creation limits are enforced inside a per-user lease lock (`websiteLockToken`/`websiteLockUntil`) counting live `Website` documents so counter drift and race conditions are avoided even on standalone MongoDB.

## Testing instructions

### Backend tests (`server/`)

Tests use `node --test` and Supertest. If `TEST_MONGO_URI` is not set, each test file attempts to start `mongodb-memory-server`. If `mongodb-memory-server` cannot spawn its binary in your environment, provide a reachable MongoDB via `TEST_MONGO_URI` (each suite uses a unique temporary database `flowpilot_test_<pid>_<timestamp>` and drops it on teardown):

```powershell
# PowerShell example using local MongoDB
cd server
$env:TEST_MONGO_URI='mongodb://127.0.0.1:27017/flowpilot_test'
npm test
```

> **Note**: `server/tests/website.test.js` performs live DNS lookups for public domains (`example.com`, `example.org`, `www.example.net`, `iana.org`). Running the full suite requires outbound DNS resolution.

### Frontend checks (`client/`)

```bash
cd client
npm run build   # Production build verification
npm run lint    # Static lint checks (oxlint)
```

No automated frontend test suite is configured in `client/package.json`.

## Final quality verification results

Verified locally in this workspace after deployment preparation (Node `v24.18.0`, npm `11.16.0`; **no** deployment to Vercel/Render/Atlas was performed):

- **Frontend production build** (`client`, `npm run build`): **PASS** (`vite v8.4.6`, `dist/` generated cleanly, entry JS `415.37 kB` / `129.33 kB` gzip).
  - Also verified with `VITE_API_URL=https://api.example.com/api/`: **PASS**, and the production bundle embeds the configured URL (trailing slash normalized at runtime) and contains **no** `localhost:5000`.
  - Plain production build with `VITE_API_URL` unset also builds cleanly (as Vercel would do before env setup) and contains **no** `localhost:5000` fallback string (`import.meta.env.DEV` fallback eliminated); running such a bundle throws an explicit `VITE_API_URL is not configured...` error until `VITE_API_URL` is provided and rebuilt. The only `localhost` strings remaining in `dist` are internal URL-parsing bases inside React Router/Axios (`http://localhost`), not API endpoints.
- **Frontend linter** (`client`, `npm run lint` / `oxlint`): **PASS** (exit code `0`, `0` warnings, `0` errors; installed oxlint `1.100.0` verified to flag intentional lint violations in a separate probe test).
- **Backend test suite** (`server`, `npm test` with `TEST_MONGO_URI='mongodb://127.0.0.1:27018/flowpilot_deploy_test'` against a temporary Docker `mongo:7` container):
  - **75 / 75 PASS**, `0` failed, `0` skipped (`76.86s`, exit code `0`).
  - `mongodb-memory-server` cannot spawn its binary in this environment (`spawn UNKNOWN`), so `TEST_MONGO_URI` was supplied. Tests created unique temporary databases and dropped them on teardown; the pre-existing local MongoDB container on port `27017` was left untouched and the temporary `27018` container was removed afterward.
- **Deployment config & code syntax checks**:
  - `client/vercel.json`: valid JSON, expected Vite settings and SPA rewrite.
  - `render.yaml`: parsed successfully with PyYAML `safe_load`; keys/values match the Render Blueprint schema (`rootDir: server`, `npm ci`, `npm start`, `healthCheckPath: /api/health`, `autoDeploy: false`, secret env vars `sync: false` with no placeholder secret values).
  - `node --check` passed on all modified server entry/config files (`server.js`, `src/app.js`, `src/config/env.js`, `src/middleware/authMiddleware.js`).
  - `env.js` child-process validation matrix: 8/8 scenarios passed (missing/wildcard/non-HTTPS/localhost/path-bearing `CLIENT_URL` rejected in production; single/multi/trailing-slash origins accepted and normalized; dev default preserved).
- **Live `NODE_ENV=production` server smoke test** (real `server.js` process against temporary Docker MongoDB on `127.0.0.1:27018` and a temporary `PORT=5099`, run from an isolated working directory so `server/.env` was never read):
  - Server connected to MongoDB and listened on `process.env.PORT`.
  - `GET /api/health` returned `200` with `database: "connected"`, exact `Access-Control-Allow-Origin` reflection, and `Access-Control-Allow-Credentials: true`; disallowed origin received no allow-origin header.
  - Register returned `201` with no cookies; login returned `200` with `accessToken` (`HttpOnly; Secure; SameSite=None; Path=/`) and `refreshToken` (`HttpOnly; Secure; SameSite=None; Path=/api/auth`) cookies.
  - `POST /api/auth/refresh` rotated cookies (`200`), `GET /api/auth/me` worked with the rotated cookie, `POST /api/subscriptions/upgrade` returned `403 UPGRADE_SIMULATION_DISABLED`, and `POST /api/auth/logout` cleared both cookies with matching flags (`/api/auth/me` then returned `401`).
  - Smoke-test database was dropped afterward. `SIGINT`/`SIGTERM` handlers were code-reviewed (re-entrancy guard, 10s timeout, `mongoose.connection.close()`), but POSIX signal delivery was not tested via `child.kill('SIGTERM')` on Windows because Windows terminates Node processes without delivering POSIX signals.
- **Environment / secret / Git hygiene checks**:
  - `server/.env` SHA-256 hash and mtime unchanged (never read or modified); `client/.env` does not exist and was not created.
  - `git check-ignore` confirmed `.env`, `.env.*`, `node_modules/`, `dist/`, and `.vercel/` are ignored; `git ls-files` confirms no `.env` files are tracked.
  - Secret scan across all tracked and untracked non-ignored project files found no connection-string credentials, private keys, or token prefixes.
  - No commit, push, or external service creation/deployment was performed.
- **Frontend automated tests**: **NOT CONFIGURED** (no test script in `client/package.json`).

## Production deployment guide (Vercel + Render + MongoDB Atlas)

This repository includes deployment configuration files, but **nothing has been deployed automatically**. You must create the Atlas cluster, Render web service, and Vercel project yourself in their dashboards (or via their official CLIs), push the code to your own Git repository, and set the secret environment variables listed below.

### Files prepared in this repository vs. manual dashboard steps

**Prepared in the repository (no dashboard action needed for these files):**
- `client/vercel.json` — pins `framework: "vite"`, `installCommand: "npm ci"`, `buildCommand: "npm run build"`, `outputDirectory: "dist"`, and an SPA rewrite `{ "source": "/(.*)", "destination": "/index.html" }` so direct navigation and refreshes work on `/login`, `/register`, `/forgot-password`, `/reset-password/:token`, `/dashboard`, `/websites`, `/subscription`, and `/profile`. Static assets in `dist/` are served by Vercel before the SPA fallback rewrite.
- `render.yaml` (repo root) — Render Blueprint defining one Node web service (`rootDir: server`, `buildCommand: npm ci`, `startCommand: npm start`, `healthCheckPath: /api/health`, `autoDeploy: false`), non-secret defaults (`NODE_ENV=production`, `ACCESS_TOKEN_EXPIRES_IN=15m`, `REFRESH_TOKEN_EXPIRES_IN=7d`), and `sync: false` placeholders (`MONGO_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `CLIENT_URL`) that you must fill in manually in Render.
- `.gitignore` (root) and updated `client/.gitignore` — ensure `.env` and `.env.*` (except `.env.example`), `.vercel/`, logs, `node_modules/`, and `dist/` are not committed.
- Backend/frontend code hardening for production:
  - `server/src/config/env.js` — explicit `CLIENT_URL` origin allowlist validation (supports comma-separated origins, strips trailing slashes via `URL.origin`, rejects `*`, paths, and non-HTTPS/localhost origins in production). `env.clientUrl` remains the first origin string (used for reset links); `env.corsOrigins` holds the full allowlist.
  - `server/src/app.js` — `trust proxy = 1` and credentialed CORS restricted to `env.corsOrigins` (no wildcard).
  - `server/server.js` — re-entrancy-guarded `SIGINT`/`SIGTERM` graceful shutdown closing HTTP server then Mongoose connection, with a 10-second forced-exit timeout. The server only calls `listen` after `connectDB()` succeeds and exits with code 1 on startup failure.
  - `server/src/middleware/authMiddleware.js` — access-token JWT verification explicitly pins `algorithms: ['HS256']` (matching refresh tokens).
  - `client/src/services/api.js` — `VITE_API_URL` required in production builds (localhost fallback only in `vite` dev mode); trailing slashes trimmed.
  - `server/package.json` and `client/package.json` — `engines.node` set to `^20.19.0 || >=22.12.0` (satisfies Vite 8 and Mongoose 9 engine requirements).

**You must do manually (not performed by these files):**
1. Push the repository to your GitHub/GitLab account (do **not** commit real `.env` files).
2. Create and configure a MongoDB Atlas project, cluster, database user, and network access list.
3. Create a Render Web Service (from `render.yaml` Blueprint or manually with the settings below) and enter its secret env vars.
4. Create a Vercel Project from `client/` and set `VITE_API_URL`.
5. Update Render `CLIENT_URL` with the final Vercel URL (and redeploy backend after changing env vars).
6. If using custom domains, add them in Vercel/Render and update `VITE_API_URL` and `CLIENT_URL` accordingly.

### Step 1 — Create a MongoDB Atlas database

1. Sign in at [MongoDB Atlas](https://cloud.mongodb.com/), create (or select) an **Organization** and **Project** (e.g., `FlowPilot`).
2. Click **Build a Database** (or **Clusters → Create**) and choose a cluster tier (e.g., free shared tier for testing, or a paid dedicated tier for production SLAs/regional choice). Pick a cloud provider and region **close to your Render service region** to minimize latency.
3. When prompted for **Security / Connectivity** (or open **Database Access** from the left sidebar):
   - Add a **Database User** with a strong generated password (store it in a password manager; you will not be able to view it again).
   - Grant least-privilege built-in role **`readWrite` on a specific database** (e.g., database name `flowpilot`), **not** `atlasAdmin` and not access to `admin`/`local`.
4. Obtain the connection string:
   - Click **Connect** on your cluster → **Drivers** → choose **Node.js** (or **Connect using connection string**).
   - You will get a URI of the form:
     `mongodb+srv://<db-username>:<db-password>@<cluster-host>/<database-name>?retryWrites=true&w=majority`
   - Replace `<db-username>` and `<db-password>` with the Atlas database user credentials. **If the password contains `@`, `:`, `/`, `#`, `%`, `?`, or other reserved URL characters, percent-encode it** (e.g., run `encodeURIComponent('your-password')` in Node) before placing it in the URI.
   - Ensure `/<database-name>` is set to your app database (e.g., `/flowpilot`) — Mongoose connects to the database in the URI path; if omitted, MongoDB defaults to `test`.
   - `mongodb+srv://` uses TLS by default. Never paste this string into frontend code, Vercel env vars, or committed files.
5. Configure **Network Access** safely (**Network Access** in the Atlas sidebar → **Add IP Address**):
   - **Render outbound IP addresses**: In Render, open your Web Service → **Settings** (or **Networking** / **Connect → Outbound IPs**, depending on dashboard layout) to find the static outbound IP address(es) for your service/region. Add those specific IP(s) as `/32` CIDR entries in Atlas Network Access. Note: Render outbound IP behavior/allowlisting depends on Render plan and service type; shared free services may share outbound NAT IPs with other Render customers. Check Render's current outbound-IP documentation for your plan.
   - **Temporary `0.0.0.0/0` (Allow access from anywhere)**: Acceptable only as a short-lived troubleshooting step to isolate whether a connection failure is IP-allowlist related. **Security implications**: `0.0.0.0/0` allows connection attempts from *any* IP on the internet. Your database user password and TLS encryption still protect the data, but brute-force/password-spraying, credential-stuffing (if the DB password was reused or leaked), and exploit attempts become possible from anywhere. If you temporarily enable `0.0.0.0/0` to diagnose connectivity, switch back to specific IP ranges immediately afterward and use a strong, unique database password with `readWrite` limited to your app database.
   - Optionally add your own current public IP (`<your-ip>/32`) for local development against Atlas.
6. Verify the backend database connection after deploying Render (Step 4 below): Render logs show `MongoDB connected: <cluster-host>` (host only, never credentials), and `GET /api/health` returns `"database": "connected"`. In Atlas, **Metrics → Connections** also shows active client connections.

### Step 2 — Deploy the backend on Render

Choose **one** of the two equivalent ways to create the service:

- **Option A — Blueprint (`render.yaml`)**:
  1. In Render Dashboard: **New → Blueprint**, connect your Git repository.
  2. Render detects root `render.yaml` (`rootDir: server`, `buildCommand: npm ci`, `startCommand: npm start`, `healthCheckPath: /api/health`, `autoDeploy: false`).
  3. Render prompts for every `sync: false` environment variable. Fill them in (see Step 3), then create the Blueprint. Choose your plan and region in the Render UI.
  4. Because `autoDeploy: false` is set in `render.yaml`, later `git push` commits will **not** trigger automatic redeploys until you deploy manually or re-enable auto-deploy in Render settings.

- **Option B — Manual Web Service (equivalent settings)**:
  1. **New → Web Service**, connect your Git repository.
  2. Configure:
     - **Root Directory**: `server`
     - **Runtime**: `Node`
     - **Build Command**: `npm ci` (there is no build/compile step; the backend is plain Node ES modules)
     - **Start Command**: `npm start` (runs `node server.js`)
     - **Health Check Path**: `/api/health`
     - **Auto-Deploy**: Off (recommended until you are ready for push-to-deploy)
  3. Set environment variables as described in Step 3, then create the service.

> **How Render settings map to code**: `server/package.json` defines `"start": "node server.js"` and no `"build"` script, so do not configure `npm run build` on Render. `server.js` calls `app.listen(env.port)` where `env.port` comes from `process.env.PORT` (injected automatically by Render) and binds on all interfaces. If `connectDB()` fails at startup, `server.js` logs only `error.message` and exits with status `1`, so Render marks the deploy as failed instead of serving broken traffic.

### Step 3 — Configure Render environment variables

Set these in **Render Dashboard → your Web Service → Environment → Environment Variables**:

| Key | Value placeholder | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Required for `secure: true` + `sameSite: 'none'` cookies, generic 500 errors, and disabling upgrade simulation. Pre-set in `render.yaml`. |
| `MONGO_URI` | `mongodb+srv://<user>:<encoded-password>@<cluster-host>/flowpilot?retryWrites=true&w=majority` | **Secret.** The exact variable read by `env.js`. **Do not name it `MONGODB_URI`** — the code does not read `MONGODB_URI`. Mark as secret/sensitive in Render. |
| `JWT_ACCESS_SECRET` | `<64-byte random hex string>` | **Secret.** Minimum 32 bytes; generate with `node -e "console.log(require('node:crypto').randomBytes(64).toString('hex'))"`. |
| `JWT_REFRESH_SECRET` | `<different 64-byte random hex string>` | **Secret.** Minimum 32 bytes and **must differ** from `JWT_ACCESS_SECRET`. Generate separately. |
| `ACCESS_TOKEN_EXPIRES_IN` | `15m` | Positive duration (`ms`, `s`, `m`, `h`, `d`, or integer seconds). Pre-set in `render.yaml`. |
| `REFRESH_TOKEN_EXPIRES_IN` | `7d` | Positive duration. Pre-set in `render.yaml`. |
| `CLIENT_URL` | `https://<your-vercel-project>.vercel.app` | **Required in production.** Your exact frontend origin (`https://...`, no trailing path, trailing slash tolerated). Do **not** name it `FRONTEND_URL`. To allow multiple exact origins (e.g. a custom domain plus the Vercel default domain), separate them with commas: `https://app.example.com,https://<your-vercel-project>.vercel.app`. The first origin is used in password-reset links. |
| `PORT` | *(leave unset)* | Render injects `PORT` automatically. `env.js` validates it (1–65535) and defaults to `5000` only when unset. |

Never add `MONGO_URI` or `JWT_*` secrets to Vercel: every `VITE_*` variable in Vercel is compiled into publicly downloadable JavaScript.

After saving environment variables on Render, trigger a manual **Deploy → Deploy latest commit** (or **Manual Deploy → Clear build cache & deploy** if changing dependencies).

### Step 4 — Verify the Render backend and health endpoint

Once the Render deploy shows **Live**:

1. Open `https://<your-render-service>.onrender.com/api/health` in a browser or run:
   ```bash
   curl -i https://<your-render-service>.onrender.com/api/health
   ```
2. Expected response (`200 OK`):
   ```json
   {
     "success": true,
     "message": "FlowPilot API is running",
     "data": {
       "status": "ok",
       "database": "connected",
       "timestamp": "<ISO timestamp>"
     }
   }
   ```
   - Confirm `data.database` is `"connected"`, not `"disconnected"`.
   - **Health semantics**: `/api/health` always returns HTTP `200` with `data.database` reflecting `mongoose.connection.readyState` (`"connected"` when `readyState === 1`, else `"disconnected"`). This keeps Render's HTTP health check stable while surfacing DB state in the payload; at process startup, `server.js` never opens the HTTP port until MongoDB connects successfully.
3. If the deploy fails or `database` is not `"connected"`, check **Render → Logs** for:
   - `Missing required environment variables: ...` → missing env var name (check exact spelling `MONGO_URI`, `ACCESS_TOKEN_EXPIRES_IN`, etc.).
   - `CLIENT_URL ...` errors → `CLIENT_URL` missing, contains `*`, has a path, or is non-HTTPS in production.
   - `MongoServerError` / `MongoNetworkError` / TLS or auth errors → wrong Atlas user/password (or unencoded special characters), wrong cluster host, or Atlas Network Access blocking Render's outbound IP. Never share full connection strings from logs/screenshots.

### Step 5 — Deploy the frontend on Vercel

1. Push your code to GitHub/GitLab (verify `git status` shows no `.env` staged or committed).
2. In Vercel Dashboard: **Add New → Project**, import the repository.
3. Configure project settings:
   - **Root Directory**: `client` (click **Edit** next to Root Directory and select `client`)
   - **Framework Preset**: **Vite** (also enforced by `client/vercel.json` `"framework": "vite"`)
   - **Install Command**: `npm ci` (from `client/vercel.json`)
   - **Build Command**: `npm run build` (runs `vite build`; also in `client/vercel.json`)
   - **Output Directory**: `dist` (Vite default; also in `client/vercel.json`)
4. Do **not** click Deploy with missing `VITE_API_URL` expecting localhost fallback — configure `VITE_API_URL` first (Step 6), or deploy and then redeploy after setting it.

### Step 6 — Configure `VITE_API_URL` on Vercel

1. In **Vercel → your Project → Settings → Environment Variables**, add:
   - **Key**: `VITE_API_URL`
   - **Value**: `https://<your-render-service>.onrender.com/api`
     - Use the exact `https://` Render domain.
     - **Include the `/api` suffix.** The Axios client calls paths such as `/auth/login` and `/websites`, and the Express app mounts them under `/api/...`. Without `/api` at the end of `VITE_API_URL`, requests go to `https://<render-host>/auth/login` and return `404 ROUTE_NOT_FOUND`.
   - **Environments**: enable **Production** (and **Preview** if preview deployments should talk to the same API — remember preview URLs have different origins that must also be listed in Render `CLIENT_URL` if enabled; simplest is Production only).
2. Save, then trigger **Redeploy** in Vercel (**Deployments → ⋯ → Redeploy**). Vite inlines `VITE_*` variables **at build time**, so changing `VITE_API_URL` in Vercel settings without rebuilding will not affect the already-built bundle.

### Step 7 — Configure the frontend origin in Render CORS

1. Copy your production frontend origin from Vercel, e.g. `https://<your-vercel-project>.vercel.app` (scheme + host only, **no** trailing path).
2. In **Render → Web Service → Environment**, set `CLIENT_URL` to that origin (or comma-separated exact origins if you use both a custom domain and the `.vercel.app` domain).
3. Save and wait for Render to finish redeploying (or trigger **Manual Deploy**).
4. Verify CORS headers directly:
   ```bash
   curl -i -X OPTIONS https://<your-render-service>.onrender.com/api/auth/login \
     -H "Origin: https://<your-vercel-project>.vercel.app" \
     -H "Access-Control-Request-Method: POST" \
     -H "Access-Control-Request-Headers: content-type"
   ```
   - Expected: `204` with `Access-Control-Allow-Origin: https://<your-vercel-project>.vercel.app` and `Access-Control-Allow-Credentials: true` (never `Access-Control-Allow-Origin: *`).
   - Repeating the request with a different `-H "Origin: https://untrusted.example.com"` must return **no** `Access-Control-Allow-Origin` header.

### Step 8 — Verify login, refresh, logout, protected routes, and SPA rewrites

In an incognito browser window with DevTools → **Network** open (preserve log enabled):

1. **SPA direct navigation & refresh**: Open each of these URLs directly and refresh (`Ctrl+R` / `Cmd+R`); each must load the React page (never Vercel's `404: NOT_FOUND`):
   - `https://<your-vercel-project>.vercel.app/login`
   - `https://<your-vercel-project>.vercel.app/register`
   - `https://<your-vercel-project>.vercel.app/dashboard`
   - `https://<your-vercel-project>.vercel.app/websites`
   - `https://<your-vercel-project>.vercel.app/subscription`
   - `https://<your-vercel-project>.vercel.app/profile`
   - Also `/forgot-password` and `/reset-password/<token>`.
2. **Protected route redirect**: While logged out, visit `/dashboard` and `/websites` directly — `ProtectedRoute` should redirect to `/login` (and redirect back after login). Visiting `/login` while logged in should redirect to `/dashboard`.
3. **Register**: Register a new account on `/register` — expected `POST .../api/auth/register` → `201` (sets **no** cookies), then redirects to `/login`.
4. **Login**: Log in — expected `POST .../api/auth/login` → `200`, `Set-Cookie` headers for `accessToken` (`Path=/`) and `refreshToken` (`Path=/api/auth`) both containing `HttpOnly; Secure; SameSite=None`. Subsequent `GET .../api/auth/me` → `200`.
5. **Refresh rotation**: In DevTools → Application → Cookies, note the `refreshToken` value (you cannot read it from JS because it is `HttpOnly`). Trigger token refresh (or let a `401` trigger the Axios interceptor's deduped `POST /api/auth/refresh`):
   - `POST .../api/auth/refresh` → `200` with **new** `accessToken` and rotated `refreshToken` cookies.
   - Replay of an old refresh token is rejected (`401 INVALID_TOKEN`) and revokes remaining active sessions (see security review notes).
6. **Protected CRUD**: On `/websites`, create a public URL (e.g., `https://example.com` — internal/private/localhost URLs are rejected by SSRF rules), edit its name/status, and delete it. Reload `/websites` to confirm persistence and per-user isolation.
7. **Logout**: Click **Sign out** — expected `POST .../api/auth/logout` → `200` with `Set-Cookie` clearing both cookies (`Expires` in the past) using matching `Path`, `Secure`, `SameSite=None` attributes. Navigating back to `/dashboard` redirects to `/login` and `GET /api/auth/me` returns `401`.

### Cookie security and CSRF considerations for cross-site deployment

On default hosting domains, the frontend (`https://*.vercel.app`) and API (`https://*.onrender.com`) are on different **sites** (different registrable domains on the Public Suffix List), not merely different origins. This has two important consequences:

1. **Cookie attributes (already implemented)**:
   - `accessToken` and `refreshToken` are set with `httpOnly: true`, `secure: true` (`SameSite=None` requires `Secure`), and `sameSite: 'none'` whenever `NODE_ENV=production`. Locally (`NODE_ENV` not `production`), cookies remain `secure: false, sameSite: 'lax'` so `http://localhost:5173` works.
   - Clearing cookies (`clearAuthCookies` in `authController.js`) uses the exact same `httpOnly`, `secure`, `sameSite` attributes and the original `path` (`/` for `accessToken`, `/api/auth` for `refreshToken` — `maxAge` is omitted on clear). It runs on **logout**, on **any refresh error**, and after **successful password reset**.
   - Frontend Axios uses `withCredentials: true` and the API uses `credentials: true` CORS with an explicit origin allowlist (never `*`).
2. **Third-party cookie blocking on default domains (important real-world caveat)**:
   - Even with `SameSite=None; Secure`, browsers treat cookies sent to `*.onrender.com` from a page on `*.vercel.app` as **third-party cookies**.
   - **Chrome / Edge** currently allow them by default (subject to user third-party cookie settings). **Safari (ITP)** and **Firefox (ETP Strict / Total Cookie Protection)** block or partition third-party cookies by default, which can break cookie login/refresh persistence on default `vercel.app` + `onrender.com` domains.
   - **Recommended production fix**: attach **custom domains under the same parent domain**, e.g. frontend `app.yourdomain.com` on Vercel and API `api.yourdomain.com` on Render. They are cross-*origin* (so explicit CORS and `withCredentials` are still required and working) but same-*site*, making cookies first-party so browsers accept them reliably. Then set `CLIENT_URL=https://app.yourdomain.com` and `VITE_API_URL=https://api.yourdomain.com/api` (rebuild Vercel). Keep `SameSite=None; Secure` in production — it works for same-site and cross-site alike and preserves security.
3. **CSRF considerations with `SameSite=None` cookies**:
   - Because `SameSite=None` cookies are attached by browsers to cross-site requests from *any* website, CORS alone is the primary browser barrier against cross-site request forgery. Note what CORS does and does not block:
     - CORS **prevents reading responses** cross-origin and **blocks preflighted requests** (`OPTIONS`) to disallowed origins. Requests with JSON bodies (`Content-Type: application/json`) or non-simple methods (`PATCH`, `DELETE`) trigger a preflight, which fails for unlisted origins — so cross-site pages cannot successfully call `/api/websites` CRUD, `PATCH`, or `DELETE` with JSON payloads from a browser.
     - CORS **does not stop "simple" cross-site requests** (such as an HTML `<form method="POST">` or `text/plain` `fetch` with no custom headers) from being *sent* — and those requests carry `SameSite=None` cookies. Our state-changing body routes (`/api/auth/login`, `/register`, `/api/websites` POST, etc.) pass bodies through `express.json()` + Zod `validate()`: non-JSON bodies parse to `{}` (or fail `strictObject` checks), so simple form posts fail `400 VALIDATION_ERROR` and cannot perform actions like login CSRF or website creation.
     - **Endpoints without body validation that remain reachable via cross-site simple POST**: `POST /api/auth/logout` (logout CSRF — victim is signed out; low severity, idempotent, no data loss) and `POST /api/auth/refresh` (triggers refresh-token rotation using the victim's cookie; sets replacement cookies on the response; does not leak tokens to the attacker). These are low-impact nuisance vectors rather than account-takeover paths, and `/reset-password/:token` additionally requires possession of a 64-hex-char secret token. `/api/subscriptions/upgrade` is disabled entirely in production (`403`).
     - No CSRF token middleware is installed (adding one would change auth request contracts). If you want defense-in-depth against logout/refresh CSRF later, the safe extension is server-side `Origin`/`Sec-Fetch-Site` verification for state-changing cookie-authenticated requests — implemented in a separate change with test updates so non-browser Bearer clients are not broken.

## Security review summary for production exposure

| Area | Status | Details |
|---|---|---|
| Cookie security | Ready (see domain caveat above) | `httpOnly`, `Secure` and `SameSite=None` in prod, `SameSite=Lax` locally; scoped `refreshToken` path `/api/auth`; matching `clearCookie` options on logout, reset, and refresh failure. Third-party cookie blocking applies on `vercel.app` ↔ `onrender.com` — custom subdomains recommended. |
| CORS | Hardened | Only exact origins in `env.corsOrigins` (from `CLIENT_URL`); `credentials: true`; `*` explicitly rejected at startup; disallowed origins get no `Access-Control-Allow-Origin`; non-browser requests without `Origin` (health checks, CLI) still work. |
| JWT verification | Pass | `jsonwebtoken` `verify()` with 32+ byte secret; `HS256` pinned for both access (`authMiddleware.js`) and refresh (`authService.js`, plus `tokenType === 'refresh'` and `jti` claims); `sub` validated as ObjectId; user looked up in DB and `isActive` enforced (`403 ACCOUNT_DISABLED`). |
| Environment validation | Pass (strengthened) | Fails fast at boot on missing `MONGO_URI`, JWT secrets (<32 bytes or equal), bad token durations, invalid `PORT`, and invalid/insecure/wildcard `CLIENT_URL` in production. |
| Password reset | Secure token flow; **no production email delivery** | 32-byte random token, only SHA-256 hash stored, 15-minute TTL, single-use atomic consumption, resets revoke all refresh tokens and clear cookies, generic response prevents user enumeration, per-IP rate limit. **Blocker for user-facing password reset in prod**: `emailService.js` intentionally does not send emails or log links when `isProduction` is true — an email provider must be integrated separately before password reset can work for real users. |
| Refresh-token rotation | Pass | SHA-256 token hashes only in MongoDB, TTL index cleanup, explicit `expiresAt` checks, atomic compare-and-swap `isRevoked: false → true` with `replacedByTokenHash` (works without replica-set transactions), reuse outside concurrent in-flight overlap revokes all active refresh tokens for the user. |
| Website ownership | Pass | `user` always set from `req.user._id`, `z.strictObject` rejects forged ownership fields, all find/update/delete filters include `user: userId`, non-owners/invalid IDs return uniform `404 WEBSITE_NOT_FOUND`. |
| SSRF / DNS protection | Pass (at validation time) | No HTTP fetch to user URLs exists today (audit runner is not implemented). URL validation blocks non-HTTP(S) schemes, credentials, localhost/internal suffixes, private/loopback/link-local/CGNAT/multicast/reserved IPv4/IPv6 ranges (including IPv4-mapped, NAT64, 6to4), and rejects if *any* DNS answer is non-public (5s timeout, fail-closed, internal IPs not echoed). Any future HTTP fetcher must re-validate and pin the resolved IP at connection time to prevent DNS rebinding TOCTOU. |
| Production error handling | Pass | Central `errorHandler` never includes stack traces or `err.message` internals in unknown 500 responses (`"Internal server error"`, `INTERNAL_SERVER_ERROR`); known DB/JWT/JSON/413 errors map to fixed codes and messages; `helmet` enabled and `x-powered-by` disabled; JSON body limit `10kb`. |
| Rate limiting | **Partial — residual risk** | Only `POST /api/auth/forgot-password` is limited (`10` per `15` min per IP, in-memory store). With `trust proxy = 1`, it now keys on the real client IP from Render's `X-Forwarded-For` (without `trust proxy`, `express-rate-limit` v8 throws `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` behind Render's proxy and all users would share one bucket). **Remaining gaps before public exposure**: `/login`, `/register`, `/refresh`, and `/reset-password/:token` have **no rate limiting** (credential stuffing / brute-force / token rotation abuse risk), and the in-memory store resets on redeploy and is per-instance (not shared across multiple Render instances). Adding stricter limiters is recommended as a separate change with dedicated tests. |
| Trust proxy | Configured for Render | `app.set('trust proxy', 1)` trusts exactly one reverse-proxy hop (Render's load balancer), never permissive `true` (which `express-rate-limit` rejects with `ERR_ERL_PERMISSIVE_TRUST_PROXY`). Note: if you put Cloudflare or another proxy *in front of* Render, additional hops exist and `req.ip` could reflect the first untrusted proxy — revisit `trust proxy` if adding an extra CDN/proxy layer. |
| Subscription upgrade | Safe in prod | `POST /api/subscriptions/upgrade` is blocked in production with `403 UPGRADE_SIMULATION_DISABLED` by middleware and service check; Zod `strictObject` rejects forged `status`/`paymentProvider`/`endDate` fields. |

## Known limitations and remaining technical issues

- **Unused dependencies in `server/package.json`**: `axios`, `cheerio`, and `node-cron` are installed but not imported by any file in `server/` (kept unchanged to avoid unnecessary lockfile churn).
- **Production blockers / items to address before or immediately after launch depending on requirements**:
  - **Password reset emails are not sent in production** (`emailService.js` no-op in production). Account registration/login/refresh/logout work, but users cannot receive reset links until an email provider is integrated.
  - **Rate limiting coverage**: only `forgot-password` is rate-limited (`10` req / `15` min per IP, in-memory per instance). Login/register/refresh/reset-password are not rate-limited; add limits before public launch if brute-force/credential-stuffing protection is required.
  - **Third-party cookies on default domains**: Safari/Firefox may block `SameSite=None` cookies between `*.vercel.app` and `*.onrender.com`; use same-parent custom domains for reliable cross-browser sessions.
  - **CSRF posture**: `SameSite=None` cookies rely on CORS preflight + JSON body parsing for CSRF defense on data-mutating endpoints; `logout` and `refresh` remain exposed to low-impact cross-site simple POSTs (see CSRF section above).
  - No backend role-based authorization middleware is mounted yet (no admin endpoints exist).
  - `POST /api/subscriptions/upgrade` (dev-only simulation, disabled in production) allows downgrading below existing website count without blocking.
  - Future audit/crawling HTTP fetchers must mitigate DNS rebinding (TOCTOU) by pinning/validating the resolved IP at connection time.
- **Minor housekeeping**:
  - `client/README.md` is still the default Vite template README (root `README.md` is the authoritative project and deployment doc).
  - `client/src/hooks/` is currently empty.
