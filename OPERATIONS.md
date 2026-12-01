# Perfect Bite 254 — Deployment & Operations Runbook

Everything an operator needs to run Perfect Bite 254 day to day, and everything
an engineer needs to deploy, monitor, back up, and recover the system safely.

- **Storefront (live today):** `https://perfectbite.pages.dev`
- **Planned domain:** `perfectbite254.com` — *not yet confirmed registered*. Do not
  publish it anywhere until it is registered and attached in Cloudflare Pages
  (see §2.1). `perfectbite.co.ke` is unavailable and `perfectbite.com` is parked;
  neither may be used as `SITE_URL` (the preflight gate rejects them).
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

## 2. Environments & Production Deployment (`https://perfectbite.pages.dev`)

`wrangler.toml` defines `preview` and `production` environments backed by
isolated D1 databases. `npm run deploy:prod` runs `tools/preflight.mjs --prod`
before building or deploying and aborts if Node `< 22.12.0`, if
`[env.production]` still has the placeholder UUID `00000000-0000-0000-0000-000000000000`,
or if static and SSR CSP headers drift.

```bash
nvm use   # Node >= 22.12.0
npm ci

# 1. Create the dedicated production D1 database and update [[env.production.d1_databases]] database_id in wrangler.toml
#    (or keep the binding in the Cloudflare Pages dashboard — see §2.2)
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
npm run deploy:prod              # requires the real production database_id in wrangler.toml
#   …or, when the production D1 binding is configured in the Pages dashboard:
npm run deploy:prod:dashboard    # same gate, minus the committed-UUID check (warns loudly)
```

### 2.1 Domain connection & `SITE_URL`

`SITE_URL` is the **canonical public origin**. It is used for canonical URLs,
Open Graph images, `/sitemap.xml` absolute URLs, the Paystack webhook URL shown
in `/admin/mpesa`, and it is the one extra origin the CSRF check
(`assertSameOrigin`) accepts. A wrong value publishes broken canonical links and
whitelists an origin this project does not control, so:

1. **Register the domain first** (candidate: `perfectbite254.com`). Never point
   `SITE_URL` at a domain that is not registered and not attached to this Pages
   project — do not buy or activate a domain as part of a code change.
2. **Attach it in Cloudflare**: Pages project → *Custom domains* → *Set up a
   custom domain*. Wait for the certificate, and confirm `https://<domain>`
   serves the site **before** touching configuration.
3. **Update `SITE_URL`** in `wrangler.toml` under `[env.production.vars]`
   (https only, bare origin, no trailing slash). Keep the old
   `perfectbite.pages.dev` origin working by leaving it attached as a second
   custom domain, so saved tracking links keep resolving.
4. **Update the Paystack webhook** to `https://<domain>/api/webhooks/paystack`
   (Paystack dashboard → Settings → API Keys & Webhooks).
5. **Redeploy**: `npm run deploy:prod` (or `npm run deploy:prod:dashboard`).
6. **Verify**: `GET /api/health` → `readiness` has no `deployment` issues, the
   HTML `<link rel="canonical">` shows the new origin, and `/admin/mpesa` shows
   the new webhook URL.

Until step 3 is done, production `SITE_URL` stays `https://perfectbite.pages.dev`
— the origin the site is actually served from today.

### 2.2 Production D1 binding

The three environments must stay on three different databases:

| Context | Binding | `ENVIRONMENT` |
| --- | --- | --- |
| `npm run dev` / `wrangler pages dev` / `npm run preview` | `perfectbite` (local `.wrangler/state`) | `development` |
| Preview branch deployments | `perfectbite-preview` | `preview` |
| `main` branch deployments | `perfectbite-prod` | `production` |

