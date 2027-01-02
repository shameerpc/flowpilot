# FlowPilot

FlowPilot is a full-stack (MERN) SaaS application for managing websites, running automated SEO/performance/security/accessibility/content audits in the background, generating report-based AI recommendations, and enforcing subscription plan limits with Razorpay Test Mode billing.

## What is built

- **Authentication & RBAC** (`server/`, `client/`): Email + password signup/login (`bcryptjs` salt rounds `12`), HTTP-only `accessToken`/`refreshToken` cookies with atomic rotation & replay detection, forgot/reset password (single-use 15m SHA-256 token), and `user` / `admin` role-based access control (`/api/admin/*` + `/admin` UI).
- **Subscription Billing & Plan Enforcement**:
  - **Free**: `1` website, `Daily` audit schedule, **no AI suggestions** (audit report only, blocked server-side with `403 AI_NOT_AVAILABLE_ON_PLAN`).
  - **Pro** (`₹499/mo` or `₹4,990/yr` Test Mode): `10` websites, `Hourly` schedule, AI suggestions enabled.
  - **Business** (`₹1,499/mo` or `₹14,990/yr` Test Mode): **Unlimited** websites, `Every 15 min` schedule, AI suggestions + priority queue.
  - Razorpay Test Mode order creation, HMAC-SHA256 `timingSafeEqual` verification, raw-body webhook handler (`payment.captured`, `order.paid`, `payment.failed`, `subscription.charged`, `subscription.updated`, `subscription.cancelled`, `subscription.halted`) with `WebhookEvent.eventId` deduplication.
  - Automatic downgrade reconciliation: keeps the oldest `N` websites active, sets `isPausedByPlan: true` on excess sites, and clamps schedules down to the new plan's shortest interval.
- **Website Management & Audit Engine**:
  - Live URL reachability & SSRF protection (DNS/IP pinning, redirect limit `5`, timeout, body-size cap) before saving.
  - Background crawler (`axios` + `cheerio`) respecting `robots.txt`, scanning homepage + up to 5 same-origin internal pages, checking HTTPS/security headers, status code, response time, page size, `<title>`, meta description, H1/headings, image `alt` text, internal links, `robots.txt`, `sitemap.xml`, `schema.org` JSON-LD, and optional Google PageSpeed Insights.
  - Deterministic category scores (`seo`, `performance`, `security`, `accessibility`, `content`), weighted overall score (`0–100`), and structured `issues[]`.
- **Background Jobs (`node-cron`)**:
  - Render-compatible UTC scheduler (`ENABLE_CRON_JOBS=true`) using MongoDB `JobLock` lease locks to prevent duplicate/overlapping runs.
  - Idempotent `AuditRun` queue (`priority: -1, createdAt: 1` so Business runs first) with exponential backoff retries (`1m`, `5m`, `15m`, max 3 attempts).
  - Scheduled subscription expiry, expired password-reset token cleanup, and stale lock recovery.
- **AI Suggestions**: Server-side OpenAI-compatible integration (`AI_PROVIDER`: `openrouter` | `gemini` | `groq` | `openai`) sending the **structured JSON audit report** (never raw HTML) after an audit completes.
- **Audit Logs & Admin Console**: Append-only `AuditLog` with recursive secret redaction (`/audit-logs` for users; `/admin` for admins with users, websites, subscriptions, payments, audit logs, and cron `JobLock` monitoring).
- **CI**: GitHub Actions workflow ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) running client lint/build and server tests against MongoDB 8.

## Technology stack

- **Frontend (`client/`)**: React `19.3.1`, Vite `8.4.5`, React Router DOM `7.18.8`, Axios `1.23.0`, Tailwind CSS `4.3.5`, Lucide React `1.97.0`, React Hot Toast `2.6.1`, Oxlint `^1.98.0`.
- **Backend (`server/`)**: Node.js `20+` (ES modules), Express `5.3.0`, MongoDB + Mongoose `9.13.7`, `jsonwebtoken` `9.0.3`, `bcryptjs` `3.0.3`, Zod `4.6.7`, `axios` `1.23.0`, `cheerio` `1.2.0`, `node-cron` `4.7.0`, `helmet` `9.0.0`, `cors` `2.8.6`, `cookie-parser` `1.4.7`, `express-rate-limit` `8.7.6`.
- **Testing**: `node --test`, Supertest `7.3.2`, `mongodb-memory-server` `12.1.0`.

