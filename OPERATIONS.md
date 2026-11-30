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
| Storefront & portals | `src/` → `dist/assets/` | Vanilla ES modules: storefront, fast `/order` menu, checkout, live tracker, `/staff` desk, `/admin` console. |
| Edge router & SSR | `functions/[[path]].ts`, `functions/lib/seo.ts` | Routes `/api/*`, serves `/sitemap.xml`, server-renders public pages (`/`, `/order`, `/product/:id`, `/about`, `/faq`, `/contact`), serves `noindex` shells for private routes, and returns real `404`s for unknown paths. |
| Security & origin guard | `functions/lib/http.ts`, `public/_headers` | Byte-identical strict `'self'` `Content-Security-Policy` on static and SSR responses; exact-origin `assertSameOrigin()` in `production` / `preview`. |
| Money & state machine | `functions/lib/orders.ts`, `functions/lib/paystack.ts` | Server-side cart & delivery-fee pricing, M-Pesa STK Push, OTP submission, direct transaction verification, HMAC-SHA512 webhooks, receipt claims, cancellations, and refunds. |
| Database | `migrations/0001..0009_*.sql`, `migrations/seeds/` | Non-destructive D1 schema & security migrations (`0008_remove_default_admin.sql` purges legacy default accounts) plus `0002_prod_seed.sql` (clean catalog, 0 accounts, 0 orders) and `0002_demo_seed.sql` (isolated demo test fixtures). |

**Core invariants:**
1. **Server-only pricing:** Subtotals and Nairobi estate / Pickup Mtaani fees are always computed in `functions/` from D1.
2. **Payment-locked dispatch:** Orders move `0 Received → 1 Cooking → 2 Pack ready → 3 Payment confirmed → 4 Out for delivery → 5 Delivered`. Neither staff nor owner can dispatch (`→ 4`) an unpaid order.
3. **Strict role & session isolation:** Unified `/api/auth/*` issues separate `pb_owner` and `pb_staff` `HttpOnly; SameSite=Strict` cookies bound to `staff.session_epoch`. Password resets, disables, or deletions revoke active cookies immediately.

---

## 2. Environments & Production Deployment (`perfectbite.co.ke`)

`wrangler.toml` defines `preview` and `production` environments backed by
isolated D1 databases. `npm run deploy:prod` runs `tools/preflight.mjs --prod`
before building or deploying and aborts if Node `< 22.12.0`, if
`[env.production]` still has the placeholder UUID `00000000-0000-0000-0000-000000000000`,
or if static and SSR CSP headers drift.

```bash
nvm use   # Node >= 22.12.0
npm ci

# 1. Create the dedicated production D1 database and update [[env.production.d1_databases]] database_id in wrangler.toml
npx wrangler d1 create perfectbite-prod

# 2. Apply schema migrations (including 0008 default-credential remediation and 0009 Lipa na M-Pesa fallback settings) + clean production seed
npm run db:migrate:prod
npm run db:seed:prod

# 3. Provision a strong owner account (never use default credentials — runtime fails closed until provisioned)
OWNER_PASSWORD="<strong-8-to-64-char-password>" \
  npm run owner:provision -- --username pb_owner --remote --env production

# 4. Configure production secrets (never stored in git)
openssl rand -base64 48 | npx wrangler pages secret put SESSION_SECRET --project-name perfectbite
npx wrangler pages secret put PAYSTACK_SECRET_KEY --project-name perfectbite

# 5. Run full verification + production preflight + deploy
npm test
npm run test:prod
npm run deploy:prod
```

> **Owner credential security:** Production never seeds or accepts default
> credentials (`admin` / `0000`). Until an administrator account with a strong
> non-default password (`8–64` characters) is provisioned via
> `npm run owner:provision` (or `OWNER_USERNAME` + `OWNER_PASSWORD_HASH` Pages
> secrets), `GET /api/health` reports `adminConfigured: false` and
> `POST /api/auth/login` fails closed (`503 owner_not_configured`). Demo
> credentials in `migrations/seeds/0002_demo_seed.sql` are permitted exclusively
> when `ENVIRONMENT="demo"` **and** `DEMO_MODE="true"`.

---

## 3. Payment Onboarding & Webhook Verification (Paystack M-Pesa)

### 3.1 Paystack Kenya M-Pesa Onboarding Checklist

1. **Activate Paystack Kenya Business Account:**
   - Complete business KYC in Paystack Dashboard (**Settings → Compliance**): Certificate of Registration/Incorporation, KRA PIN, director ID, and Kenyan settlement bank or M-Pesa Till/Paybill payout account.
   - Under **Settings → Preferences → Payment Channels**, enable **Mobile Money (M-Pesa)**.
