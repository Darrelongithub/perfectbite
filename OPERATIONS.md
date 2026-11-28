# Perfect Bite 254 — Operations Runbook

Everything a non-developer needs to run the shop, and everything a developer
needs to deploy it. Written so that each step can be followed once, in order,
without guessing.

- **Storefront:** `perfectbite.co.ke`
- **Stack:** Cloudflare Pages (static) + Pages Functions (TypeScript) + D1 (SQLite)
- **Cost:** $0/month on Cloudflare's free tier. No cold sleep, no credit card.

---

## 1. What runs where

| Layer | Path | What it does |
| --- | --- | --- |
| Storefront app | `src/` → built to `dist/assets/` | Vanilla ES modules. Bag, checkout, tracker, kitchen board, owner panel. |
| Shell | `src/index.html` → `dist/index.html` | One HTML file served for every page route. Under 2 KB. |
| API + routing | `functions/[[path]].ts` | Sends `/api/*` to the router, serves real files, and returns the shell with a clean 200 for page URLs. |
| Business rules | `functions/lib/` | Money, order state machine, sessions, PINs, rate limits, Paystack. |
| Database | `migrations/*.sql` | Schema + demo seed + production seed. |
| Fonts/photos | `public/fonts/`, `public/img/` | Extracted out of the original HTML, served with immutable cache headers. |

**The rule that never bends:** the browser never decides a price, a fee, a
discount, or whether a payment succeeded. Every one of those is recomputed or
verified in `functions/`.

---

## 2. Daily use (no developer needed)

### The order lifecycle

```
0 Order received → 1 Cooking and packing → 2 Pack ready, pay now
                → 3 Payment confirmed → 4 Out for delivery → 5 Delivered
```

Two transitions are deliberately hard to get wrong:

- **2 → 3** (paid) can only happen through Paystack's signed webhook, a verified
  `pay/verify` call, a staff-entered M-Pesa code while the owner has switched on
  *Offline payments*, or the demo approve button when `DEMO_MODE=true`.
- **3 → 4** (dispatch) is refused unless payment is confirmed. There is no way
  to hand a pack to a rider without money in.

### Kitchen board — `/staff`

- Sign in with a staff PIN. Each person sees only the tickets for their role
  (Kitchen, Packing, Dispatch).
- The board refreshes itself every 4 seconds and pauses when the tab is hidden.
- New tickets chime and flash. Sound is per-device: the speaker icon in the
  header turns it off and remembers the choice.
- The big button on each ticket is the *next* valid step, so nobody has to
  remember what comes next.

### Owner panel — `/admin`

Enter the owner PIN at `/admin`. Tabs:

| Tab | Use it to |
| --- | --- |
| Overview | Today's orders, revenue, popular flavours, anything stuck. |
| Orders | Full list, advance or fix a ticket, see receipts and riders. |
| Products | Prices, stock, photos, per-flavour availability. |
| Areas | Delivery fees per Nairobi area, add/rename/delete, Pickup Mtaani. |
| Coupons | Percentage or fixed discounts, minimum spend, expiry, on/off. |
| Staff | Add a person, set their PIN, pause or revoke a device. |
| Campaign | One-click Standard / Christmas / Easter, plus headline and ribbon. |
| Settings | Phone, WhatsApp, video links, offline payments toggle. |
| Leads | Everyone who asked to be told when Beef/Chicken/Goat/Lamb returns. CSV export. |
| Audit | Who changed what, when, from which IP. |

### Guest traffic, WhatsApp and the phone number

Settings holds the shop phone and WhatsApp link. Both are empty by default;
fill them in and they appear in the footer and on the tracker without a redeploy.

---

## 3. Seasonal campaigns (Upgrade B)

One click in `/admin → Campaign` writes `settings.campaign`, and the storefront
repaints on the next page load: gold `#D4AF37` trim, campaign ribbon, and the
promo headline (editable — the defaults are only starting points).

- `standard` — no ribbon, no trim.
- `christmas` — "Christmas Nyama Drop".
- `easter` — "Easter Family Grill".

No snow, no falling objects, nothing that costs frames on a 3G phone.

---

## 4. Demo mode vs production (Upgrade E)

`DEMO_MODE` is the only switch that separates "client pitch" from "real shop".