## Quick start (local in under 10 minutes)

### Prerequisites
- Node.js `20.19+` (or `22.12+`) and npm
- Docker (or a local MongoDB 7/8 instance on `127.0.0.1:27017`)

### 1. Start MongoDB

```bash
cd server
docker compose up -d
```

### 2. Configure environment files

```powershell
# Windows PowerShell (from repo root)
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
```

Generate two **different** 64-byte JWT secrets and paste them into `server/.env`:

```bash
node -e "console.log(require('node:crypto').randomBytes(64).toString('hex'))"
node -e "console.log(require('node:crypto').randomBytes(64).toString('hex'))"
```

Minimum required local edits in `server/.env`:
- `JWT_ACCESS_SECRET=<first generated hex>`
- `JWT_REFRESH_SECRET=<second generated hex>`
- *(Optional)* Set `ENABLE_CRON_JOBS=true` to run scheduled audits locally, `AI_API_KEY` + `AI_PROVIDER` for live AI suggestions, `PAGESPEED_API_KEY` for PageSpeed blending, and `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` for Razorpay Test Mode checkout.

In `client/.env`:
- `VITE_API_URL=http://localhost:5000/api`
- *(Optional)* `VITE_RAZORPAY_KEY_ID=rzp_test_...` (public key only)

### 3. Install dependencies & seed demo data

```bash
cd server
npm ci
npm run seed

cd ../client
npm ci
```

### 4. Run backend & frontend

```bash
# Terminal 1 (server/)
cd server
npm run dev

# Terminal 2 (client/)
cd client
npm run dev
```

Open `http://localhost:5173`. Backend health check: `http://localhost:5000/api/health`.

## Reviewer test credentials & test payment

### Seeded demo account (created by `npm run seed`)
- **Email**: `reviewer@flowpilot.test`
- **Password**: `FlowPilot!2027`
- **Plan**: `Pro` (includes 1 sample website `https://example.com` and 1 completed `AuditRun` so `/dashboard` and `/websites/:id` show populated data immediately).
- **Admin account**: Not seeded with a hardcoded password. To test `/admin` locally, run:
  ```powershell
  # PowerShell
  $env:SEED_ADMIN_PASSWORD='YourStrongLocalPassword!1'
  npm --prefix server run seed
  ```
  Then sign in as `admin@flowpilot.test` with the password you supplied.

### Test Mode checkout (Mock Billing default & Razorpay Test Mode)
- **Default demo mode (`BILLING_PROVIDER=mock` or Razorpay keys unset)**: Clicking Upgrade/Switch opens an in-app **Test Mode Checkout (Simulated)** modal with one-click **`Pay (Test Mode)`**, **`Simulate Failure`**, and **`Cancel`** buttons. It creates real MongoDB `Payment` + `WebhookEvent` records and executes the exact same subscription activation/downgrade state-sync logic — no real card, money, or KYC keys required.
- **Razorpay Test Mode (`BILLING_PROVIDER=razorpay` + `rzp_test_*` keys)**: Uses the real Razorpay Checkout modal with server-side HMAC-SHA256 verification:
  - **Test Card (Success)**: `4111 1111 1111 1111`, any future expiry (e.g., `12/30`), any 3-digit CVV (e.g., `123`), any OTP (`123456`).
  - **Test UPI (Success)**: `success@razorpay`
  - **Test UPI (Failure)**: `failure@razorpay`

Never use real card numbers or live Razorpay keys in Test Mode.

## Application routes & screens

| Route | Access | Purpose |
|---|---|---|
| `/login` | Public only | Email + password login |
| `/register` | Public only | Account registration |
| `/forgot-password` | Public only | Request 15-minute password reset link |
| `/reset-password/:token` | Public only | Single-use password reset form |
| `/dashboard` | Authenticated | Workspace KPIs (`Scheduled active`, `Average audit score`, `Needs attention`), recent websites, subscription card |
| `/websites` | Authenticated | Website list with optimistic Active/Inactive toggle, `Paused by plan` badge, schedule badge, score, add/edit/delete |
| `/websites/:id` | Authenticated | Website detail: plan-gated schedule selector, `Run audit` (with auto-polling), run history, structured JSON report, technical checks, pages scanned, filterable issues, AI suggestions (locked on Free) |
| `/subscription` | Authenticated | Plan cards & entitlements, `UsageBar` (`Unlimited` supported), downgrade confirmation warning, Razorpay Test Mode checkout, payment history |
| `/audit-logs` | Authenticated | User-scoped append-only activity log with filters & pagination |
| `/profile` | Authenticated | Read-only account profile (`GET /api/auth/me`) |
| `/admin` | Admin only | Admin console: overview metrics, user search/enable/disable (self-disable blocked), websites, subscriptions, payments, audit logs, cron `JobLock` status |