2. **Configure Live API Keys:**
   - Copy the **Live Secret Key** (`sk_live_...`) from **Settings → API Keys & Webhooks**.
   - Store it in Cloudflare Pages secrets (`PAYSTACK_SECRET_KEY`) or configure it in **`/admin/mpesa`**.
3. **Configure & Verify the Signed Webhook:**
   - In Paystack Dashboard → **Settings → API Keys & Webhooks → Live Webhook URL**, set:
     ```
     https://perfectbite.co.ke/api/webhooks/paystack
     ```
   - `functions/lib/routes/track.ts` verifies every incoming webhook before touching D1:
     - Computes `HMAC-SHA512` over the raw request body and compares against `x-paystack-signature` in constant time.
     - Ignores any event other than `charge.success`.
     - Verifies `currency === 'KES'` and `amount === order.total * 100`.
     - Enforces partial `UNIQUE` uniqueness on `orders.receipt` so replayed webhooks are idempotent.

### 3.2 End-to-End Live Payment Verification

1. Place a real test order on `https://perfectbite.co.ke/order`.
2. Sign in to `/staff` with a staff account and move the ticket to `Ready — awaiting payment`.
3. Open `/track/PB-xxxx?t=...` and tap **Pay with M-Pesa**.
4. Confirm the Safaricom STK Push prompt arrives on the handset, enter M-Pesa PIN, and verify:
   - Tracker transitions to **`3 Payment confirmed`** within ~4 seconds and displays the M-Pesa receipt code.
   - In **`/admin/audit`**, confirm `payment.stk.initiated` followed by `order.paid` (`paystack`).

---

## 4. Payment Failure, Timeout & Manual Receipt-Claim SOP

### 4.0 Lipa na M-Pesa fallback (what the customer sees when the prompt fails)

All of this is configured in **`/admin/mpesa`** ("Lipa na M-Pesa (shown to customers)") and
takes effect on the tracker immediately — no deploy needed:

| Setting (`settings` key) | Admin field | What the customer sees |
| --- | --- | --- |
| `mpesa_pochi` | **Pochi la Biashara number** | “Lipa na M-Pesa → Pochi la Biashara”, enter the shop’s number and the exact amount. |
| `mpesa_till` | **Till number (Buy Goods)** | “Lipa na M-Pesa → Buy Goods and Services”, Till and amount. |
| `mpesa_paybill` + `mpesa_account` | **Paybill** + **Account** | “Lipa na M-Pesa → Pay Bill”, business number, account and amount. |
| `help_phone` | **Help line for delayed M-Pesa confirmations** | While waiting (prompt pending or code submitted): *“Please wait for your M-Pesa message to be confirmed. If the delay has been too much, please contact the help line …”* with tap-to-call / WhatsApp links. Falls back to `phone` → `whatsapp` when left blank. |
| `mpesa_instructions` | **Extra payment instructions** | Rendered as a note under the options (e.g. “include your order number”). |

Customer flow when the STK prompt doesn’t work:

1. Tracker shows **“Prompt not working? Pay with Lipa na M-Pesa”** with the configured option(s) and the help line.
2. Customer pays via Pochi la Biashara / Till / Paybill, then pastes the **10-character M-Pesa confirmation code** (`POST /api/orders/:id/claim-receipt`).
3. The tracker switches to **“M-Pesa code submitted”** and tells the customer to wait for the M-Pesa message, with the help line for excessive delays.
4. The claim surfaces as **“Claimed: CODE”** on `/admin/orders`, the owner order dialog, and the `/staff` board + ticket. It **never unlocks dispatch by itself** — the owner verifies the M-Pesa SMS and records the receipt (`POST /api/admin/orders/:id/receipt`), advancing `2 → 3`.

