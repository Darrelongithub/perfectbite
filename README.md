# Perfect Bite 254

The production storefront and the back-of-house operating system for
**Perfect Bite 254** — a charcoal-grilled goat-meat pack business in Nairobi
that sells out daily and runs the whole shop from a phone.

`perfectbite.co.ke` · Cloudflare Pages + Pages Functions + D1 · **$0/month**

---

## Why this is not a brochure site

The original approved design was a single HTML file: beautiful, but it could not
take an order. This is that design, pixel for pixel, plus the machinery behind
it — and the machinery is the part that makes the business work:

- **It is built to be found.** Every public page is server-rendered at the edge
  with real copy, canonical URLs and structured data, so Google, Bing, WhatsApp,
  Instagram and TikTok all see a finished page. Plus a free Google Shopping feed,
  a live sitemap, three search-intent landing pages and UTM attribution on every
  order — acquisition at $0 ad spend.
- **It sells before it asks.** `/` is a sales page: desire, proof, objection
  handling, then the order. `/order` is the fast menu for repeat buyers who just
  want the packs.
- **Orders are priced by the server.** The bag, the delivery fee and the coupon
  are all recomputed in `functions/`. A tampered request changes nothing.
- **Money gates the kitchen.** A pack cannot leave the shop until Paystack (or a
  verified M-Pesa code, when the owner allows offline payments) confirms the
  payment. There is no "dispatch anyway" button.
- **The customer watches it happen.** `/track/PB-1042` polls every 4 seconds and
  walks through six real states, from *Order received* to *Delivered*.
- **The kitchen runs on a live board.** `/staff` chimes on new tickets, shows each
  person only their own stage, and advances with one tap.
- **The owner runs the shop from `/admin`.** Prices, stock, delivery fees,
  coupons, staff PINs, seasonal theme, offline payments and the leads export.

Everything visual — the plate wheel, the three flavours, the Bag, the M-Pesa
tracker, 47 counties and 290 constituencies — is the approved design, unchanged.

---

## Quick start

```bash
npm install
npm run db:local     # create + seed the local database
npm run preview      # build, then serve on http://localhost:8788
```

| Then visit | To see |
| --- | --- |
| `/` | The storefront |
| `/order` | The fast repeat-buyer menu |
| `/checkout` | Real checkout with area fees and coupons |
| `/track/PB-1042` | A live tracker (demo order) |
| `/staff` | Kitchen board — PIN `1111` |
| `/admin` | Owner panel — PIN `2540` (demo mode only) |

`npm test` runs 108 tests against a real server: pricing, security invariants,
search rendering, attribution, and a DOM render of every route.

Full deployment, going live with M-Pesa and troubleshooting:
**[OPERATIONS.md](./OPERATIONS.md)**.

---

## How it is built

```
src/                        storefront app (vanilla ES modules, no framework)
  main.js                   boot, routing, global state
  views/                    one module per screen
  styles.css                the approved design system
  geo.js                    47 counties, 290 constituencies
  api.js store.js router.js thin clients for the API, state, clean URLs
  seo-copy.js               ONE source of words, imported by worker and browser
  track-analytics.js        UTM capture, pixels, WhatsApp share

functions/                  the whole backend, running at the edge
  [[path]].ts               single entry: /api/* → router, everything else → files/shell
  lib/orders.ts             the order state machine and the money invariants
  lib/crypto.ts             sessions, salted PINs, HMAC signing
  lib/paystack.ts           STK push + webhook signature verification
  lib/ratelimit.ts          fixed-window limits in D1 (survive across edge nodes)
  lib/bootstrap.ts          the one allow-listed public payload
  lib/seo.ts render.ts      server-render every public page + JSON-LD + feeds
  lib/routes/               public, track, staff, admin, media
  lib/routes/               public, track, staff, admin, media

migrations/0001_init.sql    schema (products, areas, coupons, staff, settings,
                            orders, audit_log, leads, rate_limits)
migrations/0003_*.sql       reviews + orders.utm_* attribution
migrations/seeds/           demo seed + production seed

public/                     fonts, images, _headers, _redirects, robots.txt
tests/                      api.test.mjs (54) · seo.test.mjs (35) · ui-render.test.mjs (19)
tools/                      build, local db, test runner, asset extraction, pin hash
docs/reference/             the approved original HTML, archived untouched
```

