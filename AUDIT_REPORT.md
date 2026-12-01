# Perfect Bite 254 — Adversarial QA & Security Audit

**Audit date:** 28 November 2026
**Branch:** `arena/eab753ba-perfectbite` (based on `8aaa765`)
**Application:** Cloudflare Pages + Functions + D1
**Result:** API, D1, rendering, SEO and production-mode smoke suites pass. This report distinguishes checks run in this environment from browser/Lighthouse work that could not be run.

## Findings and fixes

| Severity | Category | File(s) | How it broke | Fix applied | Regression coverage |
|---|---|---|---|---|---|
| Critical | Payment state machine / underpayment | `functions/lib/routes/track.ts`, `functions/lib/paystack.ts`, `functions/lib/orders.ts` | Previously, signed non-charge events or wrong currency could be trusted; converting minor units with `Math.round(amount / 100)` also accepted a payment one kobo short as exact. | Require `charge.success`, KES, a safe-integer amount exactly equal to `order.total * 100` in webhook and STK verification, status 2 and a valid reference. Payment writes are idempotent; dispatch requires status 3 plus a unique non-empty receipt. | `tests/api.test.mjs`; `tests/audit.test.mjs` webhook and dispatch suites (includes 1-kobo underpayment) |
| High | Staff session revocation | `functions/lib/crypto.ts`, `functions/lib/routes/admin.ts`, `migrations/0004_staff_session_epoch.sql` | Paused/resumed or PIN-rotated staff credentials could leave old sessions usable. | Bind the session to a PIN fingerprint and monotonically increasing session epoch. | `tests/api.test.mjs`; `tests/audit.test.mjs` pause/rotation cases |
| High | Malformed input / crash | `functions/lib/http.ts`, `functions/lib/routes/public.ts` | Valid JSON scalars, malformed cart lines and non-object customer blocks could throw and return 500. | Validate object/list shapes before reading or mapping fields; malformed requests return client errors. | `tests/audit.test.mjs` malformed-body matrix |
| High | Coupon concurrency | `functions/lib/orders.ts`, `migrations/0005_coupon_atomic_use.sql` | Parallel checkouts could all read the last coupon use before any increment and exceed `max_uses`. | D1 `BEFORE INSERT` trigger atomically reserves a use in the same transaction as order creation; a losing checkout retries without the discount. | `tests/audit.test.mjs` ten concurrent max-uses=1 checkouts |
| High | Dependency vulnerabilities | `package.json`, `package-lock.json` | Installed Wrangler/esbuild dependency tree had 8 npm audit advisories (7 high, 1 moderate), including vulnerable development-server dependencies. | Upgrade Wrangler to `^4.169.0`, esbuild to `^0.28.2`, and Workers types to `^5.20261128.1`. | `npm audit --audit-level=low` reports 0 vulnerabilities; build/typecheck/integration suite pass |
| High | Request-body shape | `functions/lib/http.ts` | `readJson` previously allowed non-object JSON to reach destructuring handlers. | Reject non-object JSON consistently before route-specific logic. | Malformed JSON-body regression matrix |
| Medium | Money validation | `functions/lib/routes/public.ts`, `functions/lib/catalog.ts` | Coercing a string quantity before validation could turn malformed input into a billable quantity. | Keep quantity uncoerced; require integer quantity 1–20. All totals, fee, availability and price come from D1. | Price tampering, quantity edge cases and stock/meat availability tests |
| Medium | Receipt validation | `functions/lib/orders.ts`, staff/admin receipt routes | Receipt length/shape rules differed between entry points. | Centralize normalization and validation; D1 uniqueness remains the final replay guard. | Receipt-shape and duplicate-receipt tests |
| Medium | PIN brute force | `functions/lib/routes/admin.ts`, `functions/lib/routes/staff.ts` | Successful login could erase evidence of earlier failed guesses. | Preserve the failure budget unless the bucket was already clean; rate limits are checked before PIN work. | Staff and owner PIN rate-limit tests |
| Medium | Session cookie flags | `functions/lib/crypto.ts`, auth routes | A Secure-by-default cookie did not work over local HTTP; cookies also needed strict attributes. | Set HttpOnly and SameSite=Strict; set Secure for HTTPS requests. | Cookie headers and authenticated request tests |
| Medium | SEO soft 404 | `functions/[[path]].ts`, `functions/lib/render.ts` | Unknown paths could be served as an indexable 200 SPA shell. | Explicit route matching; unknown paths return real 404/noindex responses, while deep links remain refreshable. | SEO and deep-route tests |
| Medium | SEO canonical/origin | `functions/lib/seo.ts`, `functions/[[path]].ts` | Preview/local request origins could leak into canonicals, OG links and feeds. | Prefer configured `SITE_URL`; derive a request origin only as fallback. | Canonical, sitemap, robots and feed assertions |
| Medium | Structured data | `functions/lib/seo.ts`, `functions/lib/render.ts` | Order FAQs were visible without matching FAQ schema. | Render FAQPage JSON-LD from the same FAQ source as page copy. | Parsed JSON-LD and visible-question assertions |
| Medium | Polling/listener leaks | `src/views/track.js`, `src/views/staff.js` | Repeated tracker visits left listeners attached; repeated failures continued polling at a fixed rate. | Remove handlers on stop and exponentially back off failures, with a bounded interval and reset on success. | Listener-count and backoff tests in `tests/audit.test.mjs` |
| Low | Dead client import | `src/views/track.js` | An unused named import referenced a symbol that did not exist. | Remove it and statically validate relative imports. | Client import-resolution test |
| Medium | Test harness payment secret | `tools/test.mjs`, `tests/audit.test.mjs` | The local test server had no Paystack secret when `.dev.vars` was absent; valid webhook tests then failed with 401 instead of exercising signed events. | Create temporary test-only local secrets for test runs and restore/remove `.dev.vars` afterward. | Full demo-mode `npm test` run |
| Medium | Production-mode regression coverage | `tools/test-production.mjs`, `package.json` | The main suite only exercised demo mode. | Add a fresh production-seed Pages dev boot with test-only secrets and explicit checks that demo controls/APIs are absent and PIN `2540` is rejected. | Production-mode smoke test run by `npm test` |

