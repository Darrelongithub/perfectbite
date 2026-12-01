# Perfect Bite 254

The production storefront and back-of-house operating system for
**Perfect Bite 254**, which packs raw pork sausages in Nairobi and runs the
whole business end to end from a phone.

Live at `https://perfectbite.pages.dev` · Cloudflare Pages + Pages Functions + D1 · **Node `>=22.12.0`**

> **Domain status:** `perfectbite.co.ke` is unavailable and `perfectbite.com` is
> parked. `perfectbite254.com` is the preferred candidate but is **not yet
> confirmed registered** — nothing is pointed at it until it is registered and
> attached in Cloudflare Pages (see `OPERATIONS.md` §2.1). `wrangler.toml` keeps
> `SITE_URL` on the origin the site is really served from, and
> `tools/preflight.mjs` rejects any unowned origin.
>
> Canonical, Open Graph, sitemap and JSON-LD URLs all derive from that one origin
> (`src/site-url.js`); see `HANDOVER_STOREFRONT.md`.

---

## Core capabilities

- **Server-rendered storefront.** Every legitimate public page (`/`, `/order`,
  `/product/:id`, `/about`, `/faq`, `/contact`) is server-rendered at the edge
  with real copy, canonical URLs, Open Graph tags, and JSON-LD (`LocalBusiness`,
  `Product`, `FAQPage`), alongside `/sitemap.xml` and `/robots.txt`.
- **Server-authoritative pricing.** Bag subtotals and Nairobi estate / Pickup
  Mtaani delivery fees are computed in `functions/` from D1. Client-supplied
  totals are ignored.
- **Money gates dispatch.** A pack cannot move from `2 Pack ready` to
  `4 Out for delivery` until Paystack M-Pesa (webhook or direct transaction
  verification) or an owner-verified M-Pesa receipt confirms `3 Payment confirmed`.
- **Customer live tracker.** `/track/PB-xxxx` polls with ETag revalidation,
  triggers M-Pesa STK Push, handles Paystack OTP challenges, verifies payment
  directly if a webhook lags, and — when the prompt fails or never arrives —
  shows admin-configured **Lipa na M-Pesa** options (Pochi la Biashara, Till or
  Paybill) plus a customer help line; the buyer pays off the prompt and submits
  the M-Pesa confirmation code for owner verification.
- **Unified Owner & Staff accounts (`/admin`, `/staff`).** Username + password
  sign-in (`/api/auth/*`) for both roles. Production never seeds or accepts
  default credentials (`admin` / `0000`) and fails closed (`503`) until a real
  owner account is provisioned via `npm run owner:provision` (or
  `OWNER_USERNAME` + `OWNER_PASSWORD_HASH` secrets); upgrade migration
  `0008_remove_default_admin.sql` purges legacy default accounts on existing
  databases; `0009_mpesa_pochi_help_line.sql` adds the Lipa na M-Pesa fallback
  settings (Pochi la Biashara + customer help line). Demo fixtures work exclusively in isolated demo mode
  (`ENVIRONMENT=demo` + `DEMO_MODE=true`). Admins get the full operations
  console; staff get a dedicated order desk. Role cookies (`pb_owner`,
  `pb_staff`) are strictly isolated in every API handler, and password resets
  or account disables revoke active sessions immediately via `session_epoch`.
- **Single-source pricing & settings.** Menu prices and delivery/pickup zone
  fees live in **`/admin/pricing`**; order turnaround target (`expectedMinutes`),
  contact channels, manual receipt toggle, and JSON backup live in
  **`/admin/settings`**. Lipa na M-Pesa fallback details (Pochi la Biashara,
  Till, Paybill, extra instructions) and the customer help line live in
  **`/admin/mpesa`**. Historical orders retain their exact snapshot prices.
- **Strict `'self'` Content-Security-Policy.** Static `public/_headers` and
  Pages Functions SSR emit the exact same strict first-party CSP with zero
  third-party ad/pixel or iframe origins, verified by `tools/preflight.mjs`.

---

## Prerequisites

