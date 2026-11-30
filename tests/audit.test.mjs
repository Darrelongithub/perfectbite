/**
 * Adversarial regression suite.
 *
 * Defends:
 *   malformed input    — no request body shape may produce a 500
 *   money              — the server's arithmetic, and only the server's
 *   the state machine  — nothing reaches "out for delivery" unpaid
 *   payments           — a signed event is still not proof of payment
 *   identity           — roles, sessions, and what each may read
 *   stored input       — hostile strings survive a round trip inert
 *   crawlers           — real 404s, absolute URLs, one canonical per page
 *   client internals   — pollers, ESM imports, and deleted dead files
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pricingTokens, resolveFaq } from '../src/pricing.js';
import { DEFAULT_FAQ } from '../src/seo-copy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';
const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY_TEST ?? 'sk_test_perfectbite_local_only';

let ipCounter = 0;
const nextIp = () => `10.90.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

async function call(method, path, opts = {}) {
  const headers = {
    'cf-connecting-ip': opts.ip ?? nextIp(),
    origin: BASE,
    ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...(opts.headers ?? {})
  };
  const init = { method, headers, redirect: 'manual' };
  if (opts.body !== undefined) init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: res.status, data, text, headers: res.headers };
}

const get = (p, o) => call('GET', p, o);

const customer = () => ({
  name: 'Audit Tester',
  phone: '07' + String(10 + Math.floor(Math.random() * 89)) + String(100000 + Math.floor(Math.random() * 899999)),
  area: 'Kilimani',
  street: 'Wood Avenue',
  landmark: 'Blue gate'
});

const orderBody = (items = [{ id: 'classic', qty: 1 }], extra = {}) => ({ items, customer: customer(), ...extra });

async function newOrder(items, extra) {
  const res = await call('POST', '/api/orders', { body: orderBody(items, extra) });
  assert.equal(res.status, 200, `could not create an order: ${res.text}`);
  return res.data.order;
}

async function staffCookie(password = '1111', username = 'cook') {
  const res = await call('POST', '/api/auth/login', { body: { username, password } });
  assert.equal(res.status, 200, `staff login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function ownerCookie() {
  const res = await call('POST', '/api/auth/login', { body: { username: 'admin', password: '0000' } });
  assert.equal(res.status, 200, `owner login failed: ${res.text}`);
  return (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
}

async function advanceTo(order, status) {
  const staff = await staffCookie();
  for (let to = 1; to <= status; to++) {
    if (to === 3) throw new Error('payment is not a staff step');
    const body = to === 4 ? { to, riderName: 'Kim', riderPhone: '0722000111' } : { to };
    const res = await call('POST', `/api/staff/orders/${order.id}/advance`, { body, headers: { cookie: staff } });
    assert.equal(res.status, 200, `advance to ${to} failed: ${res.text}`);
  }
  return order;
}

async function readyOrder() {
  const o = await newOrder();
  await advanceTo(o, 2);
  return o;
}

function signWebhook(raw) {
  return createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex');
}

async function postWebhook(event, signature) {
  const raw = JSON.stringify(event);
  return call('POST', '/api/webhooks/paystack', {
    body: raw,
    headers: { 'x-paystack-signature': signature ?? signWebhook(raw) }
  });
}

const chargeEvent = (order, over = {}) => ({
  event: 'charge.success',
  data: {
    reference: 'AUDIT-' + Math.random().toString(36).slice(2, 10).toUpperCase(),
    status: 'success',
    amount: order.total * 100,
    currency: 'KES',
    metadata: { order_id: order.id },
    ...over
  }
});

before(async () => {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error('unhealthy');
  } catch {
    throw new Error(`needs the dev server on ${BASE} — run npm test`);
  }
});

/* -------------------------------------------------------------------------- */
/* Malformed input                                                            */
/* -------------------------------------------------------------------------- */