## Validation performed

- `npm test`: **153 integration tests pass** across API, SEO, rendered UI and adversarial audit suites; also boots a second clean `DEMO_MODE=false` server and passes its production-mode smoke assertions.
- Fresh local D1 resets/migrations and demo/production seeds are exercised by the test runner, including migration `0005_coupon_atomic_use.sql`.
- Build and `tsc --noEmit`: pass; build emitted no warnings. Latest reported artifacts: app JS **119.8 KB**, CSS **39.1 KB**, HTML shell **2.1 KB** (uncompressed build sizes).
- `npm audit --audit-level=low`: **0 vulnerabilities** after the Wrangler/esbuild upgrade.
- SEO/API tests cover served product imagery/fonts, deep-route refresh status, indexable and noindex routes, JSON-LD parsing, canonical/OG/feed origins, XSS payload persistence, role isolation, IDOR protection, receipts, webhooks, concurrency and session invalidation.
- `DEMO_MODE=true` and `DEMO_MODE=false` were both booted with local test-only credentials. In false mode, the demo endpoints return 404, demo strings are absent from tested route HTML, `bootstrap.demoMode` is false, the default PIN is rejected, and a configured hash works.

## Browser/Lighthouse limitation

There is no Chromium/Chrome binary or Lighthouse runner installed in this sandbox (`which chromium chromium-browser google-chrome` returned no executable). Therefore **a real headless-browser console/pageerror sweep, computed horizontal-overflow measurements at 360/390/1366 px, visual contrast verification for all six theme/campaign combinations, and Lighthouse scores were not run**. The repository’s DOM-render and responsive-structure tests pass, but they are not a substitute for layout-engine measurements. No claim of a confirmed zero-overflow or Lighthouse score is made here.

---

## Owner & Staff redesign + owner-editable pricing (29 November 2026)

**Branch:** `arena/bdc2cc9d-perfectbite` (based on `93ce1c5`)

### What changed

- **One sign-in, two roles.** `POST /api/auth/login` (username + password/PIN) issues a staff cookie for `account_role = 'staff'` and the owner cookie for `account_role = 'admin'`. The kitchen role machine and its PIN-roster login were removed from the UI; legacy `/api/staff/login` and `/api/admin/login` remain for compatibility but are not used by the dashboards.
- **Historical note (superseded by `0008_remove_default_admin.sql`):** Earlier revisions seeded `admin` / `0000` in `0007` and `ensureDefaultAdmin()`. Default credentials have since been removed from `0007` and runtime provisioning, purged on upgrade by `migrations/0008_remove_default_admin.sql`, restricted exclusively to isolated demo mode (`ENVIRONMENT=demo` + `DEMO_MODE=true`), and replaced in production by fail-closed enforcement + `tools/provision-owner.mjs`.
- **Admin console** (`/admin`): overview, order search/filter (active, pending, overdue, completed, cancelled, refunded) with full ticket detail and flexible status updates, menu CRUD + availability, staff/administrator account CRUD, password resets, enable/disable/delete, M-Pesa status + settings, business settings, audit log and backups.
- **Staff order desk** (`/staff`): incoming/active/pending/overdue/ready/out/completed/cancelled views, full order detail (customer, phone, items, quantities, prices, total, address, instructions, timestamps, status), flexible manual status updates, overdue highlighting from `orders.expected_at`.
- **RBAC enforced server-side.** Every `/api/admin/*` handler calls `requireOwner()`; every `/api/staff/*` handler calls `requireStaff()`. The audit suite walks the literal admin route table with a staff cookie and an anonymous cookie and requires 401/403 on every route.
- **Money rules preserved.** `→ Payment confirmed (3)` is only reachable through M-Pesa verification or an owner-recorded receipt. `→ Out for delivery (4)` and `→ Completed (5)` require a paid order with a locked receipt. An unpaid order cannot be completed from the dashboard.
- **Pricing.** All chargeable values are in D1 and editable at `/admin/pricing`: `products.price`, `areas.fee` (delivery and pickup), coupon `pct`/`amount`/`min_spend`. Checkout and order creation recompute from those rows; placed orders keep `order_items.price` and `orders.fee`. Marketing copy (`src/seo-copy.js`), FAQ JSON-LD and `LocalBusiness.priceRange` are filled from the same rows via `src/pricing.js`, so no price is duplicated as a literal.

