# Security & QA Audit — Perfect Bite 254

**Date:** 28 November 2026
**Scope:** the whole application — Pages Functions, D1 schema and seeds, the client
bundle, the SEO/SSR layer, and the money and state machine behind both.
**Brief:** *do not trust the existing tests; assume nothing works because it reads
correctly.* Every finding below was reproduced against a running server before it
was fixed, and every fix is covered by a test that fails on the old code.

| | |
|---|---|
| Branch | `arena/a565c3fe-perfectbite` (PR #1) |
| Audited commit | `80ae739` |
| Fixes landed | `ce0856d` |
| Test suite | **153 passing** — api 54 · seo 35 · ui 19 · audit 45 |
| Type check | `tsc --noEmit` clean |
| Build | zero warnings |

---

## 1. Summary

The audit attacked the running app rather than reading it, in both
`DEMO_MODE=true` and `DEMO_MODE=false`, with a second server configured like
production (random `SESSION_SECRET`, hashed owner PIN, a live-looking Paystack
key). A baseline worktree of `80ae739` was kept running alongside the fixed tree
so each finding could be demonstrated side by side — the "How it broke" column
records what the old code actually did, not what it looked like it might do.

**14 defects were found. 3 were critical or high enough to stop a launch:**

1. **Unpaid food could be dispatched.** The Paystack webhook trusted any event
   whose `data.status` said `success`. A signed `charge.failed`,
   `transfer.success`, `refund.processed`, or an event with no name at all,
   released the order to the kitchen as paid. Reproduced: all four paid a
   KSh 1,350 order.
2. **A revoked or paused staff login kept working.** Sessions were not bound to
   the credential. Pausing and resuming a staff member — or rotating their PIN —
   left the old cookie valid for the rest of its eight hours.
3. **Two endpoints crashed on valid JSON.** `POST /api/orders` returned 500 on a
   body of `null`, on `items: "classic"`, `items: {}` and `items: [null]`.

Everything else was a medium or low finding: pricing input coercion, a receipt
rule that disagreed with itself, leaking internal origins into canonical URLs,
soft 404s, a missing FAQ schema, two listener leaks, unbounded polling, and a
dead import that would break the tracker in a real browser.

### Severity at a glance

| Severity | Count | Fixed |
|---|---|---|
| Critical | 1 | 1 |
| High | 3 | 3 |
| Medium | 6 | 6 |
| Low | 4 | 4 |

---

## 2. Findings

> **Line numbers** refer to the fixed tree at `ce0856d`.

### F1 · Critical · Payments — the webhook believed any event

| | |
|---|---|
| **File** | `functions/lib/routes/track.ts:253–264` |
| **How it broke** | The handler checked only `data.status === 'success'`. Paystack signs *every* event it sends, so a valid HMAC plus `status: "success"` was enough — the event's own name was never inspected. `charge.failed`, `refund.processed`, `transfer.success` and a payload with no `event` key all paid the order (`2 → 3`), and `data.currency` was never checked, so a USD charge settled a KES order. |
| **Fix** | `event.event` must be exactly `charge.success`; anything else is acknowledged with `200 {ignored:true}` and does nothing. `data.currency` must be `KES` or the request is rejected with 400 and logged. Both guards run *before* the order is loaded. |
| **Test** | `a webhook is only believed when it is really Paystack` — 4 event names, 3 currencies, over/underpayment, replay. |

**Before → after** (KSh 1,350 order at status 2, valid signature):

```
event=transfer.success   → 200, status 3  ← RELEASED     now → 200, status 2
event=charge.failed      → 200, status 3  ← RELEASED     now → 200, status 2
event=refund.processed   → 200, status 3  ← RELEASED     now → 200, status 2
event=(none)             → 200, status 3  ← RELEASED     now → 200, status 2
currency=USD, amount ok  → 200, status 3  ← RELEASED     now → 400, status 2
```

### F2 · High · Authentication — sessions outlived the credential

| | |
|---|---|
| **File** | `functions/lib/crypto.ts:215`, `functions/lib/crypto.ts:244`, `functions/lib/routes/staff.ts:117`, `functions/lib/routes/admin.ts:490–516`, `migrations/0004_staff_session_epoch.sql` |
| **How it broke** | The staff cookie carried only `{k, id, name, role, exp}`. `requireStaff` re-read the row and checked `active`/`revoked`, but nothing tied the cookie to the PIN. Rotating a PIN left every old cookie working for eight hours. Worse, pausing a login ended its sessions only while paused: resuming set `active` back to 1 and the *original* cookie started working again. Reproduced: `before pause / paused / after resume` = `true / false / true`. |
| **Fix** | Sessions now carry a fingerprint over the PIN hash and a new monotonic `staff.session_epoch` column. Every owner mutation — pause, resume, PIN change, rename, revoke — increments the epoch. A session minted at epoch *n* can never validate again once the epoch moves, because there is no state to restore that would match. |
| **Test** | `pausing a staff member ends their existing session immediately` and `rotating a staff PIN ends their existing session immediately` — each asserts the cookie is dead *after* the change is undone, and that a fresh login still works. |

An earlier attempt bound the fingerprint to `pin_hash + active + revoked`.
The test caught that it was still broken on resume, which is why the fix uses a
counter rather than state.

### F3 · High · Robustness — valid JSON that is not an object

| | |
|---|---|
| **File** | `functions/lib/http.ts:69–82` |
| **How it broke** | `readJson` returned `JSON.parse(text)` unvalidated. Every handler destructures the result, so `null` produced `Cannot read properties of null` and a 500 with a stack trace. Arrays did too wherever a key was read. |
| **Fix** | `readJson` rejects anything that is not a plain object with `400 Send a JSON object.` Arrays and scalars are refused before any handler sees them; the 200 KB size cap still runs first. |
| **Test** | `a non-object JSON body is refused, not crashed on` — 6 body shapes × 6 endpoints, asserting a 4xx and never a 5xx. |

### F4 · High · Robustness — the bag's shape crashed checkout

| | |
|---|---|
| **File** | `functions/lib/routes/public.ts:98–107` |
| **How it broke** | `body.items.map(...)` ran before the shape was checked, so `items: "classic"` iterated characters, `items: {}` threw on `.map`, and `items: [null]` threw on `i.id`. All three were 500s on the public checkout endpoint. `customer` was used with the same assumption. |
| **Fix** | `Array.isArray` gate, a per-line object check that throws a field-level 400, and a `customer` block coerced to `{}` when it is not an object so validation reports a missing field rather than crashing. |
| **Test** | `a bag that is not a list of objects is refused…` and `a customer block that is not an object cannot crash checkout`. |

### F5 · Medium · Money — quantities were coerced before validation

| | |
|---|---|
| **File** | `functions/lib/routes/public.ts:107` |
| **How it broke** | The route mapped `qty: Number(i.qty ?? 0)` before `priceCart` checked `Number.isInteger`. `"3"` became a valid 3, so a type the client never sent was billed; the integer guard downstream could not tell. Reproduced: `qty="3"` → **200**. |
| **Fix** | `qty` is passed through uncoerced (`i.qty as number`) and the pricing layer rejects anything that is not a whole number from 1 to 20. `-5`, `0`, `1.5`, `999999`, `"3"`, `"NaN"`, `null` and `true` are all refused; 20 is still accepted. |
| **Test** | `quantities are integers within 1–20`. |

### F6 · Medium · Money — the receipt rule disagreed with itself

| | |
|---|---|
| **File** | `functions/lib/orders.ts:379–391` |
| **How it broke** | `offlineReceipt` accepted `/^[A-Z0-9-]{6,20}$/` and said "6 to 20"; `markPaid` accepted `{6,40}` and said "6 to 40". A real 21-character reference was refused by the kitchen form and accepted by the API, and the two error messages told staff different rules for the same field. |
| **Fix** | `RECEIPT_MIN`/`RECEIPT_MAX`, `normalizeReceipt()` and `receiptProblem()` live in `orders.ts` and both routes call them. The shape check was also split out so a space now gets "Use only letters, numbers and dashes" instead of a misleading length complaint. The form input gained `maxlength="40"`. |
| **Test** | `every way of entering a receipt applies the same rule` — 5 shapes through the kitchen route and 2 through the owner console, asserting identical behaviour and identical wording. |

### F7 · Medium · Authentication — brute-force budget reset on success

| | |
|---|---|
| **File** | `functions/lib/routes/staff.ts:~95`, `functions/lib/routes/admin.ts:~460` |
| **How it broke** | A successful login called `clear(bucket)` unconditionally, so an attacker with one known-good PIN reset their own budget, and a mistyped-then-correct sequence discarded the evidence of the misses. |
| **Fix** | `clear()` runs only when the device was already clean (`prior.remaining >= limit - 1`). Five misses followed by a correct PIN still leaves the bucket spent, so the sixth attempt is a 429. |
| **Test** | `a PIN cannot be brute-forced from one address` — 5 misses then a 429 on both `/api/staff/login` and `/api/admin/login`. |

### F8 · Medium · Configuration — the session cookie could not be set over HTTP

| | |
|---|---|
| **File** | `functions/lib/crypto.ts` (`sessionCookie` / `clearCookie`) |
| **How it broke** | `secure` defaulted to `true`, so any deployment served over plain HTTP silently failed to store the cookie — login returned 200 and the next request was anonymous. |
| **Fix** | `secure` defaults to `false`; callers pass `secureCookie(request)` which is true only on HTTPS. Cookies remain `HttpOnly; SameSite=Strict; Path=/`. |
| **Test** | Covered functionally: every authenticated test in `tests/api.test.mjs` and `tests/audit.test.mjs` signs in over the local HTTP server and then makes an authenticated request, which fails outright if the cookie is not stored. |

### F9 · Medium · Discovery — unknown URLs answered 200

| | |
|---|---|
| **File** | `functions/[[path]].ts:89`, `:234–236` |
| **How it broke** | Pages' SPA fallback returns the shell at 200 for every unmatched path, so `/definitely-not-a-page` was a soft 404 — indexable, and competing with the real pages. |
| **Fix** | A `CLIENT_ROUTE` regex mirrors `parseLocation()` in `src/router.js`, so the edge knows exactly which paths the client can render. Known routes get the shell (or the SSR page); unknown paths get `renderMissing()` with status **404** and `x-robots-tag: noindex, follow`. The legacy `/shop` alias is preserved. |
| **Test** | `an unknown path is a real 404, not a soft 200` and `every deep route still answers 200 on a refresh` (11 routes). |

### F10 · Medium · Discovery — internal origins leaked into canonical URLs

| | |
|---|---|
| **File** | `functions/[[path]].ts:186`, plus the machine-file branch |
| **How it broke** | Server-rendered pages built canonical, `og:image` and absolute links from `url.origin`, and the machine files from the same source. A preview deployment therefore published `http://127.0.0.1:8788/img/classic.jpg` as the share image and advertised localhost in `sitemap.xml`, `robots.txt` and `merchant-feed.xml`. Reproduced: canonical on `/` was `http://127.0.0.1:8777/`. |
| **Fix** | Everything uses `siteUrl(env, request)`, which prefers `SITE_URL` and only falls back to the request origin. |
| **Test** | `canonical, og:image and share text are absolute, never localhost` (5 pages) and `the sitemap and Merchant feed never advertise an internal origin` (3 files). |

### F11 · Medium · Discovery — `/order` published no FAQ schema

| | |
|---|---|
| **File** | `functions/lib/seo.ts:686,741`, `functions/lib/render.ts:150` |
| **How it broke** | `/order` printed four quick-answer questions but emitted only `LocalBusiness` and `Product` JSON-LD, so the richest opportunity for a FAQ result on the highest-intent page was unused. |
| **Fix** | The visible questions and the schema now come from one `ORDER_FAQ_COUNT = 4` constant, so the copy and the markup cannot drift apart. |
| **Test** | `/order answers the questions buyers ask, and claims them in schema` — parses every JSON-LD block, requires a `FAQPage` with ≥4 questions, and asserts each question's text actually appears on the page. |

### F12 · Medium · Performance — the tracker leaked two listeners per visit

| | |
|---|---|
| **File** | `src/views/track.js:16–25, 297–306` |
| **How it broke** | `startPolling` attached `visibilitychange` and `focus` handlers to resume instantly. `stopPolling` cleared the timer but never removed them, so every visit to a tracker left two handlers behind — each firing a fetch on the next tab focus. |
| **Fix** | The handler is stored in module-level `resumeHandlers` (declared with the other poll state, not below its first use) and removed in `stopPolling()`. |
| **Test** | `starting and stopping a poller leaves no handlers behind` — 5 start/stop cycles against a listener-counting stub, for both pollers. Verified to **fail** when the removal is deleted. |

### F13 · Medium · Performance — polling never backed off

| | |
|---|---|
| **File** | `src/views/track.js:17–18, 294–295`, `src/views/staff.js:200–204, 242` |
| **How it broke** | On a failed request both pollers scheduled the next attempt at the same 4 seconds. A customer on a dying connection, or a kitchen display left on overnight after the router drops, generated a request every four seconds indefinitely. |
| **Fix** | Consecutive failures double the interval from 4 s to a 60 s ceiling; the first success resets it to 4 s. The tracking page still stops outright on 403/404 and the kitchen on 401, as before. |
| **Test** | `a poller backs off while the network is down, and resets when it returns` — asserts growth, a bound, and a snap back to 4 s. Measured: `4000, 8000, 16000, 32000, 60000, 60000…` |

### F14 · Low · Client — a dead import that would break the tracker

| | |
|---|---|
| **File** | `src/views/track.js` |
| **How it broke** | `import { esc as _esc } from '../store.js'` referenced an export that does not exist — `store.js` never exported `esc`; only `ui.js` does. esbuild bundles by reference so the build was clean, but a real browser would fail the whole module with a link error and the tracker page would render nothing. |
| **Fix** | The unused import was removed. |
| **Test** | `every import in the client bundle resolves` — statically resolves every relative import in `src/` and checks each named import against the target's real exports. |

---

## 3. Areas attacked that held

The point of an audit is also to say what survived. Each block below is covered
by tests in `tests/audit.test.mjs`.

**Money.** Client-supplied `price`, `total`, `subtotal`, `fee` and `discount` are
ignored; the subtotal comes from D1, the fee from the `areas` table, and the
total is recomputed. Coupons are normalised (`WELCOME10`, `welcome10`,
`  WELCOME10  ` all resolve) but `pct` is capped at 90, so `total ≤ 0` is
arithmetically unreachable; attempting to create 100 %, 150 %, −50 % or a
non-numeric coupon is a 400. `uses` is incremented on order, and an exhausted
`max_uses` stops discounting. Sold-out products and `meats.X = false` are refused
even when already in the client's bag, and the Merchant feed reports
`out_of_stock` honestly.

**The state machine.** `2 → 4` is refused while unpaid (`409 This pack is not
paid for yet.`); staff cannot confirm payment (`403`); skipping, reversing and
repeating are refused; an offline receipt typed while `settings.offline === false`
is a 403; a duplicate M-Pesa code is rejected at the app *and* by the SQLite
`UNIQUE` index, including lowercase and padded variants. 10 concurrent checkouts
produce 10 unique, gapless ids; 10 concurrent advances produce exactly one 200
and nine 409s.

**Access.** A staff cookie gets 401/403 on every one of the 37 `/api/admin/*`
routes except `GET /session`, `POST /login` and `POST /logout`. The kitchen board
carries no revenue, coupon, UTM or PIN material. Forged cookies — stripped
signature, flipped signature, swapped payload — are all rejected. Cross-origin
writes are blocked for `https://evil.example` and `null`.

**Customer privacy.** `/api/orders/:id` requires the tracking token or the phone
number; wrong-phone, wrong-token and bare requests are 403 and leak no customer
name, landmark or token. The lookup form is rate limited to 15 per 10 minutes.

**Stored input.** `<img src=x onerror=…>`, `"><script>…</script>`, `<svg onload=…>`
and attribute-break payloads were pushed through `customer.name`, `street`,
`landmark`, item `note`, product copy, lead and review text. The API stores them
verbatim and does not double-encode. 100+ client template renders driven with
hostile `state.boot` were parsed in linkedom: **zero** injectable nodes.

**SEO, no JavaScript.** `curl` against `/`, `/order` and the three landing
routes: unique title, description and canonical; `og:image` returns 200
`image/jpeg`; a non-empty `<h1>` and real copy in `<main>`; every JSON-LD block
parses. Private routes carry both a `noindex` meta and an `X-Robots-Tag` header.

**Production parity.** With `DEMO_MODE=false` and a production-shaped
`.dev.vars`, there is no "Reset demo", "Example order", "Approve M-Pesa (Demo)",
demo token or `DEMO_MODE` string on any tested route, `POST /api/demo/reset` is a
404, the default PIN `2540` is rejected while the configured PIN is accepted, the
seeded staff PINs do not exist, `settings.offline` defaults to off, and no
`aggregateRating` is emitted from demo reviews. Every check passed.

---

## 4. Verification

### Test suite

```
▸ build
▸ typecheck
▸ api (contract, security, money)            54 passing
▸ seo (rendering, feeds, attribution)        35 passing
▸ ui (rendered DOM, every route)             19 passing
▸ audit (attack surface, regressions)        45 passing
✓ all suites passed                           153 total
```

`tests/audit.test.mjs` runs **last** on purpose: it exhausts rate limits, toggles
stock and offline payments, rotates PINs and writes hostile rows, any of which
would break a suite that ran after it. Every suite gets a freshly seeded
database, so the order never matters.

### Bundle

| Asset | Raw | Gzip |
|---|---|---|
| `index.html` (shell) | 2,134 B | 1,075 B |
| `styles.css` | 40,006 B | 9,885 B |
| `app.js` | 122,698 B | 39,940 B |
| **First visit, gzipped** | | **~51 KB** |

The shell is **2.1 KB**, well inside the 25 KB budget, and the build fails if it
ever exceeds it.

### 360 px layout

No browser can be installed in this sandbox (Chromium download is blocked and
`playwright-core` was removed again to keep `package.json` clean), so this was
verified by static analysis plus a width model rather than a real viewport. Both
checks are committed as tests.

- **Grids:** no fixed column wider than 360 px anywhere in the theme.
- **The one wide element:** `table.compare` has `min-width: 560px`, and it sits
  inside `.compare-wrap { overflow-x: auto }`, so the page scrolls the table, not
  the document. `body { overflow-x: clip }` is the backstop.
- **Nowrap text:** a per-glyph width model over 8 routes measured every
  `.btn`, `.chip`, `.price`, `.nowrap`, `.tabs a`, `td.num` and `.sum span`
  against a 320 px content box (360 px minus gutters). **None overflows**, so
  `KSh 1,350` never wraps inside a button.
- **Contrast:** all text pairs clear **WCAG AA 4.5:1** in both themes. The
  tightest are hero CTA 5.76:1, accent link 5.97:1 and Easter ribbon 7.16:1.

### Not verified, and why

Interactive behaviour that needs a real browser — tapping the three flavour
pills and seeing the wheel change, `<dialog>` Escape and backdrop dismissal,
back/forward and hard reload — could not be driven. The server side of those
routes is proven (every deep route returns 200 on a fresh request, and the
router's `parseLocation` is mirrored by `CLIENT_ROUTE`), and the listener and
timer behaviour is proven with stubs, but the gestures themselves are untested.
**Treat them as known-untested rather than verified.**

---

## 5. Notes for deployment

- **Migration `0004_staff_session_epoch.sql` must run before the new code.**
  Without the column every staff request fails its fingerprint check and the
  kitchen locks out. It is additive (`ALTER TABLE … DEFAULT 0`), so it is safe to
  apply to a live database, and staff will simply sign in again.
- `SITE_URL` must be set in production; canonical URLs, the sitemap, the feed and
  share images all derive from it. Falling back to the request origin is what
  leaked localhost during this audit.
- `SESSION_SECRET`, `OWNER_PIN_HASH` and `PAYSTACK_SECRET_KEY` must all be set;
  the app refuses to mint sessions with the demo fallback when
  `DEMO_MODE=false`.
- Offline receipts default to **off**. The owner has to enable them in Settings
  before the kitchen can type an M-Pesa code.

---

## 6. Files changed

| File | Change |
|---|---|
| `functions/lib/http.ts` | `readJson` rejects non-objects |
| `functions/lib/routes/public.ts` | bag and customer shape validation; no `qty` coercion |
| `functions/lib/routes/track.ts` | webhook requires `charge.success` and `KES` |
| `functions/lib/crypto.ts` | `staffFingerprint`; `secure` defaults to false; `b64urlBytes` |
| `functions/lib/routes/staff.ts` | fingerprint on login; shared receipt validator; conditional rate-limit clear |
| `functions/lib/routes/admin.ts` | `session_epoch` bump on every staff mutation; conditional clear |
| `functions/lib/orders.ts` | one receipt validator for every entry path |
| `functions/lib/types.ts` | `SessionPayload.fp` |
| `functions/[[path]].ts` | real 404s; `siteUrl` for every rendered page |
| `functions/lib/seo.ts`, `functions/lib/render.ts` | shared `ORDER_FAQ_COUNT`; FAQ schema on `/order` |
| `src/views/track.js` | listener cleanup, polling backoff, dead import removed |
| `src/views/staff.js` | listener cleanup, polling backoff, receipt `maxlength` |
| `migrations/0004_staff_session_epoch.sql` | new monotonic session epoch |
| `tests/audit.test.mjs` | 45 regression tests (new) |
| `tools/test.mjs`, `package.json` | audit suite wired into `npm test` |

---

## Appendix · Reproducing the audit

The before/after evidence in this report came from running one probe script
against two servers: a `git worktree` at the audited commit `80ae739` and the
fixed tree at `ce0856d`. Both were built with `node tools/build.mjs`, seeded with
`node tools/db-local.mjs --reset`, and served with
`npx wrangler pages dev dist --port <n> --ip 127.0.0.1`. The same requests were
sent to each, so the only variable was the code.

The probes are not committed — they are throwaway attack scripts, and every
behaviour they demonstrated is now pinned by a permanent test. To reproduce a
finding, the corresponding test name in section 2 can be run on its own against
a dev server:

```
npx wrangler pages dev dist --port 8788 --ip 127.0.0.1 &
PB_BASE=http://127.0.0.1:8788 node --test --test-force-exit \
  --test-name-pattern="a webhook is only believed" tests/audit.test.mjs
```