| Scenario | What the customer sees on `/track/:id` | System / Staff resolution |
| --- | --- | --- |
| **STK prompt timed out or dismissed** | After 45s without confirmation, tracker displays timeout guidance + **Resend M-Pesa prompt** button, plus the *wait for your M-Pesa message* note with the help line. | Customer taps **Resend M-Pesa prompt** (`POST /api/orders/:id/pay`, rate-limited to 6/10 min/IP; `prompts_sent` increments). |
| **Paystack requests OTP (`send_otp`)** | Tracker reveals an inline **Enter OTP** form bound to the active Paystack `payment_ref`. | Customer enters the SMS code (`POST /api/orders/:id/pay/otp`); if finalised, order moves straight to `3 Payment confirmed`. |
| **Customer paid via STK, but webhook is delayed** | Customer taps **I’ve entered my PIN — check payment** (`POST /api/orders/:id/pay/verify`). | Backend queries Paystack `/transaction/verify/:reference` directly, validates currency & amount, and marks the order paid. |
| **STK Push unavailable / customer paid via Lipa na M-Pesa (Pochi la Biashara, Till or Paybill)** | Customer sees the admin-configured Lipa na M-Pesa options + help line, and expands **“Submit your M-Pesa confirmation code”** (`POST /api/orders/:id/claim-receipt`). | Stores `claimed_receipt` on the order without unlocking dispatch. The claim is flagged on `/admin/orders` and `/staff` tickets. In **`/admin/orders`**, owner verifies the M-Pesa message and records the receipt (`POST /api/admin/orders/:id/receipt`), advancing `2 → 3`. |

---

## 5. Cancellations, Refunds & Customer Support Runbook

### 5.1 Cancelling an Unpaid Order (`status < 3`)

1. Open **`/admin/orders`**, locate the order by `PB-xxxx` or customer phone, and click **Inspect**.
2. Under **Cancel unpaid order**, enter a clear reason and click **Cancel order** (`POST /api/admin/orders/:id/cancel`).
3. Sets `cancelled_at` and `cancel_reason`, removes the ticket from active `/staff` queues, and blocks any subsequent payment or status advance (`409`).

### 5.2 Issuing Full or Partial Refunds (`status >= 3`)

1. Open **`/admin/orders`**, click **Inspect** on the paid order, and locate **Record / issue refund** (`POST /api/admin/orders/:id/refund`).
2. Enter **Amount in KSh** (`1` up to `order.total`), optional **M-Pesa / Paystack refund reference**, and **Reason**.
3. Records `refunded_at`, `refund_amount`, `refund_ref`, and `refund_reason`, deducts `refund_amount` from net paid revenue in **`/admin`** (`revenueToday`), and displays a refund badge on the ticket and customer tracker.

### 5.3 Customer Support Channels

Configure live support channels in **`/admin/settings`** (`Shop phone`, `WhatsApp number`, `Delivery note`, and `Target order turnaround` in minutes). Changes apply immediately across `/track/:id`, `/contact`, `/staff`, and `/admin`.

The **M-Pesa help line** (`help_phone`, editable in **`/admin/mpesa`**) is dedicated to customers waiting on an M-Pesa confirmation: it is shown on the tracker while a prompt/code is pending and after a code is submitted ("If the delay has been too much, please contact the help line …"). When blank it falls back to `phone`, then `whatsapp`.

---

## 6. Database Backup & Disaster Recovery

### 6.1 Full SQL Backup & Restore CLI (`tools/db-backup.mjs`)

Backups are written to `backups/` (git-ignored) alongside a `.sha256` checksum sidecar file.

```bash
# Local SQLite D1 backup:
npm run db:backup

# Production remote Cloudflare D1 backup:
npm run db:backup:prod

# Restore to local D1:
npm run db:restore -- --file backups/perfectbite-prod-YYYY-MM-DDTHH-MM-SSZ.sql

# Restore to remote production D1 (requires explicit --yes confirmation flag):
npm run db:restore -- --prod --file backups/perfectbite-prod-YYYY-MM-DDTHH-MM-SSZ.sql --yes
```

### 6.2 Instant Browser JSON Snapshot (`/admin/settings`)

- Open **`/admin/settings → Operational backup`** and tap **Download JSON backup** (`GET /api/admin/backup`).
- Exports products, areas, settings, orders, order items, staff metadata (with password hashes and salts stripped), and recent audit entries.
- For accounting spreadsheets, export filtered or full orders CSV from **`/admin/orders → Export CSV`** (`GET /api/admin/orders.csv`).

---

## 7. Content-Security-Policy

`public/_headers` and `functions/lib/http.ts` (`CONTENT_SECURITY_POLICY`) emit
the exact same strict first-party policy on static and SSR responses:

```text
default-src 'self'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
```

`tools/preflight.mjs` fails the build if they ever diverge.

---

## 8. Automated Verification Commands

```bash
npm run preflight       # Node >=22.12, CSP parity, assets & config check
npm run typecheck       # TypeScript strict check for Cloudflare Pages Functions
npm run build           # Hashed bundle + CSS + shell build into dist/
npm test                # Full 5-suite integration test against live wrangler pages dev
npm run test:prod       # Isolated ENVIRONMENT=production smoke & security audit
```