### Verification performed

- `npm test`: **171 tests pass** (API 62, SEO 35, rendered UI 19, production readiness 10, audit 45) plus the isolated `DEMO_MODE=false` production smoke audit.
- Manual production-seed run (`DEMO_MODE=false`): `admin` / `0000` sign-in, new staff account sign-in, order placement, staff board, staff status update, pricing save, public bootstrap price refresh, and staff rejection on `/api/admin/pricing` (401).
- D1 parameter limit fixed: staff/admin board summaries now chunk `IN (…)` lookups, so a busy day with hundreds of orders no longer returns 500.
- Known remaining requirement (unchanged, documented in the UI): automated M-Pesa STK push needs `PAYSTACK_SECRET_KEY` as a Cloudflare Pages secret and the webhook URL registered in Paystack. Manual Till/Paybill/account settings persist in D1; the secret is never stored there or returned by an API.

---

## Payment / contact configuration, readiness feedback & deployment hygiene (1 December 2026)

**Branch:** `arena/e86b3af0-perfectbite` (based on `acd7715`)
**Scope:** payment & contact configuration behaviour, admin readiness feedback, deployment configuration, security regression tests. Catalogue seeds and storefront marketing copy were left to the other workstream.

### Payment methods actually implemented (verified by reading the code, not the UI)

| # | Method | Endpoint | Marks order paid? |
|---|---|---|---|
| 1 | Paystack M-Pesa STK push | `POST /api/orders/:id/pay` | Only after `/transaction/verify` confirms `success` + KES + exact amount + order binding |
| 2 | Paystack OTP challenge | `POST /api/orders/:id/pay/otp` | Same verification, now also order-bound (see fix below) |
| 3 | Direct transaction verify ("I have paid — check now") | `POST /api/orders/:id/pay/verify` | Yes, when Paystack confirms |
| 4 | Signed Paystack webhook | `POST /api/webhooks/paystack` | Yes — HMAC-SHA512 signature, `charge.success`, KES, exact amount, idempotent via unique `orders.receipt` |
| 5 | Manual Lipa na M-Pesa (Pochi la Biashara / Till / Paybill) + customer code claim | `POST /api/orders/:id/claim-receipt` | **Never** — stores `claimed_receipt` for owner verification |
| 6 | Owner-verified receipt | `POST /api/admin/orders/:id/receipt` | Yes (`2 → 3`), audited |
| 7 | Staff receipt entry | `POST /api/staff/orders/:id/receipt` | Yes, but only when the owner sets `offline = 1` (otherwise `403`, audited as `order.offline.blocked`) |
| 8 | Resend prompt counter | `POST /api/orders/:id/prompt` | No (see fix below) |

### Findings and fixes