## Environment variable reference

### Backend (`server/.env` & Render)

| Variable | Required | Default | Description |
|---|---:|---|---|
| `PORT` | No | `5000` | HTTP port (`1–65535`). Leave unset on Render (auto-injected). |
| `NODE_ENV` | No | `development` | `development` \| `test` \| `production` |
| `MONGO_URI` | **Yes** | — | MongoDB connection string (exact name: `MONGO_URI`, not `MONGODB_URI`). |
| `JWT_ACCESS_SECRET` | **Yes** | — | Min 32-byte secret; must differ from refresh secret. |
| `JWT_REFRESH_SECRET` | **Yes** | — | Min 32-byte secret; must differ from access secret. |
| `ACCESS_TOKEN_EXPIRES_IN` | **Yes** | — | Positive duration (`15m`, `900`, etc.). |
| `REFRESH_TOKEN_EXPIRES_IN` | **Yes** | — | Positive duration (`7d`, etc.). |
| `CLIENT_URL` | **Yes in prod** | `http://localhost:5173` | Single origin or comma-separated exact CORS origins (no `*`, no paths). Production requires `https://`. First entry builds reset links. |
| `ENABLE_CRON_JOBS` | No | `false` | Set `true` to run UTC background jobs (forced off in `test`). |
| `VERIFY_URL_REACHABILITY` | No | `true` (dev/prod) | Live HEAD/GET reachability probe before saving websites (opt-in in `test`). |
| `AI_PROVIDER` | No | `openai` | `openrouter` \| `gemini` \| `groq` \| `openai` (case-insensitive; surrounding quotes/whitespace stripped). |
| `AI_API_KEY` | No | `OPENAI_API_KEY` (only when provider is `openai`) | Server-side API key matching `AI_PROVIDER`. `OPENAI_API_KEY` is never sent to non-OpenAI providers. |
| `AI_MODEL` | No | provider default | Model ID override (`openai` falls back to `OPENAI_MODEL`/`gpt-4o-mini`). |
| `AI_BASE_URL` | No | provider default | Custom OpenAI-compatible base URL (`AI_BASE_URL` overrides `OPENAI_BASE_URL`/provider URL). |
| `OPENAI_API_KEY` | No | — | Legacy OpenAI key fallback, used only if provider resolves to `openai` and `AI_API_KEY` is unset. |
| `OPENAI_MODEL` | No | `gpt-4o-mini` | Default model when `AI_PROVIDER=openai` and `AI_MODEL` is unset. |
| `OPENAI_BASE_URL` | No | `https://api.openai.com/v1` | Legacy OpenAI base URL fallback. |
| `OPENAI_TIMEOUT_MS` | No | `25000` | Request timeout (`1000–60000` ms). |
| `PAGESPEED_API_KEY` | No | — | Optional Google PageSpeed Insights API key (gracefully skipped when unset). |
| `BILLING_PROVIDER` | No | `mock` when Razorpay keys unset, else `razorpay` | Set `mock` for simulated in-app Test Mode checkout, or `razorpay` for Razorpay Checkout (`rzp_test_*`). |
| `RAZORPAY_KEY_ID` | No | — | Razorpay Test Mode key ID (`rzp_test_*`). |
| `RAZORPAY_KEY_SECRET` | No | — | Razorpay Test Mode secret (server-side only). |
| `RAZORPAY_WEBHOOK_SECRET` | No | — | Razorpay webhook HMAC-SHA256 secret (server-side only). |

### Frontend (`client/.env` & Vercel)