describe('no request body shape can produce a 500', () => {
  const ENDPOINTS = [
    ['POST', '/api/orders'],
    ['POST', '/api/orders/lookup'],
    ['POST', '/api/auth/login']
  ];
  const BODIES = ['null', '[]', '"a string"', '42', 'true', '{}'];

  test('a non-object JSON body is refused, not crashed on', async () => {
    for (const [method, path] of ENDPOINTS) {
      for (const body of BODIES) {
        const res = await call(method, path, { body });
        assert.ok(res.status < 500, `${method} ${path} with body ${body} → ${res.status}`);
        assert.ok([400, 401, 403, 422].includes(res.status), `${method} ${path} ${body} should be a 4xx, got ${res.status}`);
      }
    }
  });

  test('a bag that is not a list of objects is refused, not crashed on', async () => {
    for (const items of ['classic', 42, {}, [null], [42], ['classic'], [[{ id: 'classic' }]]]) {
      const res = await call('POST', '/api/orders', { body: { items, customer: customer() } });
      assert.ok(res.status >= 400 && res.status < 500, `items=${JSON.stringify(items)} → ${res.status}`);
    }
  });

  test('a customer block that is not an object cannot crash checkout', async () => {
    for (const cust of ['me', null, 42, [], [{ name: 'x' }]]) {
      const res = await call('POST', '/api/orders', { body: { items: [{ id: 'classic', qty: 1 }], customer: cust } });
      assert.ok(res.status >= 400 && res.status < 500, `customer=${JSON.stringify(cust)} → ${res.status}`);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Money & stock                                                              */
/* -------------------------------------------------------------------------- */

describe('the server prices the order, and only the server', () => {
  test('client-supplied totals, fees and discounts are ignored', async () => {
    const res = await call('POST', '/api/orders', {
      body: orderBody([{ id: 'classic', qty: 1 }], { price: 1, total: 1, subtotal: 1, fee: 0, discount: 99999, coupon: 'WELCOME10', deliveryFee: 0 })
    });
    assert.equal(res.status, 200);
    const o = res.data.order;
    const boot = (await get('/api/bootstrap')).data;
    const classic = boot.products.find(p => p.id === 'classic');
    const area = boot.areas.find(a => a.name === 'Kilimani');
    assert.equal(o.subtotal, classic.price, 'subtotal must come from D1, not the request');
    assert.equal(o.discount, 0, 'discounts cannot be smuggled');
    assert.equal(o.fee, area.fee, 'the delivery fee must come from the areas table');
    assert.equal(o.total, classic.price + area.fee, 'total must be subtotal + fee');
    assert.ok(Number.isInteger(o.total), 'money is whole shillings');
  });

  test('quantities are integers within 1–20', async () => {
    for (const qty of [-5, 0, 1.5, 999999, 'NaN', null, undefined, '3', true]) {
      const res = await call('POST', '/api/orders', { body: orderBody([{ id: 'classic', qty }]) });
      assert.ok(res.status >= 400 && res.status < 500, `qty=${JSON.stringify(qty)} → ${res.status}`);
    }
    const ok = await call('POST', '/api/orders', { body: orderBody([{ id: 'classic', qty: 20 }]) });
    assert.equal(ok.status, 200);
  });

  test('an unknown product or area cannot be ordered at a made-up price', async () => {
    for (const body of [
      orderBody([{ id: 'beef', qty: 1 }]),
      orderBody([{ id: '', qty: 1 }]),
      { ...orderBody(), customer: { ...customer(), area: 'Atlantis' } },
      orderBody([])
    ]) {
      const res = await call('POST', '/api/orders', { body });
      assert.ok(res.status >= 400 && res.status < 500, `${JSON.stringify(body).slice(0, 60)} → ${res.status}`);
    }
  });
});

describe('stock and availability are enforced server-side', () => {
  test('an item that sells out between bag and checkout is refused', async () => {
    const owner = await ownerCookie();
    await call('POST', '/api/admin/products/chilli/stock', { body: { stock: false }, headers: { cookie: owner } });
    const res = await call('POST', '/api/orders', { body: orderBody([{ id: 'chilli', qty: 1 }]) });
    await call('POST', '/api/admin/products/chilli/stock', { body: { stock: true }, headers: { cookie: owner } });
    assert.equal(res.status, 400, 'a sold-out pack must be refused even if it is in the client bag');
  });
});

/* -------------------------------------------------------------------------- */
/* The state machine                                                          */
/* -------------------------------------------------------------------------- */

describe('nothing is dispatched unpaid', () => {
  test('the staff board can never confirm a payment', async () => {
    const o = await readyOrder();
    const staff = await staffCookie();
    const res = await call('POST', `/api/staff/orders/${o.id}/advance`, { body: { to: 3 }, headers: { cookie: staff } });
    assert.equal(res.status, 403, 'payment is not a kitchen button');
    const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(after.data.order.status, 2, 'the order must stay unpaid');
  });

  test('2 → 4 is refused while the order is unpaid', async () => {
    const o = await readyOrder();
    const staff = await staffCookie();
    const res = await call('POST', `/api/staff/orders/${o.id}/advance`, {
      body: { to: 4, riderName: 'Kim', riderPhone: '0722000111' },
      headers: { cookie: staff }
    });
    assert.equal(res.status, 409, 'unpaid packs do not leave the kitchen');
    assert.match(res.text, /not paid/i);
  });

  test('skipping, reversing and repeating a transition are all refused', async () => {
    const o = await readyOrder();
    const staff = await staffCookie();
    for (const to of [5, 0, 9, -1, 1]) {
      const res = await call('POST', `/api/staff/orders/${o.id}/advance`, { body: { to }, headers: { cookie: staff } });
      assert.ok(res.status >= 400 && res.status < 500, `2 → ${to} must be refused, got ${res.status}`);
    }
  });

  test('an offline receipt is refused while the owner has it switched off', async () => {
    const owner = await ownerCookie();
    const settings = (await get('/api/admin/settings', { headers: { cookie: owner } })).data;
    assert.equal(settings.offline, false, 'this test assumes offline payments start switched off');

    const o = await readyOrder();
    const staff = await staffCookie();
    const res = await call('POST', `/api/staff/orders/${o.id}/receipt`, { body: { receipt: 'AUDIT12345' }, headers: { cookie: staff } });
    assert.equal(res.status, 403, 'a receipt typed in while offline payments are off must be refused');
  });

  test('a duplicate M-Pesa receipt cannot pay two orders', async () => {
    const owner = await ownerCookie();
    await call('PUT', '/api/admin/settings', { body: { offline: true }, headers: { cookie: owner } });
    try {
      const staff = await staffCookie();
      const a = await readyOrder();
      const b = await readyOrder();
      const code = 'DUPAUD' + Math.floor(Math.random() * 90000);

      const first = await call('POST', `/api/staff/orders/${a.id}/receipt`, { body: { receipt: code }, headers: { cookie: staff } });
      assert.equal(first.status, 200, first.text);

      for (const variant of [code, code.toLowerCase(), `  ${code}  `]) {
        const res = await call('POST', `/api/staff/orders/${b.id}/receipt`, { body: { receipt: variant }, headers: { cookie: staff } });
        assert.equal(res.status, 409, `"${variant}" should be refused as already used`);
      }
    } finally {
      await call('PUT', '/api/admin/settings', { body: { offline: false }, headers: { cookie: owner } });
    }
  });

  test('every way of entering a receipt applies the same rule', async () => {
    const owner = await ownerCookie();
    await call('PUT', '/api/admin/settings', { body: { offline: true }, headers: { cookie: owner } });
    try {
      const staff = await staffCookie();
      const cases = [
        ['SHORT', 400, 'five characters is too short'],
        ['ABCDEF', 200, 'six characters is the shortest accepted'],
        ['X'.repeat(41), 400, 'too long'],
        ['BAD CODE', 400, 'a space is not a reference character'],
        ['ACC-1234', 200, 'a realistic M-Pesa style code'],
        ['PAYSTACK-REF-1234567890', 200, 'a long Paystack reference is valid']
      ];
      for (const [receipt, expected, why] of cases) {
        const o = await readyOrder();
        const res = await call('POST', `/api/staff/orders/${o.id}/receipt`, { body: { receipt }, headers: { cookie: staff } });
        assert.equal(res.status, expected, `${JSON.stringify(receipt)} (${why}) → ${res.status}: ${res.text}`);
      }

      const o1 = await readyOrder();
      const ownerLong = await call('POST', `/api/admin/orders/${o1.id}/receipt`, {
        body: { receipt: 'OWNER-REF-' + Math.random().toString(36).slice(2, 12).toUpperCase() },
        headers: { cookie: owner }
      });
      assert.equal(ownerLong.status, 200, ownerLong.text);
      const o2 = await readyOrder();
      const ownerShort = await call('POST', `/api/admin/orders/${o2.id}/receipt`, {
        body: { receipt: 'BAD CODE' },
        headers: { cookie: owner }
      });
      assert.equal(ownerShort.status, 400);
      assert.match(ownerShort.text, /letters, numbers and dashes/, 'both paths must explain the rule the same way');
    } finally {
      await call('PUT', '/api/admin/settings', { body: { offline: false }, headers: { cookie: owner } });
    }
  });

  test('concurrent checkouts get unique sequential ids', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => call('POST', '/api/orders', { body: orderBody() }))
    );
    const ids = results.map(r => r.data?.order?.id);
    for (const r of results) assert.equal(r.status, 200, r.text);
    assert.equal(new Set(ids).size, ids.length, `duplicate order ids: ${ids.join(',')}`);
    const seqs = ids.map(id => Number(id.replace('PB-', ''))).sort((a, b) => a - b);
    for (let i = 1; i < seqs.length; i++) {
      assert.equal(seqs[i] - seqs[i - 1], 1, `the order sequence has a gap: ${seqs.join(',')}`);
    }
  });

  test('concurrent advances on one ticket: exactly one wins', async () => {
    const o = await newOrder();
    const staff = await staffCookie();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        call('POST', `/api/staff/orders/${o.id}/advance`, { body: { to: 1 }, headers: { cookie: staff } })
      )
    );
    assert.equal(results.filter(r => r.status === 200).length, 1, 'only one advance may succeed');
    for (const r of results.filter(r => r.status !== 200)) {
      assert.equal(r.status, 409, 'a losing racer must be told the ticket moved');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Payments                                                                   */
/* -------------------------------------------------------------------------- */

describe('a webhook is only believed when it is really Paystack', () => {
  test('an unsigned or mis-signed event is refused', async () => {
    const o = await readyOrder();
    const raw = JSON.stringify(chargeEvent(o));
    for (const sig of [undefined, '', 'deadbeef', '0'.repeat(128)]) {
      const res = await call('POST', '/api/webhooks/paystack', { body: raw, headers: sig === undefined ? {} : { 'x-paystack-signature': sig } });
      assert.equal(res.status, 401, `signature ${String(sig ?? 'missing').slice(0, 20)} must be refused`);
    }
    const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(after.data.order.status, 2, 'the order must still be unpaid');
  });

  test('an underpayment does not release the pack', async () => {
    const o = await readyOrder();
    for (const amount of [1000, 1, order90(o), o.total * 100 - 1]) {
      const res = await postWebhook(chargeEvent(o, { amount }));
      assert.ok(res.status >= 400, `amount ${amount} for a ${o.total} order must be refused`);
    }
    const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(after.data.order.status, 2, 'an underpaid pack stays in the kitchen');
  });

  test('a signed event for the wrong currency does not release the pack', async () => {
    const o = await readyOrder();
    const res = await postWebhook(chargeEvent(o, { currency: 'USD' }));
    assert.equal(res.status, 400);
    const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(after.data.order.status, 2);
  });

  test('any event other than charge.success is ignored', async () => {
    for (const event of ['transfer.success', 'charge.failed', 'charge.dispute.create', 'refund.processed', undefined]) {
      const o = await readyOrder();
      const res = await postWebhook({ ...chargeEvent(o), event });
      assert.equal(res.status, 200, `${event} should be acknowledged`);
      assert.equal(res.data.ignored, true, `${event} must be ignored rather than acted on`);
      const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
      assert.equal(after.data.order.status, 2, `${event} must not pay an order`);
    }
  });

  test('an exact payment pays once, and a replay is idempotent', async () => {
    const o = await readyOrder();
    const first = await postWebhook(chargeEvent(o));
    assert.equal(first.status, 200, first.text);
    const paid = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(paid.data.order.status, 3);

    const same = await postWebhook(chargeEvent(o));
    assert.equal(same.status, 200, 'a redelivered webhook must not error');
    const withNewRef = await postWebhook(chargeEvent(o, { reference: 'AUDIT-REPLAY-2' }));
    assert.equal(withNewRef.status, 200);
    assert.equal(withNewRef.data.ignored, true, 'a second payment attempt on a paid order is ignored');
    const after = await call('GET', `/api/orders/${o.id}?t=${o.trackingToken}`);
    assert.equal(after.data.order.status, 3, 'the order stays paid exactly once');
  });
});

function order90(o) {
  return Math.max(100, o.total * 100 - 50000);
}

/* -------------------------------------------------------------------------- */
/* Identity and access                                                        */
/* -------------------------------------------------------------------------- */

describe('roles stay in their lane', () => {
  test('a kitchen session cannot reach any owner endpoint', async () => {
    const routes = readFileSync(join(root, 'functions/lib/routes/admin.ts'), 'utf8');
    const found = [...routes.matchAll(/\['(GET|POST|PUT|DELETE)', '([^']+)'/g)].map(m => `${m[1]} ${m[2]}`);
    assert.ok(found.length >= 15, `expected admin route table, found ${found.length}`);

    const staff = await staffCookie();
    for (const route of found) {
      const [method, path] = route.split(' ');
      const res = await call(method, '/api/admin' + path.replace(':id', 'PB-1042'), {
        body: method === 'GET' ? undefined : { price: 1, to: 4, password: '0000', active: true },
        headers: { cookie: staff }
      });
      assert.ok([401, 403].includes(res.status), `staff reached ${method} /api/admin${path} → ${res.status}`);
    }
  });

  test('an anonymous caller cannot reach any owner endpoint', async () => {
    const routes = readFileSync(join(root, 'functions/lib/routes/admin.ts'), 'utf8');
    const found = [...routes.matchAll(/\['(GET|POST|PUT|DELETE)', '([^']+)'/g)].map(m => `${m[1]} ${m[2]}`);
    for (const route of found) {
      const [method, path] = route.split(' ');
      const res = await call(method, '/api/admin' + path.replace(':id', '1'), { body: method === 'GET' ? undefined : {} });
      assert.ok([401, 403].includes(res.status), `anonymous reached ${method} /api/admin${path} → ${res.status}`);
    }
  });

  test('the kitchen board carries no commercial data', async () => {
    const staff = await staffCookie();
    const res = await get('/api/staff/board', { headers: { cookie: staff } });
    assert.equal(res.status, 200);
    const board = res.data;
    const serialised = JSON.stringify(board);
    for (const forbidden of ['pin_hash', 'pin_salt', 'coupon', 'utm_source', 'revenue', 'leads', 'products']) {
      assert.equal(serialised.includes(forbidden), false, `the board leaks ${forbidden}`);
    }
    assert.ok(Array.isArray(board.orders));
    assert.ok(board.orders[0].items[0].price >= 1, 'staff need item prices to hand over an order');
  });

  test('pausing a staff member ends their existing session immediately', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie('1111', 'cook');
    assert.equal((await get('/api/auth/session', { headers: { cookie: staff } })).data.signedIn, true);

    try {
      await call('PUT', '/api/admin/staff/s1', { body: { active: false }, headers: { cookie: owner } });
      const after = await get('/api/auth/session', { headers: { cookie: staff } });
      assert.equal(after.data.signedIn, false, 'a paused staff cookie must stop working at once');
    } finally {
      await call('PUT', '/api/admin/staff/s1', { body: { active: true }, headers: { cookie: owner } });
    }
    assert.equal((await get('/api/auth/session', { headers: { cookie: staff } })).data.signedIn, false);
  });

  test('rotating a staff password ends their existing session immediately', async () => {
    const owner = await ownerCookie();
    const staff = await staffCookie('1111', 'cook');
    try {
      await call('PUT', '/api/admin/staff/s1', { body: { password: '9753' }, headers: { cookie: owner } });
      assert.equal(
        (await get('/api/auth/session', { headers: { cookie: staff } })).data.signedIn,
        false,
        'a session minted against the old password must die with it'
      );
    } finally {
      await call('PUT', '/api/admin/staff/s1', { body: { password: '1111' }, headers: { cookie: owner } });
    }
  });

  test('a tampered session cookie is refused', async () => {
    const cookie = await ownerCookie();
    const [name, value] = cookie.split('=');
    const [body, sig] = decodeURIComponent(value).split('.');
    for (const forged of [`${body}`, `${body}.${'0'.repeat(sig.length)}`, `${body}.`, 'x.y']) {
      const res = await get('/api/admin/overview', { headers: { cookie: `${name}=${encodeURIComponent(forged)}` } });
      assert.equal(res.status, 401, `forged cookie "${forged.slice(0, 24)}" must be refused`);
    }
  });

  test('a password cannot be brute-forced from one address', async () => {
    const ip = '10.90.250.250';
    for (let i = 1; i <= 5; i++) {
      const res = await call('POST', '/api/auth/login', { body: { username: 'cook', password: '000' + i }, ip });
      assert.equal(res.status, 400, `attempt ${i} should be a plain rejection`);
    }
    const blocked = await call('POST', '/api/auth/login', { body: { username: 'cook', password: '1111' }, ip });
    assert.equal(blocked.status, 429, 'the sixth attempt from one address must be locked out');

    const ownerIp = '10.90.250.251';
    for (let i = 1; i <= 5; i++) {
      await call('POST', '/api/auth/login', { body: { username: 'admin', password: '900' + i }, ip: ownerIp });
    }
    const ownerBlocked = await call('POST', '/api/auth/login', { body: { username: 'admin', password: '0000' }, ip: ownerIp });
    assert.equal(ownerBlocked.status, 429);
  });

  test('a cross-site write is refused', async () => {
    for (const origin of ['https://evil.example', 'null']) {
      const res = await call('POST', '/api/orders', {
        body: orderBody(),
        headers: { origin }
      });
      assert.equal(res.status, 403, `origin ${origin} must be refused`);
    }
  });
});

describe('a customer order is private', () => {
  const LEAKS = ['Example Customer', 'Example Apartments', 'Blue gate', 'trackingToken'];

  test('an order cannot be read without its phone or token', async () => {
    for (const path of ['/api/orders/PB-1042', '/api/orders/PB-1042?phone=0712345678', '/api/orders/PB-1042?t=wrongtoken']) {
      const res = await get(path);
      assert.ok(res.status >= 400, `${path} must not answer ${res.status}`);
      for (const leak of LEAKS) assert.equal(res.text.includes(leak), false, `${path} leaked ${leak}`);
    }
  });

  test('the lookup form is rate-limited so phones cannot be enumerated', async () => {
    const ip = '10.90.249.249';
    for (let i = 0; i < 15; i++) {
      await call('POST', '/api/orders/lookup', { body: { orderId: 'PB-1042', phone: '0712345' + String(100 + i) }, ip });
    }
    const blocked = await call('POST', '/api/orders/lookup', { body: { orderId: 'PB-1042', phone: '0700000042' }, ip });
    assert.equal(blocked.status, 429, 'guessing must get expensive');
  });
});

/* -------------------------------------------------------------------------- */
/* Stored input                                                               */
/* -------------------------------------------------------------------------- */

describe('hostile customer input survives a round trip inert', () => {
  const XSS = [
    '<img src=x onerror="window.__xss=1">',
    '"><script>window.__xss=1</script>',
    '<svg onload=window.__xss=1>',
    "' onmouseover='window.__xss=1'"
  ];
  const payload = XSS[0];

  test('a hostile name, address and note are escaped wherever they are shown', async () => {
    const created = await call('POST', '/api/orders', {
      body: {
        items: [{ id: 'classic', qty: 1, note: payload }],
        customer: { ...customer(), name: XSS[1], street: XSS[2], landmark: payload, riderNote: XSS[3] }
      }
    });
    assert.equal(created.status, 200, created.text);
    const { id, trackingToken } = created.data.order;

    const { parseHTML } = await import('linkedom');
    const { window } = parseHTML('<html><body><div id="main"></div></body></html>');
    const saved = { document: globalThis.document, window: globalThis.window, location: globalThis.location };
    Object.assign(globalThis, { document: window.document, window, location: new URL(BASE + '/') });
    try {
      const { trackerView } = await import('../src/views/track.js');
      const stored = (await get(`/api/orders/${id}?t=${trackingToken}`)).data.order;
      const html = trackerView(stored, { justPlaced: true });
      const holder = window.document.getElementById('main');
      holder.innerHTML = html;
      assert.equal(holder.querySelector('script, [onerror], [onload]'), null, 'the tracker rendered live markup');
      assert.equal(holder.textContent.includes('window.__xss'), true, 'the payload should be visible as text, not executed');
    } finally {
      Object.assign(globalThis, saved);
    }

    const staff = await staffCookie();
    const owner = await ownerCookie();

    const detail = await get(`/api/admin/orders/${id}`, { headers: { cookie: owner } });
    assert.equal(detail.status, 200);
    assert.ok(detail.data.order.items[0].note.includes('<img src=x'), 'the note must be stored verbatim');
    assert.ok(detail.data.order.customer.name.includes('<script>'), 'the name must be stored verbatim');

    for (const [path, headers] of [
      ['/api/staff/board', { cookie: staff }],
      ['/api/admin/orders', { cookie: owner }],
      ['/api/admin/audit', { cookie: owner }]
    ]) {
      const res = await get(path, { headers });
      assert.equal(res.status, 200, `${path} must survive a hostile row`);
      assert.equal(res.text.includes('&amp;lt;'), false, `${path} double-encoded the stored value`);
      assert.equal(res.text.includes('&amp;#'), false, `${path} double-encoded the stored value`);
    }
  });

  test('the client never interpolates a raw value into an attribute', async () => {
    const { parseHTML } = await import('linkedom');
    const { window } = parseHTML('<html><body><div id="main"></div><div id="dialog"></div><div id="toast"></div></body></html>');
    const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
    const mem = new Map();
    Object.assign(globalThis, {
      document: window.document,
      window,
      location: new URL(BASE + '/'),
      localStorage: { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k), clear: () => mem.clear() },
      sessionStorage: null,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
    });
    globalThis.sessionStorage = globalThis.localStorage;

    try {
      const { state } = await import('../src/store.js');
      const hostile = {
        id: XSS[3], name: payload, short: XSS[2], img: XSS[1], price: 1100, available: true, stock: 1,
        meat: 'Pork', desc: payload, description: payload, role: XSS[2], username: XSS[2], phone: XSS[1],
        fee: 250, kind: 'rider', status: 2, statusLabel: XSS[2], statusHint: payload, total: 1350,
        qty: 1, note: XSS[3], label: XSS[2], key: XSS[3], value: payload, message: payload,
        area: payload, street: XSS[2], landmark: payload, createdAt: Date.now(), updatedAt: Date.now()
      };
      state.boot = {
        products: [hostile],
        areas: [hostile],
        paystackLive: false,
        settings: { whatsapp: '254700000000', phone: payload, deliveryNote: XSS[2] }
      };
      state.ready = true;
      Object.assign(state, {
        errors: {},
        owner: {
          signedIn: true,
          user: hostile,
          overview: { stats: { ordersToday: 1, revenueToday: 1000, overdueNow: 0 }, daily: [hostile] },
          products: [hostile],
          areas: [hostile],
          pricing: { products: [hostile], areas: [hostile], history: [hostile] },
          staff: [hostile],
          orders: [hostile],
          audit: [hostile],
          mpesa: { status: { state: 'not_configured', label: payload, detail: XSS[2] }, settings: hostile, logs: [hostile] },
          settings: { offline: false, deliveryNote: XSS[2], phone: payload, whatsapp: XSS[1], expectedMinutes: 45 }
        }
      });

      const order = {
        ...hostile,
        items: [hostile],
        customer: { name: payload, phone: XSS[2], area: XSS[1], street: payload, landmark: XSS[3] },
        rider: { name: payload, phone: XSS[2] },
        times: {},
        allowedNext: 3
      };
      const argsets = [undefined, '', 'x1', 'today', 'menu', 'pricing', 'team', 'mpesa', 'audit', 'settings', order, hostile, [hostile]];
      const modules = ['home', 'shop', 'marketing', 'track', 'admin', 'staff'];

      let checked = 0;
      const offenders = [];
      for (const name of modules) {
        let mod;
        try {
          mod = await import(`../src/views/${name}.js`);
        } catch (err) {
          offenders.push(`${name}: import failed — ${err.message}`);
          continue;
        }
        for (const fn of Object.keys(mod)) {
          if (typeof mod[fn] !== 'function') continue;
          for (const arg of argsets) {
            let html;
            try {
              html = mod[fn](arg, hostile);
            } catch {
              continue;
            }
            if (typeof html !== 'string') continue;
            checked++;
            const { document: probe } = parseHTML('<html><body><div id="m"></div></body></html>');
            probe.getElementById('m').innerHTML = html;
            const bad =
              probe.querySelector('img[onerror], svg[onload], script') ??
              [...probe.querySelectorAll('*')].find(el =>
                [...el.attributes].some(a => /^on(mouseover|error|load|click)$/i.test(a.name))
              );
            if (bad) offenders.push(`${name}.${fn} rendered live markup for ${JSON.stringify(arg).slice(0, 16)}`);
          }
        }
      }
      assert.ok(checked > 80, `expected a broad sweep, only checked ${checked} renders`);
      assert.deepEqual(offenders, [], 'a template interpolated hostile data without escaping');
    } finally {
      Object.assign(globalThis, saved);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Crawlers and crawler-facing files                                          */
/* -------------------------------------------------------------------------- */

describe('a search engine sees a shop, not a shell', () => {
  test('unknown and removed doorway paths are real 404s, not soft 200s', async () => {
    for (const path of [
      '/definitely-not-a-page',
      '/product/not-a-real-pack',
      '/about/nonsense',
      '/pork-sausages-nairobi',
      '/cheese-sausages-kenya',
      '/choma-packs-nairobi'
    ]) {
      const res = await fetch(BASE + path, { headers: { 'cf-connecting-ip': nextIp() }, redirect: 'manual' });
      const text = await res.text();
      assert.equal(res.status, 404, `${path} must 404, got ${res.status}`);
      assert.match(text, /noindex/i, `${path} should tell crawlers not to keep it`);
    }
    const feed = await fetch(BASE + '/merchant-feed.xml', { headers: { 'cf-connecting-ip': nextIp() }, redirect: 'manual' });
    assert.equal(feed.status, 404, '/merchant-feed.xml must 404');
  });

  test('every deep route still answers 200 on a refresh', async () => {
    for (const path of ['/order', '/shop', '/track/PB-1042', '/staff', '/admin', '/checkout', '/product/classic', '/about', '/faq', '/contact']) {
      const res = await fetch(BASE + path, { headers: { 'cf-connecting-ip': nextIp() }, redirect: 'manual' });
      assert.equal(res.status, 200, `${path} must survive a hard refresh`);
    }
  });

  test('canonical and og:image are absolute, never localhost', async () => {
    for (const path of ['/', '/order', '/about', '/faq', '/contact']) {
      const { text } = await get(path);
      const canonical = /<link rel="canonical" href="([^"]+)"/.exec(text)?.[1] ?? '';
      const og = /<meta property="og:image" content="([^"]+)"/.exec(text)?.[1] ?? '';
      assert.match(canonical, /^https?:\/\//, `${path} canonical must be absolute`);
      assert.match(og, /^https?:\/\//, `${path} og:image must be absolute`);
      assert.equal(/127\.0\.0\.1|localhost/.test(canonical + og), false, `${path} leaked a local hostname`);
    }
  });

  test('sitemap.xml and robots.txt never advertise an internal origin', async () => {
    for (const path of ['/sitemap.xml', '/robots.txt']) {
      const { status, text } = await get(path);
      assert.equal(status, 200);
      assert.equal(/127\.0\.0\.1|localhost/.test(text), false, `${path} contains an internal URL`);
    }
  });

  test('/order answers the questions buyers ask, and claims them in schema', async () => {
    const { text } = await get('/order');
    const blocks = [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => {
      try {
        return JSON.parse(m[1].replace(/\\u003c/g, '<'));
      } catch {
        return null;
      }
    });
    assert.equal(blocks.includes(null), false, 'every JSON-LD block must parse');
    const faq = blocks.flat().find(b => b?.['@type'] === 'FAQPage');
    assert.ok(faq, '/order needs FAQPage schema for the questions it prints');
    assert.ok(faq.mainEntity.length >= 4, 'the schema must cover the visible quick questions');
    for (const q of faq.mainEntity) {
      assert.ok(q.acceptedAnswer?.text, 'every question needs an answer in the schema');
      assert.ok(text.includes(q.name.split('?')[0].slice(0, 24)), `schema question "${q.name}" is not on the page`);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Client internals & dead-file removal                                       */
/* -------------------------------------------------------------------------- */

describe('the client does not accumulate work or ship dead files', () => {
  test('starting and stopping a poller leaves no handlers behind', async () => {
    class Target {
      constructor() {
        this.live = new Set();
      }
      addEventListener(type, fn) {
        this.live.add(`${type}|${fn}`);
      }
      removeEventListener(type, fn) {
        this.live.delete(`${type}|${fn}`);
      }
      get size() {
        return this.live.size;
      }
    }
    const doc = new Target();
    const win = new Target();
    doc.hidden = false;

    const saved = { document: globalThis.document, window: globalThis.window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    Object.assign(globalThis, { document: doc, window: win, setTimeout: () => 1, clearTimeout: () => {} });

    try {
      const track = await import('../src/views/track.js');
      const staff = await import('../src/views/staff.js');

      for (let i = 0; i < 5; i++) {
        track.startPolling('PB-1042', async () => ({ order: { status: 2 } }), () => {});
        track.stopPolling();
      }
      assert.equal(doc.size + win.size, 0, 'the tracker poller leaked a listener');

      for (let i = 0; i < 5; i++) {
        staff.startStaffPolling(async () => ({ serverTime: 1, orders: [] }), () => {});
        staff.stopStaffPolling();
      }
      assert.equal(doc.size + win.size, 0, 'the staff poller leaked a listener');
    } finally {
      Object.assign(globalThis, saved);
    }
  });

  test('a poller backs off while the network is down, and resets when it returns', async () => {
    const delays = [];
    const saved = { document: globalThis.document, window: globalThis.window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    let calls = 0;
    Object.assign(globalThis, {
      document: { hidden: false, addEventListener() {}, removeEventListener() {} },
      window: { addEventListener() {}, removeEventListener() {} },
      clearTimeout: () => {},
      setTimeout: (fn, ms) => {
        delays.push(ms);
        if (delays.length < 6) queueMicrotask(fn);
        return delays.length;
      }
    });
    try {
      const track = await import('../src/views/track.js');
      track.startPolling('PB-1', async () => {
        calls += 1;
        throw new Error('network down');
      }, () => {});
      await new Promise(r => setImmediate(r));
      await new Promise(r => setImmediate(r));

      const waits = delays.filter(ms => ms >= 200);
      assert.ok(waits.length >= 3, `expected several retries, got ${waits.join(',')}`);
      assert.ok(waits[1] > waits[0], `the retry interval must grow, got ${waits.join(',')}`);
      assert.ok(Math.max(...waits) >= 30000, `the interval must reach a slow ceiling, got ${waits.join(',')}`);
      assert.ok(Math.max(...waits) <= 60000, `the interval must stay bounded, got ${waits.join(',')}`);

      delays.length = 0;
      let healthy = 0;
      track.startPolling('PB-1', async () => {
        healthy += 1;
        return { order: { status: 2 } };
      }, () => {});
      await new Promise(r => setImmediate(r));
      assert.equal(delays.filter(ms => ms >= 200)[0], 4000, 'a success must restore the four-second cadence');
      assert.ok(healthy >= 1);
      track.stopPolling();
    } finally {
      Object.assign(globalThis, saved);
    }
  });

  test('dead files stay deleted and every import in the client bundle resolves', () => {
    for (const dead of [
      'src/styles.css',
      'src/geo.js',
      'src/track-analytics.js',
      'tools/extract-assets.mjs',
      'tools/pin-hash.mjs',
      'docs/reference/perfectbite-v2.html',
      'docs/reference/perfectbite-v2-source.zip'
    ]) {
      assert.equal(existsSync(join(root, dead)), false, `dead file must remain deleted: ${dead}`);
    }

    const files = [
      'src/main.js',
      'src/store.js',
      'src/ui.js',
      'src/api.js',
      'src/router.js',
      'src/pricing.js',
      'src/seo-copy.js',
      ...readdirSync(join(root, 'src/views')).map(f => 'src/views/' + f)
    ];
    const missing = [];
    for (const file of files) {
      const source = readFileSync(join(root, file), 'utf8');
      for (const m of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*'(\.[^']+)'/g)) {
        const target = new URL(m[2], `file://${join(root, file)}`).pathname;
        let body;
        try {
          body = readFileSync(target, 'utf8');
        } catch {
          missing.push(`${file} → ${m[2]} (no such file)`);
          continue;
        }
        const exported = new Set();
        for (const e of body.matchAll(/export\s+(?:const|let|var|function|async function|class)\s+([A-Za-z0-9_$]+)/g)) exported.add(e[1]);
        for (const e of body.matchAll(/export\s*\{([^}]+)\}/g)) {
          for (const part of e[1].split(',')) exported.add(part.trim().split(/\s+as\s+/).pop());
        }
        for (const name of m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean)) {
          if (!exported.has(name)) missing.push(`${file} imports { ${name} } from ${m[2]}, which does not export it`);
        }
      }
    }
    assert.deepEqual(missing, [], 'a dead import would break that view in a real browser');
  });

  test('the app shell stays inside its size budget', async () => {
    const { text } = await get('/checkout');
    assert.ok(Buffer.byteLength(text) < 25 * 1024, 'the shell must stay under 25 KB');
  });
});


/* -------------------------------------------------------------------------- */
/* Payment copy tells the truth about the configured rail                     */
/* -------------------------------------------------------------------------- */
describe('payment copy', () => {
  const tokensFor = (payment) =>
    pricingTokens([{ price: 1200 }], [{ fee: 200, kind: 'rider' }], payment);

  test('only a live Paystack setup promises an automatic M-Pesa prompt', () => {
    const live = tokensFor({ live: true });
    assert.match(live.paymentPromise, /send an M-Pesa prompt/i);

    for (const offline of [
      { manual: true, pochi: '0712345678' },
      { manual: true, till: '123456' },
      {},
    ]) {
      const t = tokensFor(offline);
      assert.doesNotMatch(t.paymentPromise, /prompt/i, JSON.stringify(offline));
      assert.doesNotMatch(t.paymentStep, /PIN|prompt/i, JSON.stringify(offline));
    }
  });

  test('the FAQ renders the real payment rail and leaves no token behind', () => {
    const faq = resolveFaq(DEFAULT_FAQ, tokensFor({ manual: true, pochi: '0712345678' }));
    const answer = faq.find(([q]) => /pay when ready/i.test(q))[1];
    assert.match(answer, /Lipa na M-Pesa/i);
    assert.doesNotMatch(answer, /\{\w+\}/, 'no unresolved {token} may reach the page');
  });
});