- **Node.js `>=22.12.0`** (pinned in `.nvmrc`, `.node-version`, and `package.json`
  to match Wrangler 4's runtime requirement).

---

## Quick start

```bash
nvm use                  # Node >= 22.12.0
npm install

# Local clean production-seed DB + provision a local owner account:
npm run db:local
npm run owner:provision -- --username pb_owner --password "ChangeMe#Local2026!"

# Build & serve locally on http://localhost:8788
npm run preview
```

| Route | Purpose |
| --- | --- |
| `/` | Server-rendered homepage with interactive 3-pack wheel, comparison table, cooking guide & FAQ |
| `/order` | Fast repeat-buyer menu with per-pack quantity controls |
| `/product/:id` | Server-rendered product detail page |
| `/checkout` | Streamlined checkout across 25 Nairobi zones + Pickup Mtaani |
| `/track` | Order lookup & live M-Pesa payment / delivery tracker |
| `/staff` | Staff order desk (`pb_staff` session) |
| `/admin` | Owner operations console: Today, Orders, Menu, Pricing & delivery, Team, M-Pesa, Audit, Settings |

Run the full verification suite:

```bash
npm test
npm run test:prod
```

Full deployment, M-Pesa onboarding, failure/refund runbooks, and D1
backup/recovery procedures live in **[OPERATIONS.md](./OPERATIONS.md)**.

---

## Repository layout

```
src/                        storefront & portals (vanilla ES modules)
  main.js                   boot, session hydration, routing, actions & form handlers
  views/                    chrome, marketing, home, shop, track, staff, admin
  app.css                   design system & responsive layout
  pricing.js                live pricing tokens shared by SSR and client
  api.js store.js router.js API client, reactive store, clean URLs & legacy hash map
  seo-copy.js               shared copy imported by both Cloudflare Worker and browser

functions/                  Cloudflare Pages Functions backend (TypeScript)
  [[path]].ts               edge entry: /api/*, /sitemap.xml, SSR public pages, noindex private shells
  lib/http.ts               strict 'self' CSP & security headers, assertSameOrigin(), JSON helpers
  lib/orders.ts             order state machine, receipt claims, cancellations, refunds
  lib/crypto.ts             HMAC sessions, salted PBKDF2/SHA-256 credentials, session_epoch checks
  lib/paystack.ts           M-Pesa STK charge, OTP submit, verify, refund & HMAC-SHA512 webhook
  lib/ratelimit.ts          D1 fixed-window rate limits
  lib/seo.ts render.ts      edge SSR HTML, JSON-LD & sitemap.xml
  lib/routes/               auth, public, track, staff, admin, media

migrations/
  0001_init.sql .. 0009_mpesa_pochi_help_line.sql   non-destructive D1 schema & security migrations
  seeds/0002_prod_seed.sql                         clean production catalog (0 orders, 0 accounts)
  seeds/0002_demo_seed.sql                         isolated demo test fixture dataset

public/                     fonts, images, _headers (CSP), _redirects, robots.txt
tools/                      build, db-local, db-backup, preflight, provision-owner, test, test-production
tests/                      api, seo, ui-render, production-readiness, audit
```

---

## Key production invariants

| Invariant | Verified in |
| --- | --- |
| Product prices and delivery fees are computed exclusively server-side | `tests/api.test.mjs`, `tests/audit.test.mjs` |
| Static `_headers` and SSR responses emit the exact same strict `'self'` `Content-Security-Policy` | `tests/production-readiness.test.mjs`, `tools/preflight.mjs` |
| `assertSameOrigin()` enforces exact origin in production (rejects `localhost` & `.e2b.app`) | `tools/test-production.mjs` |
| `2 → 4` dispatch is blocked until verified payment (`2 → 3`); claimed receipts require owner check | `tests/api.test.mjs`, `tests/production-readiness.test.mjs` |
| Refunds deduct from net paid revenue and appear on tracker + admin | `tests/production-readiness.test.mjs` |
| Owner & staff password reset, disable or delete immediately invalidates existing session cookies | `tests/audit.test.mjs`, `tests/api.test.mjs`, `tools/test-production.mjs` |
| Staff (`pb_staff`) cannot reach any `/api/admin/*` endpoint, and owner (`pb_owner`) is isolated from `/api/staff/*` | `tests/api.test.mjs`, `tests/audit.test.mjs` |
| Central pricing save updates bootstrap/checkout/new orders while preserving historical order snapshots | `tests/api.test.mjs` |
| Production rejects `admin` / `0000`, fails closed when owner is unprovisioned, and `0008` purges legacy defaults | `tools/test-production.mjs`, `tests/production-readiness.test.mjs` |
| No automatic M-Pesa prompt is promised unless `PAYSTACK_SECRET_KEY` is present; with nothing configured the customer gets an honest message and the order is never stranded (`payments_not_configured`, manual claim path stays open) | `tools/test-production.mjs`, `tests/production-readiness.test.mjs` |
| A customer M-Pesa claim never marks an order paid; only owner verification or a signed Paystack webhook/verify does (receipts are globally unique, amount + currency + order binding enforced) | `tests/production-readiness.test.mjs`, `tests/api.test.mjs` |
| Contact details are validated, normalised to Kenyan format, and blank/broken values are hidden instead of rendered as dead WhatsApp/call links | `tests/production-readiness.test.mjs` |
| `/api/health` separates infrastructure health (`ok`) from owner configuration (`readiness.ready`), classifying each issue as `owner-config` or `deployment` | `tests/production-readiness.test.mjs`, `tools/test-production.mjs` |
| Local, preview and production stay on separate D1 databases and environments; remote commands must name `--env production`; no unowned origin may be published as canonical | `tools/preflight.mjs`, `tests/production-readiness.test.mjs` |