| Variable | Required | Default | Description |
|---|---:|---|---|
| `VITE_API_URL` | **Yes in prod** | `http://localhost:5000/api` (dev only) | Backend base URL **including `/api` suffix**. Production builds have no localhost fallback. |
| `VITE_RAZORPAY_KEY_ID` | No | — | Public Razorpay Test Mode key ID (`rzp_test_*`) only. Never put secrets in `VITE_*`. |

## API overview

Full endpoint reference: [`docs/API.md`](docs/API.md).

- **Health**: `GET /api/health`
- **Auth**: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password/:token`
- **Plans & Subscriptions**: `GET /api/plans`, `GET /api/subscriptions/me`, `POST /api/subscriptions/upgrade` *(non-production simulation only)*
- **Payments & Webhooks**: `POST /api/payments/create-order`, `POST /api/payments/mock-confirm` *(mock mode only)*, `POST /api/payments/verify`, `POST /api/payments/cancel`, `GET /api/payments/history`, `POST /api/payments/webhook` *(raw body HMAC-SHA256)*
- **Websites & Audits**: `POST/GET /api/websites`, `GET/PATCH/DELETE /api/websites/:id`, `POST /api/websites/:id/audits` (`202` enqueue only), `GET /api/websites/:id/audits`, `GET /api/websites/:id/audits/:runId`, `POST/GET /api/websites/:id/suggestions`
- **Audit Logs**: `GET /api/audit-logs`
- **Admin** (`role === 'admin'`): `GET /api/admin/overview`, `GET /api/admin/users`, `GET /api/admin/users/:id`, `PATCH /api/admin/users/:id/status`, `GET /api/admin/websites`, `GET /api/admin/subscriptions`, `GET /api/admin/payments`, `GET /api/admin/audit-logs`, `GET /api/admin/cron-status`

## Testing & checks

```bash
# Backend (uses mongodb-memory-server by default, or TEST_MONGO_URI if provided)
cd server
npm test

# Frontend lint & production build
cd ../client
npm run lint
npm run build
```

Latest verified results in this repository:
- **Backend**: **107 / 107 passed** across 9 test files (`admin`, `aiSuggestion`, `auditEngine`, `auditLog`, `auth`, `cron`, `payment`, `subscription`, `website`).
- **Frontend**: `oxlint` **0 warnings, 0 errors**; `vite build` **passed**.

## Deployment (Vercel + Render + MongoDB Atlas)

- **Backend**: Blueprint at [`render.yaml`](render.yaml) (`rootDir: server`, `buildCommand: npm ci`, `startCommand: npm start`, `healthCheckPath: /api/health`, `autoDeploy: false`). Set `MONGO_URI`, `JWT_*`, `CLIENT_URL`, and optional `ENABLE_CRON_JOBS`, `AI_*`, `PAGESPEED_API_KEY`, `RAZORPAY_*` in Render dashboard.
- **Frontend**: Config at [`client/vercel.json`](client/vercel.json) (Vite preset + SPA fallback rewrite to `/index.html`). Set `VITE_API_URL` (with `/api`) and optional `VITE_RAZORPAY_KEY_ID` in Vercel dashboard, then rebuild.

### Cross-origin cookie note (`*.vercel.app` ↔ `*.onrender.com`)

In production, `accessToken` and `refreshToken` cookies are set with `HttpOnly; Secure; SameSite=None`. Because `*.vercel.app` and `*.onrender.com` are different registrable domains, browsers treat API cookies as **third-party cookies**:
- Chrome/Edge allow them by default unless the user enables strict third-party cookie blocking (e.g., certain Incognito settings).
- Safari (ITP) and Firefox (ETP Strict) block or partition third-party cookies, which can bounce `/dashboard` back to `/login` after refresh.
- **Production recommendation**: attach **custom subdomains under the same parent domain** (e.g., `app.yourdomain.com` on Vercel and `api.yourdomain.com` on Render). They remain cross-*origin* (explicit CORS still enforced) while becoming same-*site* first-party cookies.

## Related documentation

- [`DECISIONS.md`](DECISIONS.md) — Architecture decisions, Built vs Skipped, Top 3 trade-offs, scoring weights, downgrade behavior, and 10k-user scaling plan.
- [`SECURITY.md`](SECURITY.md) — Security controls (SSRF, IP pinning, HMAC webhooks, RBAC, Free-plan AI guard) and known gaps.
- [`docs/API.md`](docs/API.md) — Endpoint-by-endpoint API reference.