| | `DEMO_MODE=true` | `DEMO_MODE=false` |
| --- | --- | --- |
| Demo bar (Customer / Track #PB-1042 / Staff / Owner) | shown, collapsible | gone, with all its markup |
| "Approve M-Pesa (Demo)" | works | endpoint refuses |
| "Reset demo data" | works | endpoint refuses |
| PIN hints / seeded orders | present | absent |
| `owner` default PIN `2540` | allowed | refused |
| M-Pesa prompt | simulated approve / time-out | real Paystack STK push |
| Offline staff receipts | available | available *only* if the owner turns the toggle on |

`/api/bootstrap` reports `demoMode` and `paystackLive` so the app never has to
guess, and so the demo chrome can be stripped in one place.

---

## 5. First deploy (demo, ~15 minutes)

Prerequisites: a Cloudflare account and Node 20+.

```bash
npm install

# 1. Create the database and copy the printed database_id into wrangler.toml
npx wrangler d1 create perfectbite

# 2. Apply the schema, then the demo seed
npx wrangler d1 migrations apply perfectbite --remote
npx wrangler d1 execute perfectbite --remote --file migrations/seeds/0002_demo_seed.sql

# 3. Secrets (never in wrangler.toml, never in git)
npx wrangler pages secret put SESSION_SECRET   --project-name perfectbite
#   → paste 48+ random bytes, e.g. `openssl rand -base64 48`
#   (with no SESSION_SECRET the API refuses to issue sessions at all)

# 4. Build and deploy
npm run build
npx wrangler pages deploy dist --project-name perfectbite
```

You get `https://perfectbite.pages.dev`. The demo bar is live, the seeded orders
(PB-1039 to PB-1042) are trackable, and staff PINs are 1111 (Kitchen),
2222 (Packing), 3333 (Dispatch). **Owner PIN: 2540.**

Smoke test, in order:

1. `/` — plate wheel turns with a drag and with arrow keys, three flavours.
2. Add a pack to the Bag, checkout, place the order. Note the `PB-` number.
3. `/track/PB-xxxx` — status shows, and the demo approve button moves it to paid.
4. `/staff` — PIN 1111, see the ticket, advance it.
5. `/admin` — PIN 2540, switch to Christmas, reload `/`, confirm the gold trim.

`npm test` must print `✓ all suites passed` before you show anyone.

---

## 6. Going live with real M-Pesa

Do these in order. The shop keeps taking orders throughout; only payments change.

```bash
# 1. Paystack keys (Settings → API Keys in the Paystack dashboard)
npx wrangler pages secret put PAYSTACK_SECRET_KEY --project-name perfectbite

# 2. Lock the owner PIN to a real one. Generate the hash locally:
node tools/pin-hash.mjs 'your-new-pin'      # prints salt:sha256hex
npx wrangler pages secret put OWNER_PIN_HASH --project-name perfectbite

# 3. Turn demo off
npx wrangler pages deploy dist --project-name perfectbite \
  --var DEMO_MODE:false
#   or set DEMO_MODE = "false" in [vars] of wrangler.toml and redeploy — the
#   file is the source of truth, so change it there for a permanent flip.

# 4. Clear out the pitch data. This deletes every demo order and leaves the
#    menu, areas, coupons and staff intact.
npx wrangler d1 execute perfectbite --remote --file migrations/seeds/0002_prod_seed.sql
```

Then in the Paystack dashboard:

- **Settings → API Keys & Webhooks → Webhook URL:**
  `https://perfectbite.co.ke/api/webhooks/paystack`
- Confirm the webhook secret is the *same* `PAYSTACK_SECRET_KEY` you stored.
  The handler recomputes HMAC-SHA512 over the raw body and refuses anything that
  does not match, and it refuses an event whose amount does not equal the order
  total to the shilling.
- Leave *Test mode* off only when you are ready for real money.

### Verify a real payment end to end

1. Place an order as a customer, for a small amount.
2. Advance it to **2 Pack ready, pay now** from `/staff`.
3. On the tracker, tap **Pay with M-Pesa**. The phone gets the STK prompt.
4. Enter the PIN on the phone. The tracker moves to **3 Payment confirmed**
   within ~4 seconds (it polls while `status < 5`).
5. If the prompt times out, the customer can resend after 6 attempts/10 min per
   IP — or `POST /api/orders/:id/prompt`.

If the webhook does not arrive, the customer's "I have paid" path calls
`/api/orders/:id/pay/verify`, which asks Paystack directly. Two independent
confirmations, one receipt code, one payment: the `receipt` column has a partial
UNIQUE index, so a replayed code can never pay a second order.

---

## 7. Custom domain

1. Cloudflare dashboard → **Workers & Pages → perfectbite → Custom domains →
   Set up a domain** → enter `perfectbite.co.ke`.
2. If the domain is already on Cloudflare, DNS and the certificate are automatic.
   If it lives elsewhere, point the nameservers at the pair Cloudflare shows you.
3. Wait for the padlock. Then update the Paystack webhook URL to the custom
   domain (step 6) — a webhook pointed at `pages.dev` still works, but the
   receipts will name the wrong host in logs.
4. `https://www.perfectbite.co.ke` → add it as a second custom domain, or add a
   redirect rule to the apex.

Nothing in the app hardcodes a host, so no code change is needed.

---

## 8. Backups

Orders are the business record. Take a copy before any migration and once a week.

```bash
npx wrangler d1 export perfectbite --remote --output backup-$(date +%F).sql
```

Restore by applying that file as SQL. Keep the files out of git (`.gitignore`
already covers `*.sql` exports created this way — they contain customer phone
numbers).

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| API returns 500 on login, sessions never stick | `SESSION_SECRET` unset | `wrangler pages secret put SESSION_SECRET` and redeploy |
| Owner login rejects the PIN with demo off | `OWNER_PIN_HASH` unset, so the demo default `2540` is refusing to be used | set `OWNER_PIN_HASH` |
| "Too many orders from this connection" | 20 orders/hour/IP rate limit | expected under load testing — a real shop never hits it |
| "Too many wrong PINs" | 5 failures per 10 min per IP | wait, or delete the row: `DELETE FROM rate_limits WHERE bucket LIKE 'staff-pin:%'` |
| Payment stays on *Pack ready* | webhook URL wrong or secret mismatch | Paystack dashboard → Webhooks → recent deliveries; the amount and signature are logged |
| "Amount mismatch" in logs | event amount ≠ order total | the order is left unpaid on purpose. Check the Paystack transaction; refund or re-charge. |
| `/track/PB-1042` 404s | wrong or missing `tracking_token` | the token is in the order confirmation link; without it, the lookup form (order number + phone) is the way in |
| Build output looks empty | `npm run build` not run since editing `src/` | `npm run build` |

Logs: `npx wrangler pages deployment tail --project-name perfectbite`
(D1 queries, API errors, webhook rejections all appear there).

---

## 10. Local development

```bash
npm install
npm run db:local        # creates/reseeds the local SQLite database
npm run build           # src → dist
npm run preview         # build + wrangler pages dev on :8788

# in another shell
npm test                # build + typecheck + 68 tests against a real server
```

- `npm run db:local -- --reset` wipes local data and replays the seed.
- `.dev.vars` (git-ignored) holds local `DEMO_MODE`, `SESSION_SECRET` and an
  optional test `PAYSTACK_SECRET_KEY`. `.dev.vars.example` is the template.
- Never edit `docs/reference/perfectbite-v2.html`. It is the approved visual
  reference, archived on purpose. Change `src/` instead.

### Test suites

| Suite | Covers |
| --- | --- |
| `tests/api.test.mjs` (54) | Server-side pricing, coupons, fees, order creation, tracking access control, payment-locked dispatch, receipt uniqueness, role isolation, PIN/session hardening, Paystack HMAC + amount verification, owner ops, audit trail, rate limits |
| `tests/ui-render.test.mjs` (14) | Every route rendered in a real DOM against the built bundle: shell size, hashed assets, fonts, three plates, mobile flavour pills, non-breaking prices, tracker steps, staff and owner gates, legacy hash rewrites, campaign theming |

Both run against a live `wrangler pages dev`, so they exercise the real router,
the real D1 schema and the real headers.

---

## 11. Security posture (what is already true)

- Prices, fees and discounts are recomputed server-side; client totals are ignored.
- Coupons cannot be listed; only `/api/coupons/verify` exists.
- Trackers need the capability `tracking_token`; order numbers alone reveal nothing.
- Staff can only read kitchen tickets and delivery details — never revenue,
  leads, coupons or other staff.
- Sessions are HMAC-signed, HttpOnly, SameSite=Strict cookies, role-locked.
- Staff PINs are salted SHA-256, with 5 failures per 10 minutes per IP in D1.
- Webhooks are HMAC-SHA512 verified over the raw body and amount-checked.
- `receipt` has a partial UNIQUE index; a replayed M-Pesa code cannot pay twice.
- CSP, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'` and a
  permissions policy are set in `public/_headers`.
- Rate limits: orders, lookups, coupons, STK pushes, staff PINs, owner PIN.

---

## 12. Being found: search, shopping and sharing

The shop is built to acquire customers at $0 ad spend. Four things do that work,
and all four run from your live menu rather than from anything typed by hand.

### The two kinds of page

| Page | Job | Who lands there |
| --- | --- | --- |
| `/` | Sell. Desire, proof, objection handling, then the ask. | A cold visitor from Google or a shared link |
| `/order` | Get out of the way. Packs, quantities, bag. | A repeat buyer, from a WhatsApp link |

`/pork-sausages-nairobi`, `/cheese-sausages-kenya` and `/choma-packs-nairobi` are
real pages targeting three different searches. Each has its own headline, its own
copy and its own canonical URL — they are not the homepage with a different title,
because Google treats that as spam and you would deserve it.

### Everything is server-rendered

Every public page is rendered on Cloudflare's edge before it is sent, so
Googlebot, Bing, WhatsApp, Instagram and TikTok all receive a finished page with
a real `<h1>`, copy, a canonical URL, Open Graph tags and JSON-LD. The React-free
JavaScript bundle then boots on top of that same markup — one source of words in
`src/seo-copy.js`, consumed by both.

Nothing needs configuring for this. It is simply how the site is served.

### What is in the HTML for a crawler

- **`LocalBusiness` / `FoodEstablishment`** — Nairobi, KES, M-Pesa accepted, the
  24 estates you deliver to, opening hours, and your TikTok/Instagram links.
- **`Product` + `Offer`** — one per flavour, with the live price from D1 and
  `InStock`/`OutOfStock` from your stock toggle.
- **`AggregateRating`** — only when you have at least one approved review. It is
  never invented.
- **`FAQPage`** — the same questions and answers a customer reads in the accordion.

### Google Shopping for free

`/merchant-feed.xml` is a Google Merchant Center feed generated from your live
menu. To list your packs in Google Shopping and Google Images:

1. Open **Google Merchant Center** → **Products → Feeds → Add feed**.
2. Choose **Scheduled fetch**, enter `https://perfectbite.co.ke/merchant-feed.xml`,
   and set it to fetch daily.
3. Wait for the products to be approved. Prices and stock update themselves from
   your menu, so a price change reaches Shopping without you touching Merchant
   Center again.

The feed and the sitemap (`/sitemap.xml`) are both generated per request from D1.
`/robots.txt` points at the sitemap and closes off `/staff`, `/admin`, `/checkout`,
`/track` and `/api/`.

### IndexNow (optional, worth two minutes)

Set an `INDEXNOW_KEY` secret and saving a product, switching campaign or approving
a review will ping the search indexes immediately:

```bash
npx wrangler pages secret put INDEXNOW_KEY --project-name perfectbite
# paste any 32+ character random string; the same key is served at /<key>.txt
```

### Cooking clips on the homepage

The guide on `/` carries a clip for each of grill, pan-fry and bake. In
**`/admin → Menu → Cooking videos`** paste an ordinary share link — a TikTok
video, a YouTube link, an Instagram reel. The homepage turns it into a player
that loads only when the visitor taps it, so three videos never cost you a slow
first paint.

A link from anywhere else (a Drive file, a website) still works: it shows as a
plain "watch the clip" link instead of a frame that would not play.

### Where orders come from

Every order records the `utm_source` the visitor arrived with — from a link, or
from the referring site when the link had no tag. `/admin → Marketing` shows the
breakdown as bars, with orders, revenue and share per channel.

**Tag your links.** A link with no tag is recorded as *direct / unknown*, which
tells you nothing:

```
https://perfectbite.co.ke/order?utm_source=tiktok&utm_medium=social&utm_campaign=nyama-drop
https://perfectbite.co.ke/?utm_source=ig_bio
https://perfectbite.co.ke/choma-packs-nairobi?utm_source=whatsapp_share
```

The WhatsApp share button on the tracker already carries
`utm_source=whatsapp_share`, so referrals show up as their own channel.

### Retargeting pixels, without code

`/admin → Marketing` takes a GA4 ID, a Meta pixel ID and a TikTok pixel ID. Paste
one and the matching pixel starts firing `ViewContent`, `AddToCart`,
`InitiateCheckout` and `Purchase` with the KES total and the order id — which is
what lets TikTok and Meta build retargeting and lookalike audiences from your
visitors. Leave the field empty and no third-party script is loaded at all.

### Reviews and the referral loop

- While an order is still moving, the tracker offers **"Share Perfect Bite on
  WhatsApp"** with the attribution tag built in.
- When it is delivered, the customer gets a one-tap star rating and a one-line
  comment. Only the person holding that order's link can review, only after
  delivery, and only once per order.
- Nothing appears publicly until you approve it in **`/admin → Reviews`**. Approve
  publishes it to the homepage, the landing pages and the star rating in Google's
  results; hide takes it down again without deleting the record.

### Checking it works

```bash
npm run test:seo     # 35 checks: rendering, schema, feeds, attribution, reviews
```

Or by hand, in a private browser window:

1. `curl -s https://perfectbite.co.ke/ | grep -o '<h1>[^<]*'` — a real headline,
   not an empty shell.
2. Paste `https://perfectbite.co.ke/` into WhatsApp — you should see a title,
   description and photo.
3. Open `https://perfectbite.co.ke/merchant-feed.xml` — your products with KES
   prices.
4. Share a link tagged `?utm_source=tiktok`, order through it, and watch the
   channel appear in `/admin → Marketing`.
5. Search Google for `site:perfectbite.co.ke` after a few days.
