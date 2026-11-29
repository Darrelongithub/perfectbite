# Perfect Bite 254

The production storefront and back-of-house operating system for
**Perfect Bite 254** — small-batch gourmet sausages made daily in Nairobi and
run end-to-end from a phone.

`perfectbite.co.ke` · Cloudflare Pages + Pages Functions + D1 · **Node `>=22.12.0`**

---

## Why this is not a brochure site

- **Built to be found.** Every public page (`/`, `/order`, `/product/:id`,
  `/pork-sausages-nairobi`, `/cheese-sausages-kenya`, `/choma-packs-nairobi`,
  `/about`, `/faq`, `/contact`) is server-rendered at the edge with real copy,
  canonical URLs, Open Graph tags, and JSON-LD, alongside `/merchant-feed.xml`
  and `/sitemap.xml`.
- **Server-authoritative pricing.** Bag subtotals, Nairobi estate/Pickup Mtaani
  fees, percentage and fixed-KSh coupons (`min_spend`, `max_uses`, `expires_at`)
  are all computed in `functions/`. Client-supplied totals are ignored.
- **Money gates dispatch.** A pack cannot move from `2 Pack ready` to
  `4 Out for delivery` until Paystack M-Pesa (webhook or direct transaction
  verification) or an owner-verified M-Pesa receipt confirms `3 Payment confirmed`.
- **Customer live tracker.** `/track/PB-xxxx` polls with ETag revalidation,
  triggers M-Pesa STK Push, handles Paystack OTP challenges, verifies payment
  directly if a webhook lags, and lets a buyer submit a manual M-Pesa receipt
  claim for owner verification if STK Push times out.
- **Owner & Staff accounts (`/admin`, `/staff`).** One username + password/PIN
  sign-in for both roles. The default administrator is `admin` / `0000` and is
  seeded by migration `0007` (and re-created on login if missing). Admins get
  the full console; staff get an order desk with full ticket detail and manual
  status updates. Permissions are enforced in every API handler, not by hiding
  buttons. Accounts can be created, renamed, reset, disabled and deleted;
  sessions end instantly (`HttpOnly`, `SameSite=Strict`, session epoch).
- **Owner-editable pricing.** Every chargeable number — `products.price`,
  `areas.fee` (delivery + pickup) and coupon `pct`/`amount`/`min_spend` — is
  edited in **`/admin/pricing`** and stored in D1. Checkout and order creation
  recompute from those rows, while each placed order keeps the prices and fee
  recorded at the time it was placed. Marketing copy and JSON-LD are generated
  from the same rows, so the FAQ, landing pages and structured data cannot
  advertise a stale price.
- **Strict Demo vs Production isolation.** Separate `[env.demo]` (pitch mode,
  `DEMO_MODE=true`, `0002_demo_seed.sql`) and `[env.production]` (`DEMO_MODE=false`,
  clean `0002_prod_seed.sql`), guarded by `tools/preflight.mjs`.

---

## Prerequisites