`wrangler.toml` ships `REPLACE_WITH_PRODUCTION_D1_UUID` on purpose: a real
`database_id` is pasted in by whoever owns the Cloudflare account, or the
production binding is managed in the Pages dashboard
(*Settings → Functions → D1 database bindings*). `tools/preflight.mjs --prod`
refuses to deploy while the placeholder is committed; `--dashboard-bindings`
(or `PB_DASHBOARD_BINDINGS=1`) skips **only** that check and prints a warning
telling the operator to verify the dashboard binding first. Local-only scripts
(`db:reset`, `db:demo`, `db:prodseed`, `db:backup`) never take `--remote`, and
every script that does must name `--env production` — both are enforced by the
preflight gate.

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
     https://perfectbite.pages.dev/api/webhooks/paystack
     ```
   - `functions/lib/routes/track.ts` verifies every incoming webhook before touching D1:
     - Computes `HMAC-SHA512` over the raw request body and compares against `x-paystack-signature` in constant time.
     - Ignores any event other than `charge.success`.
     - Verifies `currency === 'KES'` and `amount === order.total * 100`.
     - Enforces partial `UNIQUE` uniqueness on `orders.receipt` so replayed webhooks are idempotent.

### 3.2 End-to-End Live Payment Verification

1. Place a real test order on `https://perfectbite.pages.dev/order`.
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
| **No Paystack secret *and* no Pochi/Till/Paybill published** (`paymentState: awaiting`) | Tracker says plainly that M-Pesa details are not on the page yet, that the kitchen will call the number on the order, and offers **Get help**. The M-Pesa code form stays available so a customer who paid another way can still prove it. **No automatic prompt is ever promised.** | `POST /api/orders/:id/pay` and `/pay/verify` answer `409` with `code: "payments_not_configured"` and a message that matches the real configuration. `/api/health` reports a **blocking `owner-config`** issue (`payments.unconfigured`) and `/admin` shows it as an owner action — not a build failure. |
| **`offline = 1` only** (`paymentState: receipts`) | Nothing is published to the customer: the tracker shows no Till/Pochi/Paybill and no prompt. | Staff/owner may record a hand-verified receipt (`POST /api/staff/orders/:id/receipt`, otherwise `403`). This is **not** a customer payment method, so `/admin/mpesa` still flags it: *“Staff can record M-Pesa receipts, but no Pochi/Till/Paybill is published.”* |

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

**Validation, normalisation and hiding (all server-side):**

- `whatsapp`, `phone`, `help_phone` and `mpesa_pochi` accept `+2547XXXXXXXX`,
  `2547XXXXXXXX`, `07XXXXXXXX`, `7XXXXXXXX`, `01XXXXXXXX` and the same numbers
  with spaces, dashes, dots or brackets. They are stored **normalised** as
  `07XXXXXXXX` / `01XXXXXXXX`. Anything else (too short, foreign numbers such as
  `+1 415…`, `0800…`) is rejected with a `400` and a field error, and nothing is
  written.
- `/api/bootstrap` publishes a number **only when it normalises**; otherwise it
  ships `""` together with an empty link, and `settings.contactConfigured` is
  `false`. The storefront, footer, `/contact` page and tracker therefore render
  **no** `wa.me`/`tel:` action at all rather than a dead link or an unmonitored
  WhatsApp line. The owner still sees the raw stored value in `/admin/settings`
  (and `/admin/settings` also shows the exact links customers get).
- The tracker receives `contact.whatsappLink` / `phoneLink` / `helpLink`
  (server-generated) and `payment.customerCanPay` / `customerCanClaim`, so what a
  customer is offered always matches what the deployment can do.
