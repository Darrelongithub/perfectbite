# Storefront handover: raw wording, catalogue-driven copy, public origin

Branch: `arena/3f352c40-perfectbite` (base `acd7715` on `main`).
Scope: catalogue defaults, customer-facing copy, storefront presentation, metadata
and domain-derived public URLs.

No database was written to, nothing was deployed, and no payment, authentication,
Wrangler or deployment configuration was changed.

---

## 1. The catalogue is untouched

Nothing in this branch writes product data. There is no one-time SQL update in
this repository, on purpose: the catalogue is admin-managed, and a migration that
overwrites `name`, `price` or `description` would silently destroy whatever the
owner has already edited in `/admin/menu`.

What changed instead is where the storefront gets its facts from:

| Surface | Before | Now |
| --- | --- | --- |
| Home headline and subtitle | Hardcoded "Handcrafted 800g Gourmet Sausages", "Classic, Chilli Honey and Cheese", "Real Meat, Zero Filler" | Category headline, then the live `short` labels from D1 |
| `<title>` / meta description | Hardcoded flavour list | `flavourList(products)` built from D1 on every render |
| Product cards, pack facts list | Named "Best for" pairings written per product id | Product `description`, `price` and `stock` from D1 |
| Meat in the copy | Every page said "raw pork sausages" | Every page now says "raw sausages" (`RAW_SAUSAGES`). No meat is claimed, here or in structured data |
| Comparison table | Six invented claims about supermarkets | Removed |
| Seeds | `INSERT OR IGNORE` product rows | Left exactly as they were, product rows untouched |

`migrations/seeds/*.sql` changed in one place only: the `delivery_note` default
setting, which used to seed "Same-day across Nairobi · order before 5 pm". That is
a customer-facing timing claim the business has not confirmed, so fresh installs
now seed "Nairobi delivery. The fee for your area is shown at checkout."
An existing deployment keeps whatever the owner has saved, because the seed is
`INSERT OR IGNORE`.

### Owner action for live data

**No database was written to.** The rows in `migrations/seeds/0002_prod_seed.sql`
are `INSERT OR IGNORE`, so they only create a catalogue on a brand new database;
existing rows, and anything edited in `/admin/menu`, are untouched.

The prod seed defaults were aligned with the confirmed packs (names, shorts and
prices only; descriptions were left exactly as they were):
Classic Sausage 1,100, Chilli Honey Heat 1,100, Cheese & Onion Sausage 1,300.