- **Node.js `>=22.12.0`** (pinned in `.nvmrc`, `.node-version`, and `package.json`
  to match Wrangler 4's runtime requirement).

---

## Quick start

```bash
nvm use                  # Node >= 22.12.0
npm install

# Local clean production-seed DB:
npm run db:local

# OR local pitch/demo DB (sample orders PB-1033..PB-1042 + sample reviews):
npm run db:demo

# Build & serve locally on http://localhost:8788
npm run preview
```

| Route | Purpose |
| --- | --- |
| `/` | Server-rendered sales page with interactive 3-pack wheel & flavour chooser |
| `/order` | Fast repeat-buyer menu with per-pack quantity controls |
| `/checkout` | Checkout across 25 Nairobi zones + Pickup Mtaani + coupons |
| `/track/PB-1042?t=demo-token-1042` | Live order tracker (when seeded with `npm run db:demo`) |
| `/staff` | Staff order desk — sign in with any staff account (`cook` / `1111`, `packer` / `2222`, `dispatch` / `3333` in the demo seed) |
| `/admin` | Admin console — sign in with an administrator account (`admin` / `0000` by default; change it immediately in production) |
| `/admin/pricing` | Central pricing: menu prices, delivery & pickup fees, and discount values |

Run the full verification suite (build, TypeScript check, 5 live server suites
plus isolated `ENVIRONMENT=production` smoke audit):

```bash
npm test
```

Full deployment, environment separation, M-Pesa onboarding, failure/refund
runbooks, and D1 backup/recovery procedures live in **[OPERATIONS.md](./OPERATIONS.md)**.

---

## Repository layout

```
src/                        storefront & portals (vanilla ES modules, ~177 KB bundled)
  main.js                   boot, session hydration, routing, actions & form handlers
  views/                    chrome, marketing, home, shop, track, staff, admin
  app.css                   design system & responsive layout
  geo.js                    47 counties, 290 constituencies
  api.js store.js router.js API client, reactive store, clean URLs & legacy hash map
  seo-copy.js               shared copy imported by both Cloudflare Worker and browser
  track-analytics.js        UTM attribution, GA4 / Meta / TikTok pixels, verified Purchase dedupe

functions/                  Cloudflare Pages Functions backend (TypeScript)
  [[path]].ts               edge entry: /api/*, feeds, SSR public pages, noindex private shells
  lib/http.ts               CSP & security headers, strict assertSameOrigin(), JSON helpers
  lib/orders.ts             order state machine, coupons v2, claims, cancellations, refunds
  lib/crypto.ts             HMAC sessions, salted PINs, D1 owner credential setup & rotation
  lib/paystack.ts           M-Pesa STK charge, OTP submit, verify, refund & HMAC-SHA512 webhook
  lib/ratelimit.ts          D1 fixed-window rate limits
  lib/seo.ts render.ts      edge SSR HTML, JSON-LD, sitemap & Google Merchant feed
  lib/routes/               public, track, staff, admin, media

migrations/
  0001_init.sql .. 0006_production_features.sql   idempotent D1 schema migrations
  seeds/0002_prod_seed.sql                        clean production catalog (0 orders, 0 reviews)
  seeds/0002_demo_seed.sql                        pitch demo dataset (sample orders & reviews)

public/                     fonts, images, _headers (CSP), _redirects, robots.txt
tools/                      build, db-local, db-backup, preflight, pin-hash, test, test-production
tests/                      api, seo, ui-render, production-readiness, audit
```

---

## Key production invariants

| Invariant | Verified in |
| --- | --- |
| Prices, delivery fees, and `pct`/`fixed` coupons are computed server-side | `tests/api.test.mjs`, `tests/production-readiness.test.mjs` |
| Unpaid checkout fires `order_placed`; `purchase` fires once only after verified payment | `tests/production-readiness.test.mjs` |
| Static `_headers` and SSR responses emit the exact same scoped `Content-Security-Policy` | `tests/production-readiness.test.mjs`, `tools/preflight.mjs` |
| `assertSameOrigin()` enforces exact origin in production (rejects `localhost` & `.e2b.app`) | `tools/test-production.mjs` |
| Demo endpoints (`/api/demo/reset`, `/api/orders/:id/approve`) return `404` outside demo mode | `tools/test-production.mjs` |
| `2 → 4` dispatch is blocked until verified payment (`2 → 3`); claimed receipts require owner check | `tests/api.test.mjs`, `tests/production-readiness.test.mjs` |
| Unpaid cancellation restores coupon usage; refunds adjust net revenue | `tests/production-readiness.test.mjs` |
| Owner & staff password reset, disable or delete immediately invalidates existing session cookies | `tests/audit.test.mjs`, `tests/api.test.mjs` |
| Staff cannot reach any `/api/admin/*` endpoint (pricing, staff, M-Pesa, settings) | `tests/api.test.mjs`, `tests/audit.test.mjs` |
| A pricing save updates bootstrap/checkout/new orders, while old orders keep their recorded prices and fee | `tests/api.test.mjs` |
| FAQ and landing-page pricing copy plus `priceRange` JSON-LD follow the live D1 rows | `tests/api.test.mjs`, `tests/seo.test.mjs` |
