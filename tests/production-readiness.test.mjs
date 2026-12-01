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
import { readFileSync, writeFileSync } from 'node:fs';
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

/* -------------------------------------------------------------------------- */
/* 5. Owner configuration readiness: payments, contact, and the difference    */
/*    between "owner has not filled it in" and "the build is broken"          */
/* -------------------------------------------------------------------------- */

async function cookToReady(id, staff) {
  await call('POST', `/api/staff/orders/${id}/advance`, { headers: { cookie: staff }, body: { to: 1 } });
  const ready = await call('POST', `/api/staff/orders/${id}/advance`, {
    headers: { cookie: staff },
    body: { to: 2 },
  });
  assert.equal(ready.status, 200, `advance to ready failed: ${ready.text}`);
}

async function resetOwnerConfig(owner) {
  await call('PUT', '/api/admin/settings', {
    headers: { cookie: owner },
    body: {
      whatsapp: '',
      phone: '',
      helpPhone: '',
      mpesaPochi: '',
      mpesaTill: '',
      mpesaPaybill: '',
      offline: false,
    },
  });
}

describe('contact configuration: validation, normalisation, generated links', () => {
  test('admin accepts every supported Kenyan format and stores one normalised form', async () => {
    const owner = await ownerCookie();
    try {
      for (const raw of ['+254712345678', '254712345678', '0712345678', '712345678', '0712 345 678', '0712-345-678', '(0712) 345 678']) {
        const saved = await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { whatsapp: raw } });
        assert.equal(saved.status, 200, `${raw} should be accepted: ${saved.text}`);
        const view = await call('GET', '/api/admin/settings', { headers: { cookie: owner } });
        assert.equal(view.data.whatsapp, '0712345678', `${raw} must normalise to 0712345678`);
        assert.equal(view.data.contact.whatsapp, '0712345678');
        assert.equal(view.data.contact.whatsappLink, 'https://wa.me/254712345678');
      }

      const phone = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { phone: '+254 700 111 222' },
      });
      assert.equal(phone.status, 200, phone.text);
      const view = await call('GET', '/api/admin/settings', { headers: { cookie: owner } });
      assert.equal(view.data.phone, '0700111222');
      assert.equal(view.data.contact.phoneLink, 'tel:+254700111222');
      assert.equal(view.data.contact.helpPhone, '0700111222', 'help line falls back to the storefront phone');
      assert.equal(view.data.contact.helpLink, 'tel:+254700111222');
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('admin rejects unsupported or foreign numbers with a field error and stores nothing', async () => {
    const owner = await ownerCookie();
    try {
      for (const bad of ['12345', '+254 712 345 67', 'abc', '+1 415 555 0100', '0800123456', '07123456789012']) {
        const res = await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { whatsapp: bad } });
        assert.equal(res.status, 400, `${bad} must be rejected`);
        assert.ok(res.data?.fields?.['k-whatsapp'], `${bad} must point at the whatsapp field`);
        const res2 = await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { phone: bad } });
        assert.equal(res2.status, 400, `${bad} must be rejected for phone too`);
        const res3 = await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { mpesaPochi: bad } });
        assert.equal(res3.status, 400, `${bad} must be rejected for Pochi la Biashara too`);
        const res4 = await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { helpPhone: bad } });
        assert.equal(res4.status, 400, `${bad} must be rejected for the help line too`);
      }
      const view = await call('GET', '/api/admin/settings', { headers: { cookie: owner } });
      assert.equal(view.data.whatsapp, '', 'a rejected value must not be persisted');
      assert.equal(view.data.phone, '');
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('blanking a contact value clears it, is audited, and removes the customer action', async () => {
    const owner = await ownerCookie();
    try {
      await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { whatsapp: '0712345678', phone: '0700111222' },
      });
      const cleared = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { whatsapp: '', phone: '' },
      });
      assert.equal(cleared.status, 200, cleared.text);
      assert.deepEqual(cleared.data.changed.sort(), ['phone', 'whatsapp']);

      const boot = await call('GET', '/api/bootstrap');
      assert.equal(boot.data.settings.whatsapp, '');
      assert.equal(boot.data.settings.phone, '');
      assert.equal(boot.data.settings.whatsappLink, '', 'no wa.me link may be published for a blank number');
      assert.equal(boot.data.settings.phoneLink, '');
      assert.equal(boot.data.settings.helpPhone, '');
      assert.equal(boot.data.settings.contactConfigured, false);

      const audit = await call('GET', '/api/admin/audit?q=settings.updated', { headers: { cookie: owner } });
      assert.equal(audit.status, 200);
      assert.ok((audit.data.log ?? []).some((l) => l.action === 'settings.updated'), 'settings changes must stay audited');
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('storefront never points a customer at an unconfigured WhatsApp line', async () => {
    const owner = await ownerCookie();
    try {
      const blank = await call('GET', '/api/bootstrap');
      assert.equal(blank.data.settings.whatsapp, '');
      assert.equal(blank.data.settings.whatsappLink, '');
      assert.ok(!JSON.stringify(blank.data).includes('wa.me'), 'no WhatsApp link may ship while WhatsApp is unconfigured');

      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { whatsapp: '0712345678' } });
      const set = await call('GET', '/api/bootstrap');
      assert.equal(set.data.settings.whatsappLink, 'https://wa.me/254712345678');
      assert.equal(set.data.settings.contactConfigured, true);
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('missing support contact is an actionable blocking owner-config issue, not a build failure', async () => {
    const owner = await ownerCookie();
    try {
      const overview = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
      assert.equal(overview.status, 200);
      const readiness = overview.data.readiness;
      assert.ok(readiness, 'overview must carry a readiness report');
      assert.equal(readiness.ready, false);
      const missing = readiness.issues.find((i) => i.key === 'contact.missing');
      assert.ok(missing, 'a missing support contact must be reported');
      assert.equal(missing.kind, 'owner-config');
      assert.equal(missing.severity, 'blocking');
      assert.match(missing.action, /\/admin\/settings/);
      assert.ok(
        !readiness.deploymentIssues.some((i) => i.key === 'contact.missing'),
        'owner configuration must never be classified as a deployment defect',
      );

      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { phone: '0700111222' } });
      const fixed = await call('GET', '/api/admin/overview', { headers: { cookie: owner } });
      assert.ok(
        !fixed.data.readiness.issues.some((i) => i.key === 'contact.missing'),
        'saving a phone number must clear the contact warning',
      );
      assert.equal(fixed.data.readiness.contact.configured, true);
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('health separates infrastructure health from owner readiness and leaks no numbers', async () => {
    const owner = await ownerCookie();
    try {
      const health = await call('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.ok, true, 'infrastructure is healthy even while owner configuration is incomplete');
      assert.equal(health.data.db, 'ok');
      assert.equal(health.data.sessionConfigured, true);
      assert.equal(health.data.readiness.ready, false, 'unconfigured payments/contact must be reported as not ready');

      const publicJson = JSON.stringify(health.data.readiness);
      for (const secret of ['0712345678', '0700111222', 'wa.me', 'tel:', 'mpesa_till', 'PAYSTACK_SECRET']) {
        assert.ok(!publicJson.includes(secret), `health readiness must not publish ${secret}`);
      }
      assert.equal(typeof health.data.readiness.payments.customerCanPay, 'boolean');
      assert.equal(typeof health.data.readiness.contact.configured, 'boolean');
      assert.ok(Array.isArray(health.data.readiness.issues));

      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { whatsapp: '0712345678' } });
      const after = await call('GET', '/api/health');
      assert.equal(after.data.readiness.contact.configured, true);
      assert.equal(after.data.readiness.contact.hasWhatsApp, true);
      assert.ok(!after.data.readiness.issues.some((i) => i.key === 'contact.missing'));
      assert.ok(!JSON.stringify(after.data.readiness).includes('0712345678'), 'numbers stay private');
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('readiness is owner-only: staff and anonymous callers are rejected', async () => {
    const staff = await staffCookie();
    for (const [method, path] of [
      ['GET', '/api/admin/settings'],
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/mpesa'],
      ['POST', '/api/admin/mpesa/test'],
    ]) {
      const anon = await call(method, path, { body: method === 'POST' ? {} : undefined });
      assert.equal(anon.status, 401, `${method} ${path} must reject anonymous callers`);
      const asStaff = await call(method, path, {
        headers: { cookie: staff },
        body: method === 'POST' ? {} : undefined,
      });
      assert.equal(asStaff.status, 401, `${method} ${path} must reject staff sessions`);
    }
  });
});

describe('payment configuration: methods, states and customer instructions', () => {
  test('admin M-Pesa status distinguishes published Lipa na M-Pesa details from staff receipt entry', async () => {
    const owner = await ownerCookie();
    try {
      // Nothing published, automated rail on (test secret on this deployment).
      const base = await call('GET', '/api/admin/mpesa', { headers: { cookie: owner } });
      assert.equal(base.status, 200, base.text);
      assert.equal(base.data.status.state, 'active');
      assert.equal(base.data.status.stkLive, true);
      assert.equal(base.data.status.manualDetailsConfigured, false);
      assert.equal(base.data.status.offlineEnabled, false);
      assert.equal(base.data.status.customerCanPay, true);
      assert.equal(base.data.status.customerCanClaim, false, 'with STK on and nothing published, claims stay closed');
      assert.ok(
        base.data.issues.some((i) => i.key === 'payments.no_manual_fallback'),
        'an automated rail with no manual fallback must be flagged',
      );
      assert.match(base.data.nextStep, /Lipa na M-Pesa/);

      // `offline = 1` only allows staff to type in a receipt; it is NOT a
      // customer-facing payment method and must not be reported as one.
      const offlineOnly = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { offline: true },
      });
      assert.equal(offlineOnly.status, 200, offlineOnly.text);
      const afterOffline = await call('GET', '/api/admin/mpesa', { headers: { cookie: owner } });
      assert.equal(afterOffline.data.status.offlineEnabled, true);
      assert.equal(afterOffline.data.status.manualDetailsConfigured, false);
      assert.equal(afterOffline.data.status.customerCanClaim, true);
      assert.equal(
        afterOffline.data.payments.manualDetailsConfigured,
        false,
        'receipt entry must not be mistaken for published M-Pesa details',
      );

      // Publishing one option clears the warning and opens claims.
      const withPochi = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { offline: false, mpesaPochi: '0712345678' },
      });
      assert.equal(withPochi.status, 200, withPochi.text);
      const afterPochi = await call('GET', '/api/admin/mpesa', { headers: { cookie: owner } });
      assert.equal(afterPochi.data.status.manualDetailsConfigured, true);
      assert.equal(afterPochi.data.status.customerCanClaim, true);
      assert.equal(afterPochi.data.payments.pochi, '0712345678');
      assert.ok(
        !afterPochi.data.issues.some((i) => i.key === 'payments.no_manual_fallback'),
        'publishing a Lipa na M-Pesa option clears the fallback warning',
      );

      const check = await call('POST', '/api/admin/mpesa/test', { headers: { cookie: owner }, body: {} });
      assert.equal(check.status, 200, check.text);
      assert.equal(check.data.liveChargeAttempted, false, 'the connection check must never charge a customer');
      assert.equal(check.data.payments.customerCanPay, true);
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('till and paybill keep their own validation and reach the customer instructions', async () => {
    const owner = await ownerCookie();
    try {
      const bad = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { mpesaTill: 'till-5432' },
      });
      assert.equal(bad.status, 400);
      const badPaybill = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { mpesaPaybill: '247247x' },
      });
      assert.equal(badPaybill.status, 400);

      const ok = await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: {
          mpesaTill: '5432 100',
          mpesaPaybill: '247247',
          mpesaAccount: 'Perfect Bite',
          mpesaInstructions: 'Use your order number as the account reference.',
        },
      });
      assert.equal(ok.status, 200, ok.text);

      const view = await call('GET', '/api/admin/mpesa', { headers: { cookie: owner } });
      assert.equal(view.data.till, '5432100', 'till must be stored as digits only');
      assert.equal(view.data.paybill, '247247');
      assert.equal(view.data.account, 'Perfect Bite');

      const boot = await call('GET', '/api/bootstrap');
      assert.equal(boot.data.settings.mpesaTill, '5432100');
      assert.equal(boot.data.settings.mpesaPaybill, '247247');
      assert.equal(boot.data.settings.manualPaymentEnabled, true);
      assert.equal(boot.data.settings.paymentState, 'active');
      assert.equal(boot.data.settings.customerCanPay, true);
      assert.match(boot.data.settings.paymentMessage, /Lipa na M-Pesa|prompt/);
      assert.match(boot.data.pricing.paymentSentence, /M-Pesa/);
      assert.ok(!JSON.stringify(boot.data).includes('PAYSTACK_SECRET'));
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('the tracker payload states what the customer can really do, including when nothing is published', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();
    try {
      const created = await placeOrder();
      assert.equal(created.status, 200, created.text);
      const { id, trackingToken } = created.data.order;
      await cookToReady(id, staff);

      const view = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(view.status, 200, view.text);
      assert.equal(view.data.payment.stkLive, true);
      assert.equal(view.data.payment.state, 'active');
      assert.equal(view.data.payment.customerCanPay, true);
      assert.equal(view.data.payment.customerCanClaim, false);
      assert.equal(view.data.contact.configured, false);
      assert.equal(view.data.contact.whatsappLink, '');
      assert.equal(view.data.contact.helpLink, '', 'no help link may be offered while no contact is configured');

      // With no manual fallback and no contact, the customer still gets a
      // truthful instruction rather than a dead end.
      assert.match(view.data.payment.message, /M-Pesa prompt/);

      await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { mpesaPochi: '0712345678', phone: '0700111222' },
      });
      const configured = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(configured.data.payment.manualDetailsConfigured, true);
      assert.equal(configured.data.payment.customerCanClaim, true);
      assert.equal(configured.data.mpesa.pochi, '0712345678');
      assert.equal(configured.data.contact.helpPhone, '0700111222');
      assert.equal(configured.data.contact.helpLink, 'tel:+254700111222');
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('a customer M-Pesa claim never marks an order paid; the owner verification does', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();
    try {
      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { mpesaPochi: '0712345678' } });
      const created = await placeOrder();
      const { id, trackingToken } = created.data.order;
      await cookToReady(id, staff);

      const code = 'RB' + String(Date.now()).slice(-8);
      const claim = await call('POST', `/api/orders/${id}/claim-receipt?t=${trackingToken}`, { body: { receipt: code } });
      assert.equal(claim.status, 200, claim.text);
      assert.equal(claim.data.claimedReceipt, code.toUpperCase());
      assert.equal(claim.data.status, 2, 'a claim must never advance the order');

      const tracked = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(tracked.data.order.paid, false);
      assert.equal(tracked.data.order.status, 2);

      const dispatch = await call('POST', `/api/staff/orders/${id}/advance`, {
        headers: { cookie: staff },
        body: { to: 4, riderName: 'Kamau', riderPhone: '0711223344' },
      });
      assert.equal(dispatch.status, 409, 'an unverified claim must not release a rider');

      // Staff may not confirm payment unless the owner enabled receipt entry.
      const staffReceipt = await call('POST', `/api/staff/orders/${id}/receipt`, {
        headers: { cookie: staff },
        body: { receipt: code },
      });
      assert.equal(staffReceipt.status, 403, 'staff receipt entry must stay off until the owner enables it');

      const verified = await call('POST', `/api/admin/orders/${id}/receipt`, {
        headers: { cookie: owner },
        body: { receipt: code },
      });
      assert.equal(verified.status, 200, verified.text);
      const paid = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(paid.data.order.paid, true);
      assert.equal(paid.data.order.status, 3);
      assert.equal(paid.data.order.receipt, code.toUpperCase());
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('the legacy prompt endpoint sends a real prompt or refuses — it never counts a phantom one', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();
    try {
      const created = await placeOrder();
      const { id, trackingToken } = created.data.order;
      await cookToReady(id, staff);

      // A Paystack secret is configured on this deployment, but the provider is
      // unreachable from here: the endpoint must say so instead of answering
      // "prompt sent" and incrementing the counter.
      const res = await call('POST', `/api/orders/${id}/prompt?t=${trackingToken}`, { body: {} });
      assert.equal(res.status, 409, `an unreachable provider must not look like a sent prompt: ${res.text}`);
      assert.equal(res.data.ok, false);
      const tracked = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(tracked.data.order.promptsSent, 0, 'a failed prompt must not be counted as sent');

      // Only the customer holding the tracking token may ask for a prompt.
      const anon = await call('POST', `/api/orders/${id}/prompt`, { body: {} });
      assert.equal(anon.status, 403);

      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { mpesaTill: '5432100' } });
      const manual = await call('GET', `/api/orders/${id}?t=${trackingToken}`);
      assert.equal(manual.data.payment.customerCanPay, true);
    } finally {
      await resetOwnerConfig(owner);
    }
  });

  test('the staff board reports the same payment facts the storefront uses', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie();
    try {
      const board = await call('GET', '/api/staff/board', { headers: { cookie: staff } });
      assert.equal(board.status, 200, board.text);
      assert.equal(board.data.payments.stkLive, true);
      assert.equal(board.data.payments.manualDetailsConfigured, false);
      assert.equal(board.data.payments.receiptEntryEnabled, false);
      assert.equal(board.data.manualMpesaConfigured, false, 'the board must not claim manual M-Pesa when nothing is published');

      await call('PUT', '/api/admin/settings', { headers: { cookie: owner }, body: { offline: true } });
      const afterOffline = await call('GET', '/api/staff/board', { headers: { cookie: staff } });
      assert.equal(afterOffline.data.payments.receiptEntryEnabled, true);
      assert.equal(afterOffline.data.payments.manualDetailsConfigured, false);

      await call('PUT', '/api/admin/settings', {
        headers: { cookie: owner },
        body: { offline: false, mpesaTill: '5432100' },
      });
      const afterTill = await call('GET', '/api/staff/board', { headers: { cookie: staff } });
      assert.equal(afterTill.data.payments.manualDetailsConfigured, true);
      assert.equal(afterTill.data.manualMpesaConfigured, true);
    } finally {
      await resetOwnerConfig(owner);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 6. Deployment configuration: origin handling & environment isolation        */
/* -------------------------------------------------------------------------- */

describe('deployment configuration: public origin and environment isolation', () => {
  test('wrangler.toml keeps production, preview and local development on separate tracks', () => {
    const toml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

    assert.match(toml, /\[env\.production\.vars\][\s\S]*ENVIRONMENT\s*=\s*"production"/);
    assert.match(toml, /\[env\.preview\.vars\][\s\S]*ENVIRONMENT\s*=\s*"preview"/);
    // The default context is what `wrangler pages dev` / `npm run dev` use.
    const beforeFirstEnv = toml.slice(0, toml.search(/^\[+env\./m));
    assert.match(beforeFirstEnv, /ENVIRONMENT\s*=\s*"development"/, 'local dev must stay development');
    assert.doesNotMatch(beforeFirstEnv, /ENVIRONMENT\s*=\s*"production"/);

    const ids = [...toml.matchAll(/database_id\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 3, 'expected local, preview and production D1 bindings');
    assert.notEqual(ids[0], ids[2], 'production must not share the local database');
    assert.notEqual(ids[1], ids[2], 'production must not share the preview database');

    for (const [name, cmd] of Object.entries(pkg.scripts)) {
      if (!cmd.includes('--remote')) continue;
      assert.match(cmd, /--env production/, `npm run ${name} may only reach a remote database in production`);
    }
  });

  test('the production public origin is the origin the site is really served from', () => {
    const toml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
    const prod = toml.slice(toml.indexOf('[env.production]'));
    const siteUrl = prod.match(/^SITE_URL\s*=\s*"([^"]+)"/m)?.[1] ?? '';
    assert.match(siteUrl, /^https:\/\//, 'SITE_URL must be https');
    assert.equal(new URL(siteUrl).origin, siteUrl, 'SITE_URL must be a bare origin with no path');
    // perfectbite.co.ke is unavailable and perfectbite.com is parked: neither
    // may be published as canonical while the domain is not owned.
    for (const unowned of ['perfectbite.co.ke', 'perfectbite.com', 'www.perfectbite.com']) {
      assert.notEqual(new URL(siteUrl).hostname, unowned, `${unowned} is not an owned origin`);
    }
    assert.equal(new URL(siteUrl).hostname, 'perfectbite.pages.dev', 'current production origin');
    assert.doesNotMatch(prod, /PREVIEW_FRAME_ALLOW\s*=\s*"true"/i);
  });

  test('preflight blocks an unowned production origin and a production default context', () => {
    const tomlPath = join(root, 'wrangler.toml');
    const original = readFileSync(tomlPath, 'utf8');
    try {
      // 1. An unowned/inactive canonical origin must fail the production gate.
      writeFileSync(
        tomlPath,
        original.replace(
          /(\[env\.production\.vars\][\s\S]*?SITE_URL\s*=\s*)"[^"]*"/,
          '$1"https://perfectbite.co.ke"',
        ),
      );
      const unowned = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs')], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.notEqual(unowned.status, 0, 'preflight must reject an unowned production origin');
      assert.match(unowned.stderr, /perfectbite\.co\.ke/);

      // 2. Local development must never be configured as production.
      writeFileSync(
        tomlPath,
        original.replace(/^ENVIRONMENT\s*=\s*"development"/m, 'ENVIRONMENT = "production"'),
      );
      const devAsProd = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs')], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.notEqual(devAsProd.status, 0, 'preflight must reject a production default context');
      assert.match(devAsProd.stderr, /Top-level \[vars\] ENVIRONMENT/);

      // 3. The committed configuration passes.
      writeFileSync(tomlPath, original);
      const repoCheck = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs')], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.equal(repoCheck.status, 0, `repo preflight failed:\n${repoCheck.stderr}`);
    } finally {
      writeFileSync(tomlPath, original);
    }
  });

  test('the dashboard-bindings opt-out is explicit, warns loudly, and is not the default', () => {
    const prod = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs'), '--prod'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.notEqual(prod.status, 0, 'the placeholder UUID must still block by default');
    assert.match(prod.stderr, /placeholder/i);

    const optOut = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs'), '--prod', '--dashboard-bindings'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(optOut.status, 0, `--dashboard-bindings must pass the gate:\n${optOut.stderr}`);
    assert.match(optOut.stderr, /SKIPPED/, 'the opt-out must warn that the binding has to be verified in the dashboard');

    const viaEnv = spawnSync(process.execPath, [join(root, 'tools', 'preflight.mjs'), '--prod'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PB_DASHBOARD_BINDINGS: '1' },
    });
    assert.equal(viaEnv.status, 0, 'PB_DASHBOARD_BINDINGS=1 must be honoured for npm scripts');
    assert.match(viaEnv.stderr, /SKIPPED/);

    assert.match(
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['deploy:prod'],
      /preflight\.mjs --prod(?! --dashboard-bindings)/,
      'npm run deploy:prod must keep the strict gate',
    );
  });

  test('no secret or local-environment file is committed', () => {
    const tracked = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
    assert.equal(tracked.status, 0, tracked.stderr);
    const files = tracked.stdout.split('\n').filter(Boolean);
    for (const forbidden of ['.dev.vars', '.env']) {
      assert.ok(!files.includes(forbidden), `${forbidden} must never be committed`);
    }
    assert.ok(!files.some((f) => f.startsWith('backups/')), 'database backups must never be committed');

    const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');
    assert.match(gitignore, /^\.dev\.vars\s*$/m);
    assert.match(gitignore, /^\.env/m);

    const example = readFileSync(join(root, '.dev.vars.example'), 'utf8');
    for (const line of example.split('\n')) {
      const m = line.match(/^(SESSION_SECRET|PAYSTACK_SECRET_KEY|OWNER_PASSWORD_HASH|OWNER_PASSWORD)=(.*)$/);
      if (m) assert.equal(m[2].trim(), '', `${m[1]} must ship empty in .dev.vars.example`);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 7. Customer-facing rendering of the payment/contact state                   */
/* -------------------------------------------------------------------------- */

describe('tracker renders the payment state the server reports', () => {
  async function renderTracker(boot, order, opts) {
    const { parseHTML } = await import('linkedom');
    const { window } = parseHTML('<html><body><main id="main"></main></body></html>');
    const saved = {
      document: globalThis.document,
      window: globalThis.window,
      localStorage: globalThis.localStorage,
      sessionStorage: globalThis.sessionStorage,
    };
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
      const { trackerView } = await import('../src/views/track.js');
      state.boot = boot;
      return trackerView(order, opts);
    } finally {
      Object.assign(globalThis, saved);
    }
  }

  const readyOrder = {
    id: 'PB-2001',
    status: 2,
    promptsSent: 0,
    cancelled: false,
    items: [{ id: 'classic', name: 'Classic Pork', price: 1150, qty: 2, note: '' }],
    fee: 250,
    total: 2550,
    claimedReceipt: null,
    receipt: null,
    paid: false,
    refundAmount: 0,
    customer: { name: 'Achieng', phone: '0722334455', area: 'Kilimani', street: 'Kindaruma Rd', landmark: 'Blue gate' },
    times: { 0: Date.now() - 60000, 2: Date.now() },
  };

  test('an automated rail renders the prompt action and never a dead contact link', async () => {
    const html = await renderTracker(
      { paystackLive: true, settings: { whatsapp: '', phone: '', helpPhone: '' } },
      readyOrder,
      {
        token: 'tok',
        mpesa: { till: '', paybill: '', account: '', instructions: '', pochi: '', helpPhone: '' },
        payment: {
          state: 'active',
          stkLive: true,
          manualDetailsConfigured: false,
          customerCanPay: true,
          customerCanClaim: false,
          message: 'prompt',
        },
        contact: { whatsapp: '', phone: '', whatsappLink: '', phoneLink: '', helpPhone: '', helpLink: '', configured: false },
      },
    );
    assert.match(html, /Send M-Pesa prompt/, 'the prompt action must render when STK is live');
    assert.ok(!html.includes('wa.me'), 'no WhatsApp link may render while WhatsApp is unconfigured');
    assert.ok(!html.includes('href="tel:'), 'no call link may render while no number is configured');
    assert.match(html, /Get help/, 'the customer keeps a route to support');
  });

  test('nothing configured: no prompt is promised and the customer is told what happens next', async () => {
    const html = await renderTracker(
      { paystackLive: false, settings: { whatsapp: '', phone: '', helpPhone: '' } },
      readyOrder,
      {
        token: 'tok',
        mpesa: { till: '', paybill: '', account: '', instructions: '', pochi: '', helpPhone: '' },
        payment: {
          state: 'awaiting',
          stkLive: false,
          manualDetailsConfigured: false,
          customerCanPay: false,
          customerCanClaim: true,
          message: 'the kitchen contacts you',
        },
        contact: { whatsapp: '', phone: '', whatsappLink: '', phoneLink: '', helpPhone: '', helpLink: '', configured: false },
      },
    );
    assert.ok(!/Send M-Pesa prompt|Resend M-Pesa prompt/.test(html), 'an automatic prompt must never be promised');
    assert.match(html, /M-Pesa details are not on this page yet/);
    assert.match(html, /0722334455/, 'the customer is told the kitchen will call the number on the order');
    assert.match(html, /Submit M-Pesa code for verification/, 'the claim path stays open so the order is not stranded');
  });

  test('manual details render the Lipa na M-Pesa instructions and a working help line', async () => {
    const html = await renderTracker(
      { paystackLive: false, settings: { whatsapp: '0712345678', phone: '0700111222', helpPhone: '0700111222' } },
      readyOrder,
      {
        token: 'tok',
        mpesa: {
          till: '5432100',
          paybill: '',
          account: '',
          instructions: 'Quote your order number.',
          pochi: '0712345678',
          helpPhone: '0700111222',
        },
        payment: {
          state: 'manual',
          stkLive: false,
          manualDetailsConfigured: true,
          customerCanPay: true,
          customerCanClaim: true,
          message: 'Lipa na M-Pesa',
        },
        contact: {
          whatsapp: '0712345678',
          phone: '0700111222',
          whatsappLink: 'https://wa.me/254712345678',
          phoneLink: 'tel:+254700111222',
          helpPhone: '0700111222',
          helpLink: 'tel:+254700111222',
          configured: true,
        },
      },
    );
    assert.ok(!/Send M-Pesa prompt/.test(html), 'no prompt button without a provider');
    assert.match(html, /Pochi la Biashara/);
    assert.match(html, /5432100/);
    assert.match(html, /Quote your order number\./);
    assert.match(html, /tel:\+254700111222/);
    assert.match(html, /KSh[\s\u00A0]?2,550/, 'the exact amount is shown next to the instructions');
  });

  test('the owner readiness panel separates owner setup from deployment defects', async () => {
    const { ownerToday, ownerMpesa } = await import('../src/views/admin.js');
    const withIssues = ownerToday({
      stats: { ordersToday: 0, revenueToday: 0, revenueWeek: 0, avgToReadyMin: 0, openOrders: 0 },
      readiness: {
        ready: false,
        issues: [
          { key: 'payments.unconfigured', kind: 'owner-config', severity: 'blocking', message: 'No usable payment method.', action: 'Open /admin/mpesa.' },
          { key: 'session.secret_missing', kind: 'deployment', severity: 'blocking', message: 'SESSION_SECRET missing.', action: 'Set a Pages secret.' },
          { key: 'payments.no_manual_fallback', kind: 'owner-config', severity: 'warning', message: 'No fallback published.', action: 'Add Pochi.' },
        ],
      },
    });
    assert.match(withIssues, /Customers cannot complete an order yet/);
    assert.match(withIssues, /Owner setup/);
    assert.match(withIssues, /Deployment/);
    assert.match(withIssues, /Open \/admin\/mpesa\./);
    assert.match(withIssues, /No fallback published\./);

    const clean = ownerToday({ stats: { ordersToday: 1 }, readiness: { ready: true, issues: [] } });
    assert.match(clean, /Payments and contact are configured\./);
    assert.ok(!clean.includes('Customers cannot complete an order yet'));

    // The M-Pesa page only renders a panel when the API actually sent issues —
    // an absent payload must never be reported as "everything is configured".
    const noIssuesPayload = ownerMpesa({ status: { state: 'active' }, nextStep: 'ok' });
    assert.ok(!noIssuesPayload.includes('Payments and contact are configured.'));

    // Unknown/hostile payloads must not throw and must escape everything.
    const hostile = ownerMpesa({
      status: { state: 'not_configured', label: '<script>alert(1)</script>' },
      issues: [{ key: 'x', kind: 'owner-config', severity: 'blocking', message: '<img src=x onerror=1>', action: '<b>fix</b>' }],
      nextStep: '<script>bad()</script>',
    });
    assert.ok(!hostile.includes('<script>alert(1)</script>'), 'status label must be escaped');
    assert.ok(!hostile.includes('<img src=x'), 'issue messages must be escaped');
    assert.match(hostile, /Awaiting setup/);
  });
});
