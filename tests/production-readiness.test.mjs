/**
 * Production-readiness verification suite:
 * - Strict `'self'` Content-Security-Policy & security headers on static + SSR routes
 * - Client checkout validation (`c-*` field keys without county/constituency bloat)
 * - Lossless product editing on partial save
 * - Manual receipt claim, unpaid cancellation, Paystack webhook payment & refunds
 * - Consolidated settings (`expectedMinutes`), CSV formula-injection guard & JSON backup
 * - Node >=22.12.0 pinning & deployment preflight gate (`--prod` placeholder guard)
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

function devVars() {
  try {
    const text = readFileSync(join(root, '.dev.vars'), 'utf8');
    return Object.fromEntries(
      text
        .split('\n')
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#') && l.includes('='))
        .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
    );
  } catch {
    return {};
  }
}
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY_TEST ?? devVars().PAYSTACK_SECRET_KEY ?? 'sk_test_perfectbite_local_only';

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
  const res = await call('POST', '/api/auth/login', { body: { username: 'admin', password: '0000' } });
  assert.equal(res.status, 200, `owner login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function staffCookie() {
  const res = await call('POST', '/api/auth/login', { body: { username: 'cook', password: '1111' } });
  assert.equal(res.status, 200, `staff login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function payOrderViaWebhook(order) {
  const reference = 'PSK-READY-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  const raw = JSON.stringify({
    event: 'charge.success',
    data: {
      status: 'success',
      reference,
      amount: order.total * 100,
      currency: 'KES',
      metadata: { order_id: order.id },
    },
  });
  const sig = createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex');
  const res = await call('POST', '/api/webhooks/paystack', {
    body: raw,
    headers: { 'x-paystack-signature': sig },
  });
  assert.equal(res.status, 200, `paystack webhook failed: ${res.text}`);
  return reference;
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
/* 1. Strict 'self' Content-Security-Policy & HTTP response security headers  */
/* -------------------------------------------------------------------------- */
describe('HTTP Content-Security-Policy & security headers', () => {
  const FORBIDDEN_CSP_HOSTS = [
    'googletagmanager.com',
    'google-analytics.com',
    'facebook.net',
    'facebook.com',
    'tiktok.com',
    'youtube-nocookie.com',
    'vimeo.com',
    'instagram.com',
  ];

  test('every SSR page and static app shell route carries the exact same strict self CSP', async () => {
    const routes = ['/', '/order', '/product/classic', '/about', '/faq', '/contact', '/checkout', '/admin', '/staff'];
    const seenCsps = new Set();

    for (const route of routes) {
      const res = await fetch(`${BASE}${route}`, { headers: { 'cf-connecting-ip': nextIp() } });
      assert.equal(res.status, 200, `${route} should return 200`);
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.ok(csp.length > 80, `${route} must emit a Content-Security-Policy header`);
      seenCsps.add(csp);

      for (const host of FORBIDDEN_CSP_HOSTS) {
        assert.ok(!csp.includes(host), `${route} CSP must not include removed third-party host ${host}`);
      }

      assert.doesNotMatch(csp, /unsafe-eval/i, `${route} CSP must never allow unsafe-eval`);
      assert.match(csp, /default-src 'self'/, `${route} CSP must lock default-src to self`);
      assert.match(csp, /script-src 'self'/, `${route} CSP must lock script-src to self`);
      assert.match(csp, /connect-src 'self'/, `${route} CSP must lock connect-src to self`);
      assert.match(csp, /frame-src 'none'/, `${route} CSP must disallow iframes`);
      assert.match(csp, /object-src 'none'/, `${route} CSP must disallow plugins`);
      assert.match(csp, /frame-ancestors 'none'/, `${route} CSP must prevent clickjacking`);
      assert.match(csp, /base-uri 'self'/, `${route} CSP must lock base-uri`);
      assert.match(csp, /form-action 'self'/, `${route} CSP must lock form-action`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
    }

    assert.equal(seenCsps.size, 1, 'static _headers and Pages Functions SSR must emit the exact same CSP');
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Client checkout validation (`c-*` field keys)                           */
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
      state.drafts = { 'c-name': '', 'c-phone': '123', 'c-area': '', 'c-street': '', 'c-landmark': '' };
      const bad = validateOrder();
      for (const key of ['c-name', 'c-phone', 'c-area', 'c-street', 'c-landmark']) {
        assert.ok(bad.errors[key], `expected validation error on ${key}`);
      }
      assert.equal(bad.errors['c-county'], undefined, 'c-county error must not exist');

      state.drafts = {
        'c-name': 'Achieng Otieno',
        'c-phone': '0722334455',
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
/* 3. Lossless product edits, claims, cancels, refunds, settings & backups    */
/* -------------------------------------------------------------------------- */
describe('production admin, payment fallback & order lifecycle operations', () => {
  test('updating a product preserves short label, description, tone, stock and position on partial save', async () => {
    const owner = await ownerCookie();
    const beforeList = await call('GET', '/api/admin/products', { headers: { cookie: owner } });
    const orig = beforeList.data.products.find((p) => p.id === 'chilli');
    assert.equal(orig.short, 'Chilli Honey');
    assert.ok(orig.description.length > 10);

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

    await call('PUT', '/api/admin/products/chilli', {
      headers: { cookie: owner },
      body: { price: orig.price },
    });
  });

  test('manual receipt claim holds for owner verification and never self-approves dispatch', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();

    await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { offline: true } });

    const created = await placeOrder();
    assert.equal(created.status, 200, created.text);
    const { id, trackingToken } = created.data.order;

    await call('POST', `/api/staff/orders/${id}/advance`, { headers: { cookie: staff }, body: { to: 1 } });
    await call('POST', `/api/staff/orders/${id}/advance`, { headers: { cookie: staff }, body: { to: 2 } });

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

    const prematureDispatch = await call('POST', `/api/staff/orders/${id}/advance`, {
      headers: { cookie: staff },
      body: { to: 4, riderName: 'Kamau', riderPhone: '0711223344' },
    });
    assert.equal(prematureDispatch.status, 409);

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

  test('cancelling an unpaid order blocks advancement; refunding a paid order deducts net revenue', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();

    const first = await placeOrder();
    assert.equal(first.status, 200, first.text);
    const firstId = first.data.order.id;
    const firstToken = first.data.order.trackingToken;

    const cancelled = await call('POST', `/api/admin/orders/${firstId}/cancel`, {
      headers: { cookie: owner },
      body: { reason: 'Customer asked to cancel before cooking' },
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.ok(Number(cancelled.data.order.cancelled_at) > 0);
    const firstTracked = await call('GET', `/api/orders/${firstId}?t=${firstToken}`);
    assert.equal(firstTracked.data.order.cancelled, true);

    const advanceCancelled = await call('POST', `/api/staff/orders/${firstId}/advance`, {
      headers: { cookie: staff },
      body: { to: 1 },
    });
    assert.equal(advanceCancelled.status, 409);

    const second = await placeOrder();
    assert.equal(second.status, 200, second.text);
    const secondOrder = second.data.order;

    await call('POST', `/api/staff/orders/${secondOrder.id}/advance`, { headers: { cookie: staff }, body: { to: 1 } });
    await call('POST', `/api/staff/orders/${secondOrder.id}/advance`, { headers: { cookie: staff }, body: { to: 2 } });
    await payOrderViaWebhook(secondOrder);

    const beforeOverview = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
    const revBefore = beforeOverview.data.stats.revenueToday;

    const refunded = await call('POST', `/api/admin/orders/${secondOrder.id}/refund`, {
      headers: { cookie: owner },
      body: { amount: 500, reference: 'MPESA-REV-500', reason: 'One pack substituted' },
    });
    assert.equal(refunded.status, 200, refunded.text);
    assert.equal(refunded.data.order.refund_amount, 500);
    const secondTracked = await call('GET', `/api/orders/${secondOrder.id}?t=${secondOrder.trackingToken}`);
    assert.equal(secondTracked.data.order.refunded, true);
    assert.equal(secondTracked.data.order.refundAmount, 500);

    const afterOverview = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
    assert.equal(afterOverview.data.stats.revenueToday, revBefore - 500, 'net revenueToday must deduct refunds');
  });

  test('consolidated settings expose expectedMinutes and omit removed campaign/pixel/overdue fields', async () => {
    const owner = await ownerCookie();
    const res = await call('PUT', '/api/admin/settings', {
      headers: { cookie: owner },
      body: { expectedMinutes: 60 },
    });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.data.changed, ['expected_minutes']);

    const view = await call('GET', '/api/admin/settings', { headers: { cookie: owner } });
    assert.equal(view.status, 200, view.text);
    assert.equal(view.data.expectedMinutes, 60);
    for (const removed of ['overdueMinutes', 'campaign', 'ga4Id', 'metaPixelId', 'tiktokPixelId', 'videos']) {
      assert.equal(view.data[removed], undefined, `settings must not expose removed field ${removed}`);
    }

    await call('PUT', '/api/admin/settings', {
      headers: { cookie: owner },
      body: { expectedMinutes: 90 },
    });
  });

  test('orders CSV export neutralises formula injection and backup JSON strips hashes and bloat tables', async () => {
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
    assert.equal(backup.data.tables?.coupons, undefined, 'backup excludes removed coupons table');
    assert.equal(backup.data.tables?.leads, undefined, 'backup excludes removed leads table');
    assert.equal(backup.data.tables?.reviews, undefined, 'backup excludes removed reviews table');
    assert.doesNotMatch(backup.text, /pin_hash|salt/i, 'backup must never expose password hashes or salts');
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Node >=22.12.0 alignment & deployment preflight gate                    */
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

  test('production migrations, seeds, and runtime prohibit default admin / 0000 provisioning and include 0008 remediation', () => {
    const m0007 = readFileSync(join(root, 'migrations', '0007_owner_staff_accounts.sql'), 'utf8');
    const prodSeed = readFileSync(join(root, 'migrations', 'seeds', '0002_prod_seed.sql'), 'utf8');
    const m0008 = readFileSync(join(root, 'migrations', '0008_remove_default_admin.sql'), 'utf8');
    const cryptoTs = readFileSync(join(root, 'functions', 'lib', 'crypto.ts'), 'utf8');
    const authTs = readFileSync(join(root, 'functions', 'lib', 'routes', 'auth.ts'), 'utf8');

    for (const [label, sql] of [
      ['0007_owner_staff_accounts.sql', m0007],
      ['0002_prod_seed.sql', prodSeed],
    ]) {
      assert.doesNotMatch(
        sql,
        /fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793|a1b2c3d4e5f60708/i,
        `${label} must not seed default admin credentials`,
      );
    }

    assert.match(m0008, /DELETE\s+FROM\s+staff/i);
    assert.match(m0008, /fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793/i);
    assert.doesNotMatch(cryptoTs, /ensureDefaultAdmin/);
    assert.doesNotMatch(authTs, /ensureDefaultAdmin/);
  });
});
