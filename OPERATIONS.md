# Perfect Bite 254 — Deployment & Operations Runbook

Everything an operator needs to run Perfect Bite 254 day to day, and everything
an engineer needs to deploy, monitor, back up, and recover the system safely.

- **Storefront:** `https://perfectbite.co.ke`
- **Stack:** Cloudflare Pages + Pages Functions (TypeScript) + Cloudflare D1 (SQLite)
- **Runtime requirement:** **Node.js `>=22.12.0`** (pinned in `.nvmrc`, `.node-version`, and `package.json` for Wrangler 4 compatibility)

---

## 1. Architecture & Non-Negotiable Invariants

| Layer | Path | Responsibility |
| --- | --- | --- |
| Storefront & portals | `src/` → `dist/assets/` | Vanilla ES modules: storefront, fast `/order` menu, checkout, live tracker, `/staff` board, `/admin` console. |
| Edge router & SSR | `functions/[[path]].ts`, `functions/lib/seo.ts` | Routes `/api/*`, serves `/sitemap.xml` and `/merchant-feed.xml`, server-renders public pages, serves `noindex` shells for private routes, and attaches security headers. |
| Security & origin guard | `functions/lib/http.ts`, `public/_headers` | Byte-identical narrow `Content-Security-Policy` on static and SSR responses; exact-origin `assertSameOrigin()` in `production` / `preview`. |
| Money & state machine | `functions/lib/orders.ts`, `functions/lib/paystack.ts` | Server-side cart/fee/coupon pricing, M-Pesa STK Push, OTP submission, direct transaction verification, HMAC-SHA512 webhooks, receipt claims, cancellations, and refunds. |
| Database | `migrations/0001..0006_*.sql`, `migrations/seeds/` | Idempotent D1 schema migrations plus separate `0002_prod_seed.sql` and `0002_demo_seed.sql`. |

**Core invariants:**
1. **Server-only pricing:** Subtotals, estate delivery fees, and coupon discounts (`pct` or `fixed`, `min_spend`, `max_uses`, `expires_at`) are always computed in `functions/`.
2. **Payment-locked dispatch:** Orders move `0 Received → 1 Cooking → 2 Pack ready → 3 Payment confirmed → 4 Out for delivery → 5 Delivered`. Neither staff nor owner can dispatch (`→ 4`) an unpaid order.
3. **Separated analytics:** Submitting checkout fires `order_placed` (`OrderPlaced` / `PlaceAnOrder`). `purchase` (`Purchase` / `CompletePayment`) fires strictly once after verified payment (`status >= 3 && receipt`), deduplicated across polls and reloads.

---

## 2. Demo vs Production Environment Separation

`wrangler.toml` defines isolated environments so the client pitch build remains
available at any time without ever polluting production or leaving demo doors
open on the live storefront:

| Setting | Pitch / Demo (`[env.demo]`) | Production (`[env.production]`) |
| --- | --- | --- |
| `ENVIRONMENT` | `"demo"` | `"production"` |
| `DEMO_MODE` | `"true"` | `"false"` |
| D1 database | `perfectbite-demo` | `perfectbite-prod` |
| Seed file | `migrations/seeds/0002_demo_seed.sql` | `migrations/seeds/0002_prod_seed.sql` |
| Demo bar & `/api/demo/reset` | Enabled | Stripped / returns `404` |
| `/api/orders/:id/approve` | Enabled for pitch walkthrough | Returns `404` |
| Default administrator `admin` / `0000` | Enabled (demo only) | Enabled by migration `0007` — **change the password immediately** |
| `assertSameOrigin()` | Permits local loopback / preview hosts | Enforces exact `Origin === request.origin` (`localhost` & `.e2b.app` rejected with `403`) |

### Deploying the Pitch / Demo Environment