- A shop with **no** support contact is a **blocking readiness issue**
  (`contact.missing`): the footer, `/contact`, the tracker help button and the
  delayed-M-Pesa help line are all empty, and a customer with a payment problem
  has no way to reach the shop. `/admin` (Today, M-Pesa and Settings) shows it as
  an owner action with a link to `/admin/settings`.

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
npm run preflight            # Node >=22.12, CSP parity, assets, env isolation & origin checks
node tools/preflight.mjs --prod               # production gate (blocks on placeholder D1 UUID)
node tools/preflight.mjs --prod --dashboard-bindings   # …or when the binding lives in the Pages dashboard
npm run typecheck            # TypeScript strict check for Cloudflare Pages Functions
npm run build                # Hashed bundle + CSS + shell build into dist/
npm test                     # Full 5-suite integration test against live wrangler pages dev
npm run test:prod            # Isolated ENVIRONMENT=production smoke, payment & security audit
npm run test:readiness       # Contact/payment readiness, origin handling, preflight gate
```

The readiness suite covers: contact validation/normalisation/persistence and the
links customers get, hidden (never broken) contact actions, `/api/health`
readiness classification, M-Pesa state transitions (`active` / `manual` /
`receipts` / `awaiting`), tracker payment state, claim-never-pays, staff vs
owner receipt rights, `wrangler.toml` environment isolation, the unowned-origin
rejection and the `--dashboard-bindings` opt-out. The production suite adds the
provider-unconfigured path (no `PAYSTACK_SECRET_KEY`): no prompt is promised,
`payments_not_configured` is returned, the manual claim path stays open, and a
configured production origin passes the CSRF check while every other origin is
rejected.

---

## 9. Readiness: owner configuration vs code defects

`GET /api/health` reports **two different things** and they must never be
confused:

| Field | Meaning |
| --- | --- |
| `ok`, `db`, `sessionConfigured`, `adminConfigured` | **Infrastructure / code health.** `ok: false` means the deployment itself is broken (no `SESSION_SECRET`, D1 unreachable) — an engineering problem. |
| `readiness.ready`, `readiness.issues[]`, `readiness.blocking[]` | **Owner configuration.** `ready: false` with `ok: true` means the build is fine and the owner has not finished setup — every issue carries `kind: "owner-config"`, `severity: "blocking" | "warning"` and an `action` saying exactly where to fix it. Issues with `kind: "deployment"` are engineering problems (missing `SESSION_SECRET`, unknown `ENVIRONMENT`, a test Paystack key in production). |

`readiness.payments` / `readiness.contact` publish **booleans only** (never a
phone number, Till, Paybill or secret). The full report — messages, actions and
kinds — is owner-only: `GET /api/admin/overview` (`readiness`),
`GET /api/admin/settings` (`readiness` + `contact` links),
`GET /api/admin/mpesa` (`payments` + `issues`), `POST /api/admin/mpesa/test`
(configuration check; it never sends a live charge), and
`PUT /api/admin/settings` (returns the readiness report *after* the save, so the
form can say "saved — customers still cannot reach you").

The owner console renders the same data as a panel at the top of **Today**,
**M-Pesa** and **Settings**: blocking issues in a red "Customers cannot complete
an order yet" block, warnings in an amber block, each labelled **Owner setup** or
**Deployment**.

### 9.1 Owner configuration checklist

Everything below is owner data entry — no deploy, no code change.

1. **Payments — `/admin/mpesa`**
   - [ ] Add at least one Lipa na M-Pesa option the shop actually holds:
         **Pochi la Biashara number**, **Till (Buy Goods)**, or **Paybill** +
         account name. This alone unblocks customers (state → `manual`).
   - [ ] Optional: add a second option so one failing channel is not a dead end.
   - [ ] Optional: *Allow staff to record verified M-Pesa receipts* (`offline`) —
         this only lets the order desk type in a receipt; it is **not** a
         customer-facing payment method.
   - [ ] Optional but recommended: **Help line for delayed M-Pesa confirmations**
         (falls back to the storefront phone, then WhatsApp).
   - [ ] Optional: extra payment instructions (max 400 chars).
   - [ ] For automated prompts: set `PAYSTACK_SECRET_KEY`
         (`npx wrangler pages secret put PAYSTACK_SECRET_KEY --project-name perfectbite`),
         then set the Paystack webhook to `https://<SITE_URL>/api/webhooks/paystack`
         and redeploy. `/admin/mpesa` switches to **M-Pesa active** on its own.
2. **Contact — `/admin/settings`**
   - [ ] **WhatsApp number** and/or **Phone number** (Kenyan format). Until one is
         saved, no contact action is shown anywhere and readiness stays red.
   - [ ] Optional: footer delivery note.
3. **Owner account** (already provisioned — never re-add `admin` / `0000`).
4. **Domain** — only when `perfectbite254.com` is registered: follow §2.1.

A passing build/typecheck/test run does **not** mean the shop is ready to trade;
`readiness.ready: true` plus a manual end-to-end order does.