| Severity | Category | File(s) | How it broke | Fix applied | Regression coverage |
|---|---|---|---|---|---|
| High | Payment authorisation / cross-order replay | `functions/lib/routes/track.ts` | `/pay/otp` verified amount and currency but **not** the order binding, so a successful Paystack reference from a different order with the same total could pay this order. | Require `verified.orderId` to match the order (or be absent) before `markPaid`, exactly like `/pay` and `/pay/verify`. | `tests/production-readiness.test.mjs` (claim/verify matrix), `tools/test-production.mjs` |
| High | Phantom M-Pesa prompt + rate-limit bypass | `functions/lib/routes/track.ts` | `/prompt` incremented `prompts_sent` and returned `200 {promptsSent}` **without contacting Paystack**, so a client could render "Prompt sent. Check your phone" with no prompt, and could hit it without the `pay` rate limit. | `/prompt` now rate-limits on the same `pay:<ip>` bucket, refuses with `409 payments_not_configured` when no secret is configured, really triggers the charge otherwise, and only counts/audits after Paystack accepted it. | New assertions in both suites (refusal, no counter increment) |
| Medium | Stranded orders / misleading customer copy | `functions/lib/routes/track.ts`, `src/views/track.js` | With no Paystack secret the API said *"use the Lipa na M-Pesa options shown on this page, or call the help line"* even when neither existed; the tracker then rendered only a bare code field. | Config-aware `409 payments_not_configured` messages, a `payment` block on the order payload, and a tracker state that says plainly that no M-Pesa details are published, that the kitchen will call, and that keeps the code form open. | `tools/test-production.mjs` (provider-unconfigured path), `tests/production-readiness.test.mjs` (rendered tracker states) |
| Medium | Admin readiness feedback | `functions/lib/paystack.ts`, `functions/lib/routes/staff.ts`, `src/views/staff.js` | `offline = 1` (staff may type a receipt) was reported as "Manual M-Pesa configured"/"Lipa na M-Pesa receipts are ON" although customers had **no** payment details, and the staff desk was told receipts were on whenever Paystack was absent — while `POST /api/staff/orders/:id/receipt` answered `403`. | Single state machine (`active` / `manual` / `receipts` / `awaiting`) in `mpesaStatus()`; published details, receipt entry and claimability are reported separately to admin and staff. | `tests/production-readiness.test.mjs` (state matrix, staff board) |
| Medium | Unowned origin published as canonical + CSRF allow-list | `wrangler.toml`, `tools/preflight.mjs` | Production `SITE_URL` was `https://perfectbite.co.ke` (unavailable) and preview pointed at a non-existent host. `SITE_URL` also feeds canonical/OG URLs, the Paystack webhook URL shown in `/admin/mpesa`, and the extra origin `assertSameOrigin()` accepts — i.e. an origin this project does not control was whitelisted. | Production and preview `SITE_URL` set to the real current origin (`https://perfectbite.pages.dev`); preflight rejects `perfectbite.co.ke`, `perfectbite.com`, non-https and non-bare origins; domain switch steps documented. | `tests/production-readiness.test.mjs` (unowned-origin rejection, bare-origin rule) |
| Medium | Contact actions | `functions/lib/bootstrap.ts`, `functions/lib/readiness.ts` | Contact numbers were published raw and links were built client-side with `` wa.me/254${value.slice(1)}``, so a blank or malformed stored value produced a dead link, and an unmonitored WhatsApp line could be offered as "support". | `contactActions()` normalises, drops unusable values, and publishes server-generated `whatsappLink` / `phoneLink` / `helpLink` plus `contactConfigured`; the storefront, footer, `/contact` and tracker render nothing when there is nothing. | `tests/production-readiness.test.mjs` (validation matrix, hidden links, rendered tracker) |
| Medium | Missing support contact was invisible to the owner | `functions/lib/readiness.ts`, `functions/lib/routes/admin.ts`, `src/views/admin.js` | Nothing told the owner that the footer, `/contact`, tracker help button and delayed-M-Pesa help line were all empty. | Blocking `contact.missing` issue with a fix link, surfaced in `/api/health`, `/api/admin/overview`, `/api/admin/settings`, `/api/admin/mpesa` and as a panel on Today / M-Pesa / Settings. | `tests/production-readiness.test.mjs` |
| Medium | "Not ready" was indistinguishable from "broken" | `functions/[[path]].ts`, `functions/lib/readiness.ts` | `/api/health` reported infrastructure only, so an unconfigured shop looked identical to a healthy one. | `ok`/`db`/`sessionConfigured` stay infrastructure; new `readiness` reports `ready`, `issues[]` with `kind: owner-config | deployment`, `severity` and an `action`, plus booleans only (no numbers). | `tests/production-readiness.test.mjs`, `tools/test-production.mjs` |
| Low | Environment isolation guardrails | `tools/preflight.mjs`, `package.json` | Preflight did not check that the default (local) context stays non-production, that the three D1 bindings differ, that remote scripts name `--env production`, that `.dev.vars`/`.env`/`backups/` are untracked, or that `PREVIEW_FRAME_ALLOW` is off in production. `db:prod` silently reset the **local** database despite its name. | All of the above enforced; `db:prod` renamed `db:prodseed`; `--dashboard-bindings` (or `PB_DASHBOARD_BINDINGS=1`) skips only the committed-UUID check, loudly, for dashboard-managed bindings. | `tests/production-readiness.test.mjs` (config matrix + preflight mutations) |

Preserved unchanged: owner provisioning and migration `0008` remediation, `requireOwner()`/`requireStaff()` on every admin/staff route, `HttpOnly; SameSite=Strict` cookies, `session_epoch` revocation, CSRF exact-origin checks, rate limits, server-side pricing, receipt uniqueness, webhook signature/amount/currency checks, and the rule that only a verified Paystack event or an owner-recorded receipt moves an order to `3 Payment confirmed`.