```bash
nvm use   # Node >= 22.12.0
npm ci

# 1. Create dedicated demo D1 database once and paste its UUID under [env.demo] in wrangler.toml
npx wrangler d1 create perfectbite-demo

# 2. Apply migrations + demo seed to perfectbite-demo
npx wrangler d1 migrations apply perfectbite-demo --env demo --remote
npx wrangler d1 execute perfectbite-demo --env demo --remote --file migrations/seeds/0002_demo_seed.sql

# 3. Set demo session secret
openssl rand -base64 48 | npx wrangler pages secret put SESSION_SECRET --project-name perfectbite --env preview

# 4. Deploy pitch preview
npm run deploy:demo
```

### Deploying Production (`perfectbite.co.ke`)

`npm run deploy:prod` automatically runs `tools/preflight.mjs --prod` before
building or deploying. Preflight **aborts** if Node `< 22.12.0`, if
`[env.production]` still has the placeholder UUID `00000000-0000-0000-0000-000000000000`,
if `DEMO_MODE` is `"true"`, or if static and SSR CSP headers drift.

```bash
nvm use   # Node >= 22.12.0
npm ci

# 1. Create the dedicated production D1 database and update [[env.production.d1_databases]] database_id in wrangler.toml
npx wrangler d1 create perfectbite-prod

# 2. Apply schema migrations + clean production seed (0 orders, 0 sample reviews)
npm run db:migrate:prod
npm run db:seed:prod

# 3. Configure production secrets (never stored in git)
openssl rand -base64 48 | npx wrangler pages secret put SESSION_SECRET --project-name perfectbite
npx wrangler pages secret put PAYSTACK_SECRET_KEY --project-name perfectbite
# Legacy owner PIN (optional — the account console does not need it)
# node tools/pin-hash.mjs 'YOUR_STRONG_6_DIGIT_PIN'
# npx wrangler pages secret put OWNER_PIN_HASH --project-name perfectbite
# Optional instant search-engine ping key:
npx wrangler pages secret put INDEXNOW_KEY --project-name perfectbite

# 4. Run full test + production preflight + deploy
npm test
npm run deploy:prod
```

> **First sign-in:** migration `0007` seeds the administrator account
> **`admin` / `0000`**, so `/admin` works immediately on a fresh database. Sign in,
> then go to **`/admin → Staff accounts → Reset password`** and replace `0000`
> before you announce the shop. Resetting a password, disabling an account or
> deleting it ends every open session for that account on the next request.
> The legacy `OWNER_PIN_HASH` / `POST /api/admin/setup` flow still exists for
> compatibility but the dashboards no longer use it.

---

## 3. Payment Onboarding & Webhook Verification (Paystack M-Pesa)

### 3.1 Paystack Kenya M-Pesa Onboarding Checklist

1. **Activate Paystack Kenya Business Account:**
   - Complete business KYC in Paystack Dashboard (**Settings → Compliance**): Certificate of Registration/Incorporation, KRA PIN, director ID, and Kenyan settlement bank or M-Pesa Till/Paybill payout account.
   - Under **Settings → Preferences → Payment Channels**, enable **Mobile Money (M-Pesa)**.
2. **Configure Live API Keys:**
   - Copy the **Live Secret Key** (`sk_live_...`) from **Settings → API Keys & Webhooks**.
   - Store it in Cloudflare Pages secrets:
     ```bash
     npx wrangler pages secret put PAYSTACK_SECRET_KEY --project-name perfectbite
     ```
3. **Configure & Verify the Signed Webhook:**
   - In Paystack Dashboard → **Settings → API Keys & Webhooks → Live Webhook URL**, set:
     ```
     https://perfectbite.co.ke/api/webhooks/paystack
     ```
   - `functions/lib/routes/track.ts` verifies every incoming webhook before touching D1:
     - Computes `HMAC-SHA512` over the raw request body using `PAYSTACK_SECRET_KEY` and compares against `x-paystack-signature` in constant time.
     - Ignores any event other than `charge.success`.
     - Verifies `currency === 'KES'` and `amount === order.total * 100` (exact to the shilling; underpayments are logged to `audit_log` as `payment.webhook.mismatch` and never mark the order paid).
     - Enforces partial `UNIQUE` uniqueness on `orders.receipt` so replayed webhooks are idempotent.