If the live catalogue still shows the older seeded names ("Classic Pork", "Spicy
Chilli Pork", "Cheese & Herb Pork") or the older prices (1,150 and 1,250), update
them in `/admin/menu`. That path preserves ids, URLs and historical order
snapshots, because `order_items` keeps its own name and price copy.

For an owner who prefers SQL, this is the narrowest statement that does the same
thing. Review it with the owner before running it, and note that it is not in the
repository on purpose, so no deploy or migration can apply it by accident:

```sql
-- Review before use. Only touches the three known ids and only these columns.
UPDATE products SET name = 'Classic Sausage',       short = 'Classic',        price = 1100 WHERE id = 'classic';
UPDATE products SET name = 'Chilli Honey Heat',     short = 'Chilli Honey',   price = 1100 WHERE id = 'chilli';
UPDATE products SET name = 'Cheese & Onion Sausage', short = 'Cheese & Onion', price = 1300 WHERE id = 'cheese';
```

### Confirmed packs

Each pack is 800 g or more of large, choma style sausages, typically 9 to 10
sausages, and the exact number depends on how each one is stuffed. That wording is
`PACK` and `PACK_POINTS` in `src/seo-copy.js`, used by every page, so the claim
cannot drift:

| id | Confirmed name | Confirmed price |
| --- | --- | --- |
| `classic` | Classic Sausage | KES 1,100 |
| `chilli` | Chilli Honey Heat | KES 1,100 |
| `cheese` | Cheese & Onion Sausage | KES 1,300 |

If the live rows differ, edit them in `/admin/menu`. Product ids, URLs and
historical order snapshots are untouched by a menu edit, because `order_items`
stores its own name/price copy at checkout.

### Seeded product descriptions still contain unverified ingredient claims

These live in D1 (admin-managed), so they were not edited here. They are the
remaining "invented ingredient" copy on the storefront and should be confirmed or
rewritten by the owner in `/admin/menu`:

- `classic`: "Clean pork cut, cracked black pepper, sea salt and warm nutmeg."
- `chilli`: "Bird's eye chilli folded into coarse-cut pork. Slow, steady warmth —
  built for the grill."
- `cheese`: "Pockets of aged cheddar, fresh thyme and cracked pepper. Melts
  cleanly from the inside."

Until the recipe is confirmed, a neutral description (for example "Raw
sausages, seasoned and packed in Nairobi.") is safer than named ingredients.

### Durable follow-up (schema change, deliberately not done here)

Pack size and sausage count live in `src/seo-copy.js` (`PACK`), because every pack
is currently 800 g or more with 9 to 10 sausages. If packs ever differ, add
`pack_weight_g` and `sausage_count` columns to `products` and render them from D1
so the same "catalogue is the source of truth" rule applies to pack facts. That is
a schema decision for the owner plus Agent 2, not something to smuggle in here.

---

## 2. Raw, not cooked

The product is raw sausage for the customer to cook. Every public surface was
rewritten on that basis:

- "we cook it fresh", "we cook and pack it", "in the pan right now", "Cooking
  fresh now", "Enjoy your food" and "ready to eat" are gone from the homepage,
  product pages, `/order`, About, FAQ, checkout, tracking and metadata.
- The order lifecycle is now described as **packed, then dispatched**: status
  labels read "Packing your order" / "Packing now", hints read "Your sausages are
  being packed now" and "Your pack is handed to the rider once payment is
  confirmed". Status numbers, ids and staff transitions are unchanged.
- Availability reads "In stock, ready for dispatch" instead of "In stock —
  same-day delivery".
- Structured data sets `category: "Raw sausages"` and describes the business as a
  `FoodEstablishment` selling raw packs, not a restaurant cooking an order.
- **No page claims a meat.** The home h1 is "Raw sausages, packed in Nairobi", the
  Product schema category is "Raw sausages", and the product page has no meat row.
  The `meat` column still exists in D1 and is still accepted by the admin product
  API, but the storefront does not print it, so a wrong or out of date value cannot
  reach a customer. If the owner wants the meat shown per pack later, that is a
  display decision to make deliberately, not something the copy assumes.
- Product page facts now open with "What it is: Raw sausages, for you to cook".

Payment wording was not changed in behaviour. The only edits in `src/pricing.js`
are prose: one em dash became a comma. Agent 2's payment rail logic, prompts,
receipts and statuses are untouched.

---

## 2.4 What the owner can change without a deploy

Everything a customer reads about a specific pack is owned by the database, not by
this branch's code:

| Customer sees | Owner edits | Where |
| --- | --- | --- |
| Pack name, short label, description, photo, sort order, in stock / sold out | `products` row | `/admin/menu` |
| Pack price | `products.price` | `/admin/pricing` |
| Delivery areas and fees | `areas` | `/admin/pricing` |
| Delivery note under the basket | `settings.delivery_note` | `/admin/settings` |
| WhatsApp and phone, M-Pesa details, help line | `settings` | `/admin/settings` |
| Greeting / open for orders | `settings.offline` | `/admin/settings` |

Still in code, in one file, `src/seo-copy.js`: the pack facts (800 g or more,
typically 9 to 10 large sausages), the serving suggestion note, the cooking
guidance and the default FAQ answers. They are the same words on every page, so a
correction is a one line edit to `PACK`, `SERVING_NOTE` or `FOOD_SAFETY` and a
rebuild. Moving them into `/admin/settings` is possible, but that page is Agent 2's
payment and readiness surface, so it is left for a deliberate follow up rather
than a change inside this copy pass.

## 3. Food safety wording and its source

`FOOD_SAFETY` in `src/seo-copy.js` is the single source for the cooking advice
used on the homepage, About and the FAQ. It says:

> Cook them all the way through. The middle should be steaming hot, the juices
> should run clear and there should be no pink meat. If you have a probe
> thermometer, 75 °C in the thickest part is the target. A charred outside does
> not mean the middle is cooked.

Sources:

- Food Standards Scotland, **Cooking food safely**
  <https://www.foodstandards.gov.scot/consumer-advice/food-safety/food-safety-in-the-kitchen/cooking>
  — pork and minced meat products such as burgers, sausages and kebabs must be
  cooked thoroughly; with a food thermometer the thickest part should read 75 °C
  or above; otherwise the meat should be steaming hot, the juices running clear
  with no pink meat.
- Food Standards Scotland, **Barbecue food safety**
  <https://www.foodstandards.gov.scot/consumer-advice/food-safety/in-the-kitchen/parties-and-events/barbecue-food-safety>
  — sausages must be cooked all the way through, and meat is not necessarily
  cooked inside just because it looks charred on the outside.

Two deliberate omissions:

- No fixed cooking times. A time alone never proves raw pork is safe, so method
  text describes heat and turning, and the safety check is temperature and
  appearance, not the clock.
- No shelf life or freezing limit. "Keep them in the fridge from the moment they
  arrive and cook them by the date on the pack" is as specific as this can be
  until the owner confirms a shelf life and the pack carries a date. The previous
  "cook within 3 days, freeze for 2 months" was invented.

Not used: USDA FSIS ground-pork guidance (160 °F / 71 °C). It is a valid
alternative, but mixing two authorities on one page invites a contradiction, so
the copy follows the Food Standards Scotland figure only.

---

## 4. Claims removed

| Removed | Why | Replacement |
| --- | --- | --- |
| "Real Meat, Zero Filler", "no fillers" | Unverifiable product claim | "Raw sausages, packed in Nairobi" |
| "Not supermarket sausages" comparison table | Unsupported competitor comparison | "What is in a pack" facts list |
| "Most orders are packed within the hour" | No confirmed turnaround | "Your sausages are packed and set aside for dispatch" |
| "Same-day delivery", "order before 5 pm" | Unconfirmed delivery promise | "Delivered across Nairobi. The fee for your estate is shown at checkout" |
| "Cook within 3 days, freeze for 2 months" | Invented shelf life | "Cook them by the date on the pack" |
| "If a pack arrives damaged or wrong, we replace it" | Invented replacement policy | "Message us with your order number and we will look into it with you" |
| "Best for: getting children to eat well" and similar | Invented usage pairings | Pack facts (weight, count) |
| "Our own spice mix", "handmade", "small batch", "gourmet", "one obsession", "crafted", "elevate" | Unverified or empty marketing | Plain description of what is in the pack |
| `geo` and `openingHoursSpecification` in JSON-LD | Invented map pin and trading hours | Omitted until the owner confirms them |
| Fixed cooking times (6 to 8 min, 8 min, 18 min) | Implied a time guarantees safety | Method plus the temperature/appearance check |

Decorative em and en dashes were removed from displayed prose (ranges now read
"9 to 10", "from KSh 200 up to KSh 450"). Hyphens in URLs, ids, CSS, file names
and `aria`/`data-` attributes were left alone. The brand is written "Perfect Bite
254" everywhere in customer-facing copy.

The only em dashes left in `src/` and `functions/` are inside code comments and in
the staff and owner consoles (`src/views/admin.js`, `src/views/staff.js`,
`functions/lib/routes/staff.ts`). Those are internal screens outside this scope,
and admin.js is Agent 2's area, so they were not touched.

---

## 5. Public origin contract (needs Agent 2's configuration change)

New file `src/site-url.js` is now the only place the public origin is decided.
`functions/lib/seo.ts` `siteUrl()` calls it, and every absolute URL in the
storefront is built from the result: canonical, `og:url`, `og:image`,
`twitter:image`, `/sitemap.xml` entries, the `Sitemap:` line in `/robots.txt`, and
`@id` / `url` / `offers.url` in JSON-LD.

Resolution order:

1. `SITE_URL` (or legacy `SITE_ORIGIN`) when it is a usable http(s) origin. A
   trailing slash is trimmed, a malformed value is ignored.
2. The request's own origin, but only for a real public host. Loopback
   (`localhost`, `127.0.0.1`, `0.0.0.0`, `::1`), `.local` and sandbox preview
   (`*.e2b.app`) hosts are rejected so a local run can never leak into a
   canonical or the sitemap.
3. `DEFAULT_PUBLIC_ORIGIN` in `src/site-url.js`, currently
   `https://perfectbite.pages.dev` — the origin this Pages project actually
   serves today, not a domain the business does not own.

There is no longer a hardcoded `perfectbite.co.ke` anywhere in the renderer.

### Required changes for Agent 2 (Wrangler is theirs, so this is a request)

`wrangler.toml` still pins an origin the business does not own:

```toml
[env.preview.vars]
SITE_URL = "https://preview.perfectbite.co.ke"   # not owned

[env.production.vars]
SITE_URL = "https://perfectbite.co.ke"           # unavailable
```

Needed:

1. `[env.production.vars] SITE_URL` must become the real production origin:
   `https://perfectbite254.com` **only after** that domain is registered and
   attached to the Pages project, otherwise `https://perfectbite.pages.dev`.
   It must not stay `perfectbite.co.ke`. `tools/preflight.mjs` requires a
   non-empty https origin here, so it cannot simply be deleted.
2. `[env.preview.vars] SITE_URL` should point at the preview deployment (for
   example `https://preview.perfectbite.pages.dev`) or be removed so the value
   derives from the request. `preview.perfectbite.co.ke` does not exist.
3. Leave the default `[vars] SITE_URL = ""` for local dev; the resolver falls back
   correctly, and the test suite asserts the fallback stays non-loopback.
4. Pin the production value rather than relying on derivation where possible: with
   `SITE_URL` unset, a spoofed `Host` header is the only thing between a request
   and a canonical. Pinning removes that class of cache-poisoning risk entirely.

Also worth Agent 2's attention, deliberately not edited here:

- `functions/lib/paystack.ts` builds the customer receipt email as
  `<order>@orders.perfectbite.co.ke`. That is the same unowned domain; use the
  configured origin's host or a real monitored inbox.
- `functions/lib/routes/admin.ts` (~line 838) still defaults `deliveryNote` to
  "Same-day across Nairobi · order before 5 pm" for the admin screen only. The
  public payload (`functions/lib/bootstrap.ts`) now uses the neutral default.
- `OPERATIONS.md` and the `README` describe the storefront as
  `https://perfectbite.co.ke`; the README line was updated, `OPERATIONS.md` was
  left to the deployment owner.
- Seeds still set `mpesa_account` to `Perfect Bite`. If the paybill account should
  read `Perfect Bite 254`, that is a payment setting for Agent 2 to change.

---

## 6. Image mismatches (flagged, not fixed)

`public/img/classic.jpg`, `chilli.jpg` and `cheese.jpg` all show **cooked**
sausages, so a storefront that sells raw packs is still illustrating itself with
cooked food. Until real photos of the raw pack exist, every place those photos
appear labels them, in visible copy as well as alt text:

- `SERVING_NOTE` in `src/seo-copy.js` ("Serving suggestion: the photo shows them
  cooked") is printed under the product image on the home cards, the `/order`
  cards, the product page and the About page;
- the hero fact list ends with "Photos show a serving suggestion, cooked";
- alt text reads "<product>. Serving suggestion, the sausages cooked and
  plated." and never calls the photo raw;
- `tests/storefront-copy.test.mjs` fails if a product photo ships without that
  label, or if its alt text claims the photo is raw.

Specific problems:

- `classic.jpg` — a plated sausage in a roll with a red onion and herb salad. Reads
  as a served meal, not a raw pack.
- `chilli.jpg` — a tight crop of glossy caramelised sausage. It does not show
  chilli or honey, and it is a different crop/style from the other two.
- `cheese.jpg` — 2:3 portrait with a circular mask, while the others are square,
  so the grid crops unevenly. It shows herbs, not cheese, which is the flavour it
  is supposed to illustrate.

Recommended: one consistent set of square photos of the raw, packed product (bag
or tray, with the actual sausage count visible). When they exist, drop them in at
the same paths and the copy already matches.

---

## 7. Files changed

Customer-facing copy and presentation:

- `src/seo-copy.js`, `src/seo-copy.d.ts` — brand copy, `PACK`, `PACK_POINTS`,
  `FOOD_SAFETY`, `SERVING_NOTE`, `servingAlt()`, rewritten `DEFAULT_FAQ`, new
  `flavourList()`. `COMPARISON` is gone.
- `src/site-url.js`, `src/site-url.d.ts` — new, the public origin resolver.
- `functions/lib/seo.ts` — site URL resolution, JSON-LD, head tags, all landing and
  static page copy, `staticMeta(path, base, products)`, `priceRangeLabel`.
- `functions/lib/render.ts` — product page metadata/facts, honest alt text.
- `src/views/marketing.js` — client mirror of the landing and `/order` pages.
- `src/views/home.js` — product page facts, About page, honest alt text.
- `src/views/chrome.js`, `src/views/shop.js`, `src/views/track.js`, `src/main.js`,
  `src/router.js` — footer, checkout header, tracker wording, page titles, toasts.
- `src/store.js`, `functions/lib/orders.ts` — customer status labels and hints.
- `src/pricing.js` — prose only.
- `src/app.css` — `.pack-facts` list replaces the comparison table styles.
- `tools/build.mjs` — static shell `<title>`, description and `og:description`.
- `functions/lib/bootstrap.ts` — neutral `deliveryNote` fallback.
- `migrations/seeds/0002_prod_seed.sql`, `0002_demo_seed.sql` — `delivery_note`
  default only.
- `README.md` — description and origin note.
- `tests/storefront-copy.test.mjs` — new regression suite.
- `tests/seo.test.mjs`, `tests/ui-render.test.mjs` — follow the new copy and read
  product names from `/api/bootstrap` instead of hardcoding them.
- `tools/test.mjs` — registers the new suite.

Not touched: `wrangler.toml`, `public/_headers`, `tools/preflight.mjs`,
`tools/db-*.mjs`, payment handlers (`functions/lib/paystack.ts`,
`functions/lib/routes/track.ts`, `auth.ts`, `admin.ts`), `functions/lib/crypto.ts`,
`src/views/admin.js`, `src/views/staff.js`.

---

## 8. Verification

```
npm run typecheck     # clean
npm run build         # dist/ builds
npm test              # all six suites pass, 0 failures
```

`npm test` builds, typechecks, starts `wrangler pages dev` against a local D1 and
runs: api (60 tests), seo (17), storefront copy (18), ui render (15), production
readiness (10), audit (43).

The new suite (`tests/storefront-copy.test.mjs`) locks in:

- every cooked product photo carries a visible serving-suggestion label and alt
  text that does not claim it is raw;
- no "we cook", "cook it fresh", "zero filler", "same-day", "gourmet",
  "handcrafted", "one obsession" or replacement guarantee on any public page, and
  none in the shipped client bundle;
- the FAQ states the raw nature, the "steaming hot / juices run clear / no pink
  meat" check and the 75 °C figure, with no minutes-based promise;
- every live product appears on `/order` and its own page with the D1 name, price
  and stock state, and Product JSON-LD matches D1;
- the home h1, title and Product category say "raw sausages" and no page names a
  meat, so nothing the storefront prints can be wrong about what is in the pack;
- the home meta description follows `flavourList(products)`, proving a renamed
  flavour updates the metadata;
- pack facts (800 g or more, typically 9 to 10) appear consistently;
- no em or en dash reaches the customer in storefront copy, the brand is always
  "Perfect Bite 254", and prices are `KSh` with a non-breaking space;
- no invented `aggregateRating`, `geo` or opening hours in structured data;
- canonical, `og:url`, `og:image`, sitemap `<loc>`s, the robots `Sitemap:` line
  and every JSON-LD id/url share one origin, and `perfectbite.co.ke`,
  `perfectbite.com` and `preview.perfectbite.co.ke` appear nowhere;
- `resolvePublicOrigin` prefers configuration, uses a real request host, and
  refuses loopback, sandbox and malformed values.

Owner-supplied product text is stripped before the wording assertions, so an
owner editing a product description can never fail the suite.

Rendered and read at desktop and mobile widths through the linkedom render path in
`tests/ui-render.test.mjs` (1280 px and 390 px), covering `/`, `/order`,
`/product/:id`, `/about`, `/faq`, `/contact`, `/checkout` and `/track/:id` with no
console errors. The live preview iframe cannot be used for this app because
`public/_headers` sets `X-Frame-Options: DENY` and `frame-ancestors 'none'`, which
is correct behaviour and out of scope to relax.

---

## 9. Open questions for the owner

1. Confirm the three live products in `/admin/menu` (name, price, stock) against
   Classic Sausage 1,100, Chilli Honey Heat 1,100, Cheese & Onion Sausage 1,300.
   The `meat` column still says `Pork` for all three, but it is not displayed or
   claimed anywhere, so it does not need to be right before launch.
2. Confirm or replace the seeded ingredient descriptions listed in section 1.
3. What is the real shelf life, storage temperature and freezing limit? Needed for
   the pack label before the copy can say anything more specific than "by the date
   on the pack".
4. Are allergens known (cheese, any rusk or binder in the recipe)? Nothing is
   claimed today; a label will need this and only the recipe can answer it.
5. Is same-day delivery actually offered, and with what cut-off? If yes, it can
   come back into the copy with the promise the owner will keep.
6. What is the policy for a damaged, missing or wrong pack? The copy currently
   promises only "we will look into it".
7. Business details for structured data: trading hours, a real map pin, registered
   business name, and a public phone number.
8. Is `perfectbite254.com` registered and ready to attach? Until it is, the
   canonical origin stays `https://perfectbite.pages.dev`.
9. Are the TikTok (`@perfectbite00`) and Instagram (`@perfectbites254`) handles
   current? They are published in JSON-LD `sameAs` and the footer.
10. Should new photographs of the raw pack replace the cooked plate shots?
