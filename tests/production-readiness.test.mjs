/**
 * Production-readiness verification suite:
 * - HTTP Content-Security-Policy & security headers on static + SSR routes
 * - Analytics separation (unpaid `order_placed` vs verified deduplicated `purchase`)
 * - Client checkout validation (`c-*` field keys)
 * - Coupon v2 (`pct`, `fixed`, `min_spend`, `expires_at`)
 * - Lossless product editing (`long_desc`, `ingredients`, `cooking`, `pack_size`)
 * - Manual receipt claim, unpaid cancellation (with coupon rollback), refunds, CSV & JSON backup
 * - Node >=22.12.0 pinning & deployment preflight gate (`--prod` placeholder guard)
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

let ipCounter = 1;
const nextIp = () => `10.88.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

async function call(method, path, { body, ip, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      origin: BASE,
      'cf-connecting-ip': ip ?? nextIp(),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text, headers: res.headers };
}

async function ownerCookie() {
  const res = await call('POST', '/api/admin/login', { body: { pin: '2540' } });
  assert.equal(res.status, 200, `owner login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function staffCookie() {
  const res = await call('POST', '/api/staff/login', { body: { staffId: 's1', pin: '1111' } });
  assert.equal(res.status, 200, `staff login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function placeOrder(extra = {}) {
  const res = await call('POST', '/api/orders', {
    body: {
      items: [{ id: 'classic', qty: 2 }],
      customer: {
        name: 'Wanjiku Test',
        phone: '0712998877',
        area: 'Kilimani',
        street: 'Argwings Kodhek Rd',
        landmark: 'Opposite Yaya Centre',
      },
      ...extra,
    },
  });
  return res;
}

before(async () => {
  const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
  assert.equal(res.status, 200, 'dev server must be healthy');
});

/* -------------------------------------------------------------------------- */
/* 1. Content-Security-Policy & HTTP response security headers                */
/* -------------------------------------------------------------------------- */
describe('HTTP Content-Security-Policy & security headers', () => {
  const REQUIRED_SCRIPT_HOSTS = [
    'https://www.googletagmanager.com',
    'https://connect.facebook.net',
    'https://analytics.tiktok.com',
  ];
  const REQUIRED_CONNECT_HOSTS = [
    'https://www.google-analytics.com',
    'https://analytics.google.com',
    'https://region1.google-analytics.com',
    'https://www.facebook.com',
    'https://analytics.tiktok.com',
  ];
  const REQUIRED_FRAME_HOSTS = [
    'https://www.youtube-nocookie.com',
    'https://player.vimeo.com',
    'https://www.tiktok.com',
    'https://www.instagram.com',
  ];

  test('every SSR page and static app shell route carries the exact same scoped CSP', async () => {
    const routes = ['/', '/order', '/product/classic', '/pork-sausages-nairobi', '/checkout', '/admin', '/staff'];
    const seenCsps = new Set();

    for (const route of routes) {
      const res = await fetch(`${BASE}${route}`, { headers: { 'cf-connecting-ip': nextIp() } });
      assert.equal(res.status, 200, `${route} should return 200`);
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.ok(csp.length > 80, `${route} must emit a Content-Security-Policy header`);
      seenCsps.add(csp);

      for (const host of REQUIRED_SCRIPT_HOSTS) {
        assert.ok(csp.includes(host), `${route} CSP script-src missing ${host}`);
      }
      for (const host of REQUIRED_CONNECT_HOSTS) {
        assert.ok(csp.includes(host), `${route} CSP connect-src missing ${host}`);
      }
      for (const host of REQUIRED_FRAME_HOSTS) {
        assert.ok(csp.includes(host), `${route} CSP frame-src missing ${host}`);
      }

      assert.doesNotMatch(csp, /unsafe-eval/i, `${route} CSP must never allow unsafe-eval`);
      assert.match(csp, /object-src 'none'/, `${route} CSP must disallow plugins`);
      assert.match(csp, /frame-ancestors 'none'/, `${route} CSP must prevent clickjacking`);
      assert.match(csp, /base-uri 'self'/, `${route} CSP must lock base-uri`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
    }

    assert.equal(seenCsps.size, 1, 'static _headers and Pages Functions SSR must emit the exact same CSP');
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Analytics: unpaid OrderPlaced vs verified deduplicated Purchase         */
/* -------------------------------------------------------------------------- */
describe('analytics event separation & verified-payment deduplication', () => {
  test('OrderPlaced never fires purchase; Purchase fires once only after verified payment', async () => {
    const savedWindow = globalThis.window;
    const savedSession = globalThis.sessionStorage;
    const gaEvents = [];
    const metaEvents = [];
    const ttqEvents = [];
    const store = new Map();

    globalThis.sessionStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
    globalThis.window = {
      location: { pathname: '/checkout' },
      gtag: (...args) => {
        if (args[0] === 'event') gaEvents.push({ name: args[1], params: args[2] });
      },
      fbq: (...args) => {
        if (args[0] === 'track' || args[0] === 'trackCustom') {
          metaEvents.push({ kind: args[0], name: args[1], params: args[2], opts: args[3] });
        }
      },
      ttq: {
        track: (name, params) => ttqEvents.push({ name, params }),
      },
    };

    try {
      const { setBoot, trackEvent, trackVerifiedPurchaseOnce } = await import('../src/track-analytics.js');
      setBoot({
        marketing: {
          ga4Id: 'G-TEST123456',
          metaPixelId: '123456789012345',
          tiktokPixelId: 'CCTEST1234567890',
        },
      });

      // 1. Unpaid order placement at checkout
      trackEvent('OrderPlaced', {
        orderId: 'PB-9001',
        value: 2450,
        fee: 250,
        coupon: 'KARIBU10',
        items: [{ id: 'classic', name: 'Classic Pork Sausage', price: 1100, qty: 2 }],
      });

      assert.equal(gaEvents.length, 1);
      assert.equal(gaEvents[0].name, 'order_placed', 'GA4 must receive order_placed, not purchase');
      assert.equal(gaEvents[0].params.transaction_id, 'PB-9001');
      assert.equal(gaEvents[0].params.currency, 'KES');
      assert.equal(gaEvents[0].params.value, 2450);
      assert.equal(gaEvents[0].params.items[0].item_id, 'classic');
      assert.equal(gaEvents[0].params.items[0].quantity, 2);
      assert.equal(
        gaEvents.some((e) => e.name.toLowerCase() === 'purchase'),
        false,
        'unpaid checkout must never emit GA4 purchase',
      );
      assert.equal(
        metaEvents.some((e) => e.name === 'Purchase'),
        false,
        'unpaid checkout must never emit Meta Purchase',
      );
      assert.equal(
        ttqEvents.some((e) => e.name === 'CompletePayment'),
        false,
        'unpaid checkout must never emit TikTok CompletePayment',
      );

      // 2. Unpaid order on tracker (status 2, no receipt) -> must NOT fire Purchase
      assert.equal(
        trackVerifiedPurchaseOnce({
          id: 'PB-9001',
          status: 2,
          paid: false,
          receipt: null,
          total: 2450,
          fee: 250,
          items: [{ id: 'classic', name: 'Classic Pork Sausage', price: 1100, qty: 2 }],
        }),
        false,
      );
      assert.equal(gaEvents.some((e) => e.name === 'purchase'), false);

      // 3. Verified paid order (status 3 + receipt) -> fires purchase ONCE with GA4 parameters
      const paidOrder = {
        id: 'PB-9001',
        status: 3,
        paid: true,
        receipt: 'SFK998877A',
        total: 2450,
        fee: 250,
        coupon: 'KARIBU10',
        items: [{ id: 'classic', name: 'Classic Pork Sausage', price: 1100, qty: 2 }],
      };
      assert.equal(trackVerifiedPurchaseOnce(paidOrder), true);

      const gaPurchases = gaEvents.filter((e) => e.name === 'purchase');
      assert.equal(gaPurchases.length, 1, 'GA4 purchase must fire once upon verified payment');
      assert.equal(gaPurchases[0].params.transaction_id, 'PB-9001');
      assert.equal(gaPurchases[0].params.currency, 'KES');
      assert.equal(gaPurchases[0].params.value, 2450);
      assert.equal(gaPurchases[0].params.shipping, 250);
      assert.equal(gaPurchases[0].params.coupon, 'KARIBU10');
      assert.deepEqual(gaPurchases[0].params.items, [
        { item_id: 'classic', item_name: 'Classic Pork Sausage', price: 1100, quantity: 2 },
      ]);

      const metaPurchases = metaEvents.filter((e) => e.name === 'Purchase');
      assert.equal(metaPurchases.length, 1);
      assert.deepEqual(metaPurchases[0].opts, { eventID: 'purchase_PB-9001' });

      const ttqPurchases = ttqEvents.filter((e) => e.name === 'CompletePayment');
      assert.equal(ttqPurchases.length, 1);

      // 4. Subsequent tracker polls for the same order -> deduplicated!
      assert.equal(trackVerifiedPurchaseOnce({ ...paidOrder, status: 4 }), false);
      assert.equal(trackVerifiedPurchaseOnce({ ...paidOrder, status: 5 }), false);
      assert.equal(gaEvents.filter((e) => e.name === 'purchase').length, 1, 'must never double-count purchase');
    } finally {
      globalThis.window = savedWindow;
      globalThis.sessionStorage = savedSession;
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Client checkout validation (`c-*` field keys)                           */
/* -------------------------------------------------------------------------- */
describe('client checkout form validation', () => {
  test('validateOrder populates c-* error keys matching checkout fields', async () => {
    const { parseHTML } = await import('linkedom');
    const { window } = parseHTML('<html><body></body></html>');
    const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
    const mem = new Map();
    Object.assign(globalThis, {
      document: window.document,
      window,
      localStorage: {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
        clear: () => mem.clear(),
      },
    });
    globalThis.sessionStorage = globalThis.localStorage;

    try {
      const { state } = await import('../src/store.js');
      const { validateOrder } = await import('../src/views/shop.js');

      state.boot = { areas: [{ name: 'Kilimani', fee: 250, kind: 'rider' }] };
      state.drafts = { 'c-county': 'Nairobi', 'c-name': '', 'c-phone': '123', 'c-area': '', 'c-street': '', 'c-landmark': '' };
      const bad = validateOrder();
      for (const key of ['c-name', 'c-phone', 'c-area', 'c-street', 'c-landmark']) {
        assert.ok(bad.errors[key], `expected validation error on ${key}`);
      }

      state.drafts = {
        'c-name': 'Achieng Otieno',
        'c-phone': '0722334455',
        'c-county': 'Nairobi',
        'c-area': 'Kilimani',
        'c-street': 'Kindaruma Road',
        'c-landmark': 'Green gate',
      };
      const good = validateOrder();
      assert.deepEqual(good.errors, {});
      assert.equal(good.phone, '0722334455');
    } finally {
      Object.assign(globalThis, saved);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Coupons v2, lossless product edits, claims, cancels, refunds & backups  */
/* -------------------------------------------------------------------------- */
describe('production admin, payment fallback & order lifecycle operations', () => {
  test('fixed-KSh coupons, min_spend and expires_at are enforced server-side', async () => {
    const owner = await ownerCookie();

    // Fixed KSh 300 off with minSpend 2000
    const created = await call('POST', '/api/admin/coupons', {
      headers: { cookie: owner },
      body: { code: 'CHOMA300', kind: 'fixed', amount: 300, minSpend: 2000, maxUses: 2 },
    });
    assert.equal(created.status, 200, created.text);

    // Below minSpend (1 pack = 1100) -> valid: false
    const tooSmall = await call('POST', '/api/coupons/verify', {
      body: { code: 'CHOMA300', items: [{ id: 'classic', qty: 1 }] },
    });
    assert.equal(tooSmall.status, 200);
    assert.equal(tooSmall.data.valid, false);
    assert.match(tooSmall.data?.error ?? '', /2,000/);

    // Meets minSpend (2 packs = 2200) -> exact KSh 300 off
    const valid = await call('POST', '/api/coupons/verify', {
      body: { code: 'CHOMA300', items: [{ id: 'classic', qty: 2 }] },
    });
    assert.equal(valid.status, 200, valid.text);
    assert.equal(valid.data.valid, true);
    assert.equal(valid.data.discount, 300);

    // Expired coupon -> valid: false
    const expired = await call('POST', '/api/admin/coupons', {
      headers: { cookie: owner },
      body: { code: 'OLD2020', kind: 'pct', pct: 15, expiresAt: Date.now() - 86_400_000 },
    });
    assert.equal(expired.status, 200, expired.text);
    const checkExpired = await call('POST', '/api/coupons/verify', {
      body: { code: 'OLD2020', items: [{ id: 'classic', qty: 2 }] },
    });
    assert.equal(checkExpired.status, 200);
    assert.equal(checkExpired.data.valid, false);
    assert.match(checkExpired.data?.error ?? '', /expired/i);
  });

  test('updating a product preserves short label, description, tone, stock and position on partial save', async () => {
    const owner = await ownerCookie();
    const beforeList = await call('GET', '/api/admin/products', { headers: { cookie: owner } });
    const orig = beforeList.data.products.find((p) => p.id === 'chilli');
    assert.equal(orig.short, 'Chilli Honey');
    assert.ok(orig.description.length > 10);

    // Partial save (price update only, omitting short/description/tone/stock) must NOT wipe existing fields
    const savePrice = await call('PUT', '/api/admin/products/chilli', {
      headers: { cookie: owner },
      body: {
        name: orig.name,
        price: 1150,
      },
    });
    assert.equal(savePrice.status, 200, savePrice.text);

    const afterList = await call('GET', '/api/admin/products', { headers: { cookie: owner } });
    const after = afterList.data.products.find((p) => p.id === 'chilli');
    assert.equal(after.price, 1150);
    assert.equal(after.short, 'Chilli Honey', 'multi-word short label must not be truncated on save');
    assert.equal(after.description, orig.description, 'description must not be wiped on partial save');
    assert.equal(after.tone, orig.tone, 'tone must not be reset on partial save');
    assert.equal(after.stock, orig.stock, 'stock must not be reset on partial save');
    assert.equal(after.position, orig.position, 'carousel position must not be lost');

    // Restore original price
    await call('PUT', '/api/admin/products/chilli', {
      headers: { cookie: owner },
      body: { price: orig.price },
    });
  });

  test('manual receipt claim holds for owner verification and never self-approves dispatch', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();

    // Owner enables offline M-Pesa receipt fallback
    await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { offline: true } });

    const created = await placeOrder();
    assert.equal(created.status, 200, created.text);
    const { id, trackingToken } = created.data.order;

    // Move 0 -> 1 -> 2 (ready for payment)
    await call('POST', `/api/staff/orders/${id}/advance`, { headers: { cookie: staff }, body: { to: 1 } });
    await call('POST', `/api/staff/orders/${id}/advance`, { headers: { cookie: staff }, body: { to: 2 } });

    // Customer submits manual M-Pesa receipt claim
    const claim = await call('POST', `/api/orders/${id}/claim-receipt?t=${trackingToken}`, {
      body: { receipt: 'sfk778899q', phone: '0712998877' },
    });
    assert.equal(claim.status, 200, claim.text);
    assert.equal(claim.data.status, 2);
    assert.equal(claim.data.claimedReceipt, 'SFK778899Q');

    const tracked = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
    assert.equal(tracked.status, 200);
    assert.equal(tracked.data.order.claimedReceipt, 'SFK778899Q');
    assert.equal(tracked.data.order.paid, false, 'claiming a receipt must not mark the order paid');
    assert.equal(tracked.data.order.status, 2);

    // Kitchen still cannot dispatch while unverified
    const prematureDispatch = await call('POST', `/api/staff/orders/${id}/advance`, {
      headers: { cookie: staff },
      body: { to: 4, riderName: 'Kamau', riderPhone: '0711223344' },
    });
    assert.equal(prematureDispatch.status, 409);

    // Owner verifies the claimed receipt -> unlocks status 3
    const verify = await call('POST', `/api/admin/orders/${id}/receipt`, {
      headers: { cookie: owner },
      body: { receipt: 'SFK778899Q' },
    });
    assert.equal(verify.status, 200, verify.text);
    const trackedAfter = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
    assert.equal(trackedAfter.data.order.paid, true);
    assert.equal(trackedAfter.data.order.status, 3);
    await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { offline: false } });
  });

  test('cancelling an unpaid order releases coupon usage and blocks payment; refunding adjusts net revenue', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();

    // Create single-use coupon
    await call('POST', '/api/admin/coupons', {
      headers: { cookie: owner },
      body: { code: 'ONCEONLY', kind: 'fixed', amount: 200, maxUses: 1 },
    });

    const first = await placeOrder({ coupon: 'ONCEONLY' });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.order.discount, 200);
    const firstId = first.data.order.id;
    const firstToken = first.data.order.trackingToken;

    // While first order holds ONCEONLY, a second order receives zero discount
    const exhaustedCheck = await call('POST', '/api/coupons/verify', {
      body: { code: 'ONCEONLY', items: [{ id: 'classic', qty: 2 }] },
    });
    assert.equal(exhaustedCheck.data.valid, false);

    // Owner cancels unpaid first order -> frees coupon slot
    const cancelled = await call('POST', `/api/admin/orders/${firstId}/cancel`, {
      headers: { cookie: owner },
      body: { reason: 'Customer asked to cancel before cooking' },
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.ok(Number(cancelled.data.order.cancelled_at) > 0);
    const firstTracked = await call('GET', `/api/orders/${firstId}?t=${firstToken}`);
    assert.equal(firstTracked.data.order.cancelled, true);

    // Cancelled order cannot be advanced by kitchen
    const advanceCancelled = await call('POST', `/api/staff/orders/${firstId}/advance`, {
      headers: { cookie: staff },
      body: { to: 1 },
    });
    assert.equal(advanceCancelled.status, 409);

    // Coupon is available again with KSh 200 discount!
    const second = await placeOrder({ coupon: 'ONCEONLY' });
    assert.equal(second.status, 200, second.text);
    assert.equal(second.data.order.discount, 200, 'cancelling unpaid order must restore limited coupon slot');
    const secondId = second.data.order.id;
    const secondToken = second.data.order.trackingToken;

    // Advance second order to ready & pay in demo mode, then issue partial refund
    await call('POST', `/api/staff/orders/${secondId}/advance`, { headers: { cookie: staff }, body: { to: 1 } });
    await call('POST', `/api/staff/orders/${secondId}/advance`, { headers: { cookie: staff }, body: { to: 2 } });
    const paid = await call('POST', `/api/orders/${secondId}/approve?t=${secondToken}`, { body: {} });
    assert.equal(paid.status, 200, paid.text);

    const beforeOverview = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
    const revBefore = beforeOverview.data.stats.revenueToday;

    const refunded = await call('POST', `/api/admin/orders/${secondId}/refund`, {
      headers: { cookie: owner },
      body: { amount: 500, reference: 'MPESA-REV-500', reason: 'One pack substituted' },
    });
    assert.equal(refunded.status, 200, refunded.text);
    assert.equal(refunded.data.order.refund_amount, 500);
    const secondTracked = await call('GET', `/api/orders/${secondId}?t=${secondToken}`);
    assert.equal(secondTracked.data.order.refunded, true);
    assert.equal(secondTracked.data.order.refundAmount, 500);

    const afterOverview = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
    assert.equal(afterOverview.data.stats.revenueToday, revBefore - 500, 'net revenueToday must deduct refunds');
  });

  test('orders CSV export neutralises formula injection and backup JSON strips PIN hashes', async () => {
    const owner = await ownerCookie();

    await placeOrder({
      customer: {
        name: '=cmd|"/c calc"!A0',
        phone: '0799112233',
        area: 'Westlands',
        street: '+254 Street',
        landmark: '@Corner Gate',
      },
    });

    const csv = await call('GET', '/api/admin/orders.csv', { headers: { cookie: owner } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
    assert.ok(csv.text.includes("'=cmd"), 'leading = must be neutralised for Excel/Sheets');

    const backup = await call('GET', '/api/admin/backup', { headers: { cookie: owner } });
    assert.equal(backup.status, 200);
    assert.ok(Array.isArray(backup.data.tables?.orders), 'backup includes orders');
    assert.ok(Array.isArray(backup.data.tables?.staff), 'backup includes staff metadata');
    assert.doesNotMatch(backup.text, /pin_hash|salt/i, 'backup must never expose PIN hashes or salts');
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Node >=22.12.0 alignment & deployment preflight gate                    */
/* -------------------------------------------------------------------------- */
describe('Node version alignment and production preflight gate', () => {
  test('package.json, .nvmrc and .node-version require Node >=22.12.0', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.engines?.node, '>=22.12.0');
    assert.match(readFileSync(join(root, '.nvmrc'), 'utf8').trim(), /^22/);
    assert.match(readFileSync(join(root, '.node-version'), 'utf8').trim(), /^22/);
  });

  test('preflight passes for repo checks and blocks --prod while placeholder D1 UUID is present', () => {
    const repoCheck = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(repoCheck.status, 0, `repo preflight failed:\n${repoCheck.stderr}`);

    const prodCheck = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs'), '--prod'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.notEqual(prodCheck.status, 0, 'preflight --prod must block placeholder production database_id');
    assert.match(prodCheck.stderr, /placeholder.*UUID/i);
  });
});