### 3.2 End-to-End Live Payment Verification

1. Place a real test order on `https://perfectbite.co.ke/order`.
2. Sign in to `/staff` with a staff account and move the ticket to `Ready — awaiting payment` (the server records the transition and the expected time).
3. Open the customer tracker URL `/track/PB-xxxx?t=...` and tap **Pay with M-Pesa**.
4. Confirm the Safaricom STK Push prompt arrives on the handset, enter M-Pesa PIN, and verify:
   - Tracker transitions to **`3 Payment confirmed`** within ~4 seconds and displays the M-Pesa receipt code.
   - In **`/admin → Audit`**, confirm `payment.stk.initiated` followed by `order.paid` (`paystack`).

---

## 4. Payment Failure, Timeout & Manual Receipt-Claim SOP

Real mobile networks experience Safaricom delays, handset screen timeouts, PIN
cancellations, and occasional Paystack OTP challenges. Every case has a built-in
recovery path:

| Scenario | What the customer sees on `/track/:id` | System / Staff resolution |
| --- | --- | --- |
| **STK prompt timed out or dismissed** | After 45s without confirmation, tracker displays timeout guidance + **Resend M-Pesa prompt** button. | Customer taps **Resend M-Pesa prompt** (`POST /api/orders/:id/pay`, rate-limited to 6/10 min/IP; `prompts_sent` increments). |
| **Paystack requests OTP (`send_otp`)** | Tracker automatically reveals an inline **Enter OTP** form bound to the active Paystack `payment_ref`. | Customer enters the SMS code (`POST /api/orders/:id/pay/otp`); if finalised, order moves straight to `3 Payment confirmed`. |
| **Customer paid via STK, but webhook is delayed** | Customer taps **I’ve entered my PIN — check payment** (`POST /api/orders/:id/pay/verify`). | Backend queries Paystack `/transaction/verify/:reference` directly, validates currency & amount, and marks the order paid without waiting for the webhook. |
| **STK Push unavailable / customer paid Till or Paybill manually** | Customer expands **"Already paid by M-Pesa? Submit your receipt code"** and submits their 10-character M-Pesa SMS code (`POST /api/orders/:id/claim-receipt`). | Stores `claimed_receipt` on the order (does **not** unlock dispatch automatically). In **`/admin → Orders`**, the ticket shows a **`Claimed: <CODE>`** badge. Owner checks the M-Pesa statement, enables *Offline M-Pesa receipts* in `/admin → Settings` if needed, clicks **Record M-Pesa**, confirms the pre-filled code, and saves — advancing the order `2 → 3`. |

---

## 5. Cancellations, Refunds & Customer Support Runbook

### 5.1 Cancelling an Unpaid Order (`status < 3`)

1. Open **`/admin → Orders`**, locate the order by `PB-xxxx` or customer phone, and click **Inspect**.
2. Under **Cancel unpaid order**, enter a clear reason (e.g. *Customer requested cancellation by phone*) and click **Cancel order** (`POST /api/admin/orders/:id/cancel`).
3. Effect:
   - Sets `cancelled_at` and `cancel_reason`, removes the ticket from active `/staff` kitchen queues, blocks any subsequent payment or status advance (`409`), and **automatically decrements `coupons.uses`** if the order had consumed a limited-use coupon.

### 5.2 Issuing Full or Partial Refunds (`status >= 3`)

1. Open **`/admin → Orders`**, click **Inspect** on the paid order, and locate **Record / issue refund** (`POST /api/admin/orders/:id/refund`).
2. Enter:
   - **Amount in KSh** (`1` up to `order.total`; supports partial refunds for single-pack substitutions or full refunds).
   - **M-Pesa / Paystack refund reference** (leave blank to trigger an automated Paystack refund when the order was paid via Paystack and `PAYSTACK_SECRET_KEY` is configured; or paste the manual Safaricom reversal / M-Pesa transaction code if refunded directly from the business Till/Paybill).
   - **Reason** (recorded permanently in `audit_log` under `order.refunded`).