### The growth engine

| Piece | What it does | Where |
| --- | --- | --- |
| Server-rendered pages | Real HTML for crawlers and first paint | `functions/lib/seo.ts` |
| Three landing pages | Pork · Cheese/Chilli Honey · Choma, each its own intent | `src/seo-copy.js` |
| JSON-LD | LocalBusiness, Product+Offer, AggregateRating, FAQPage | `functions/lib/seo.ts` |
| Merchant feed | Google Shopping & Images, from live D1 prices | `GET /merchant-feed.xml` |
| Sitemap & robots | Every public URL; private routes closed | `GET /sitemap.xml` |
| UTM attribution | `orders.utm_source` → "Where Orders Come From" | `/admin → Marketing` |
| Pixels | GA4 / Meta / TikTok, only when configured | `src/track-analytics.js` |
| Review loop | Verified 1-per-order reviews, owner-approved | `/track/:id` → `/admin` |
| Referral loop | WhatsApp share with attribution built in | `/track/:id` |

### The five upgrades

1. **Mobile flavour pills** — Classic · Chilli Honey · Cheese sit directly under
   the plate wheel on screens ≤600px, above the headline, sized for a thumb.
2. **Seasonal campaigns** — one click in `/admin` switches Standard / Christmas /
   Easter: gold trim, ribbon and an editable promo headline. No snow animations.
3. **Real Nairobi delivery** — 24 seeded areas with the agreed fees (Kilimani
   KSh 250 … Rongai KSh 450) plus a Pickup Mtaani point at KSh 150. All editable,
   addable and deletable in `/admin`.
4. **Non-breaking prices** — every amount renders as `KSh\u00A02,550`, so
   "Resend M-Pesa prompt (KSh 2,550)" never wraps on a 390px phone.
5. **Demo mode** — `DEMO_MODE=true` gives a pitch-ready build: a collapsible demo
   bar, one-tap "Approve M-Pesa", and "Reset demo data". Flip it to `false` and
   every trace of that disappears, leaving real STK pushes and signed webhooks.

### Design decisions worth knowing

- **No framework.** The approved UI is hand-tuned CSS and DOM; a framework would
  mean rewriting it and risking the look. Vanilla modules keep the whole
  storefront under 100 KB, hashed and immutably cached.
- **The HTML payload is ~1.5 KB.** Fonts and photos were extracted from the
  original base64 blobs into `/fonts` and `/img`, so the first paint does not
  download the entire brand.
- **Clean URLs are real URLs.** `/shop`, `/track/PB-1042` and `/admin/campaign`
  all return 200 if typed, refreshed or shared. Legacy `#kitchen`, `#admin` and
  `#track/PB-1042` links still land in the right place.
- **One database, no ORM.** D1 is SQLite; the queries are readable and the
  migrations are plain SQL.

---

## The invariants the tests defend

| Rule | Test |
| --- | --- |
| Prices, fees and discounts are recomputed server-side | `api` → order creation |
| `2 → 4` is refused without payment | `api` → payment-locked dispatch |
| `2 → 3` needs a verified payment | `api` → Paystack webhook, offline receipts |
| A receipt code pays only one order | `api` → receipt uniqueness |
| A signed webhook with the wrong amount is refused | `api` → Paystack webhook |
| Staff cannot read revenue, leads or other staff | `api` → role isolation |
| A paused login stops working immediately | `api` → PIN/session hardening |
| Order tracking needs the capability token | `api` → tracking access control |
| Every route renders without a console error | `ui` → render smoke |
| Prices never break across lines on mobile | `ui` → non-breaking prices |
| Every public page is server-rendered with valid JSON-LD | `seo` → landing pages |
| Private routes are noindex and uncacheable | `seo` → private routes |
| The Merchant feed and sitemap match live D1 prices | `seo` → feeds and sitemap |
| A UTM tag lands on the order and the report | `seo` → attribution |
| A review needs a delivered order and approval | `seo` → customer reviews |

---

## Status

Working and verified: storefront, checkout, tracker, kitchen board, owner panel,
Paystack integration, campaigns, demo mode, server-rendered SEO and the traction
engine, **108 passing tests**, clean deploy on Pages with D1.

Deliberately not built: online card payments, multiple outlets, rider tracking
on a map, email. Each is a decision, not an omission — see OPERATIONS.md for the
reasoning behind the flow.