3. Effect:
   - Records `refunded_at`, `refund_amount`, `refund_ref`, and `refund_reason`.
   - Deducts `refund_amount` from net paid revenue in **`/admin → Today`** (`revenueToday`).
   - Displays a clear refund confirmation badge on both the owner ticket and the customer's tracker page.

### 5.3 Customer Support Escalation Checklist

1. Configure live support channels in **`/admin → Settings`**. The **Get Help contact number** fills the **Get help** dialog on `/track/:id`, the tracker's call button, `/contact` and the footer call link (falling back to `Shop phone` when it is blank). `WhatsApp number` remains the general WhatsApp channel. All three update without redeploying.
2. When a customer contacts support:
   - Look up by **Order ID** (`PB-xxxx`) or **Phone (`07XX...`)** in `/admin → Orders`.
   - Check **Internal staff note** and **`/admin → Audit`** (filter by `PB-xxxx`) to see exact timestamps for order placement, STK prompts, webhook events, kitchen transitions, and rider assignment.
   - Add an **Internal staff note** on the order if kitchen or dispatch needs special handling.

---

## 6. Database Backup & Disaster Recovery

Orders, receipts, coupons, and audit logs are business-critical records. Two
complementary backup mechanisms are built in:

### 6.1 Full SQL Backup & Restore CLI (`tools/db-backup.mjs`)

Backups are written to `backups/` (git-ignored) alongside a `.sha256` checksum
sidecar file.

```bash
# Local SQLite D1 backup:
npm run db:backup

# Production remote Cloudflare D1 backup (run weekly and before every migration):
npm run db:backup:prod

# Demo remote D1 backup:
npm run db:backup:demo
```

**Restoring from a backup (verifies SHA-256 checksum before executing SQL):**

```bash
# Restore to local D1:
npm run db:restore -- --file backups/perfectbite-prod-YYYY-MM-DDTHH-MM-SSZ.sql

# Restore to remote production D1 (requires explicit --yes confirmation flag):
npm run db:restore -- --prod --file backups/perfectbite-prod-YYYY-MM-DDTHH-MM-SSZ.sql --yes
```

### 6.2 Instant Browser JSON Snapshot (`/admin → Settings`)

- At any time from a phone or laptop, open **`/admin → Settings → Operational backup`** and tap **Download JSON backup** (`GET /api/admin/backup`).
- Exports products, areas, coupons, settings, orders, order items, reviews, leads, staff metadata (with `pin_hash` and `salt` stripped), and recent audit entries.

---

## 7. Content-Security-Policy, Pixels & Video Embeds

- **CSP enforcement:** `public/_headers` and `functions/lib/http.ts` (`CONTENT_SECURITY_POLICY`) emit the exact same policy on static and SSR responses (`tools/preflight.mjs` fails the build if they ever diverge).
- **Permitted third parties:**
  - **GA4:** `https://www.googletagmanager.com`, `https://www.google-analytics.com`, `https://analytics.google.com`, `https://region1.google-analytics.com`
  - **Meta Pixel:** `https://connect.facebook.net`, `https://www.facebook.com`
  - **TikTok Pixel:** `https://analytics.tiktok.com`
  - **Cooking video `frame-src`:** `https://www.youtube-nocookie.com`, `https://player.vimeo.com`, `https://www.tiktok.com`, `https://www.instagram.com`
- If pixel IDs in **`/admin → Settings → Analytics, pixels & referral copy`** are left blank, zero third-party marketing scripts are loaded.

---

## 8. Automated Verification Commands

```bash
npm run preflight       # Node >=22.12, CSP parity, assets & config check
npm run typecheck       # TypeScript strict check for Cloudflare Pages Functions
npm run build           # Hashed bundle + CSS + shell build into dist/
npm test                # Full 5-suite integration test + isolated production-mode audit
```
