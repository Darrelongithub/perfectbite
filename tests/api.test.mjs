/**
 * Integration tests against the real Pages Functions + local D1.
 *
 * Covers non-negotiable business and security invariants:
 *   • prices and delivery fees are recomputed server-side
 *   • 2 → 4 dispatch is impossible without status 3 and a locked receipt
 *   • a receipt code can only ever pay for one order
 *   • staff and owner roles cannot reach each other's data
 *   • the public bootstrap exposes only clean storefront data
 *   • Paystack webhook signatures and exact KES amounts are verified
 *   • removed bloat and superseded auth endpoints return 404
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

function devVars() {
  try {
    const text = readFileSync(join(root, '..', '.dev.vars'), 'utf8');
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
const VARS = devVars();
const SECRET = process.env.PAYSTACK_SECRET_KEY_TEST ?? VARS.PAYSTACK_SECRET_KEY ?? 'sk_test_perfectbite_local_only';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */
function jar() {
  const store = new Map();
  return {
    get header() {
      return [...store.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    absorb(res) {
      const set = res.headers.getSetCookie?.() ?? [];
      for (const line of set) {
        const [pair, ...attrs] = line.split(';');
        if (!pair) continue;
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        const expired = !val || attrs.some(a => /max-age\s*=\s*0/i.test(a));
        if (expired) store.delete(name);
        else store.set(name, val);
      }
    }
  };
}

let ipCounter = 0;
const nextIp = () => `10.${Math.floor(ipCounter / 65000) % 250}.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

async function call(method, path, { body, cookies, headers = {}, ip } = {}) {
  const init = { method, headers: { 'cf-connecting-ip': ip ?? nextIp(), ...headers }, redirect: 'manual' };
  if (cookies) init.headers.cookie = typeof cookies === 'string' ? cookies : (cookies.header ?? '');
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, init);
  const type = res.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await res.json().catch(() => null) : await res.text();
  if (cookies) cookies.absorb?.(res);
  return { status: res.status, data, res };
}

const uniquePhone = () => '07' + String(Math.floor(10000000 + Math.random() * 89999999));

async function placeOrder(overrides = {}) {
  const payload = {
    items: [{ id: 'cheese', qty: 2 }],
    customer: {
      name: 'Test Buyer',
      phone: uniquePhone(),
      area: 'Kilimani',
      street: 'Test Towers',
      landmark: 'Blue gate'
    },
    ...overrides
  };
  const res = await call('POST', '/api/orders', { body: payload });
  assert.equal(res.status, 200, `order failed: ${JSON.stringify(res.data)}`);
  return { ...res.data.order, phone: payload.customer.phone };
}

async function loginStaff(password = '1111', username = 'cook') {
  const cookies = jar();
  const res = await call('POST', '/api/auth/login', { body: { username, password }, cookies });
  assert.equal(res.status, 200, `staff login failed: ${JSON.stringify(res.data)}`);
  cookies.absorb(res.res);
  return cookies;
}

async function loginOwner(password = '0000', username = 'admin') {
  const cookies = jar();
  const res = await call('POST', '/api/auth/login', { body: { username, password }, cookies });
  assert.equal(res.status, 200, `owner login failed: ${JSON.stringify(res.data)}`);
  cookies.absorb(res.res);
  return cookies;
}

/** Walk an order from 0 to 2 using staff actions. */
async function cookOrder(order, staffCookies) {
  for (const to of [1, 2]) {
    const res = await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to }, cookies: staffCookies });
    assert.equal(res.status, 200, `advance to ${to} failed: ${JSON.stringify(res.data)}`);
  }
}

/** Pay an order via signed Paystack webhook (real production payment path). */
async function payOrder(order) {
  const reference = 'PSK-' + order.id.replace('PB-', '') + '-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  const body = JSON.stringify({
    event: 'charge.success',
    data: {
      status: 'success',
      reference,
      amount: order.total * 100,
      currency: 'KES',
      metadata: { order_id: order.id }
    }
  });
  const signature = createHmac('sha512', SECRET).update(body).digest('hex');
  const res = await call('POST', '/api/webhooks/paystack', {
    body,
    headers: { 'content-type': 'application/json', 'x-paystack-signature': signature }
  });
  assert.equal(res.status, 200, `paystack webhook failed: ${JSON.stringify(res.data)}`);
  return reference;
}

async function setOffline(owner, value) {
  const res = await call('PUT', '/api/admin/settings', { body: { offline: value }, cookies: owner });
  assert.equal(res.status, 200, JSON.stringify(res.data));
}

const available = async () => {
  const res = await call('GET', '/api/health');
  return Boolean(res.data?.ok);
};

const up = await available();

/* -------------------------------------------------------------------------- */
describe('public storefront', { skip: up ? false : `no server on ${BASE}` }, () => {
  test('bootstrap returns only clean public storefront data', async () => {
    const { status, data } = await call('GET', '/api/bootstrap');
    assert.equal(status, 200);
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.products) && data.products.length >= 3);
    assert.ok(Array.isArray(data.areas) && data.areas.length >= 20, 'seeded Nairobi areas');
    assert.equal(typeof data.paystackLive, 'boolean');
    assert.deepEqual(
      Object.keys(data).sort(),
      ['areas', 'expectedMinutes', 'ok', 'paystackLive', 'pricing', 'products', 'serverTime', 'settings'].sort()
    );

    const raw = JSON.stringify(data);
    for (const forbidden of [
      'pin_hash',
      'pinHash',
      'SESSION_SECRET',
      'PAYSTACK_SECRET',
      'OFFLINE',
      'offline"',
      'tracking_token',
      'customer_phone',
      'revenue',
      'coupons',
      'WELCOME10',
      'staff',
      'demoMode',
      'campaign',
      'reviews',
      'marketing',
      'meatOrder'
    ]) {
      assert.ok(!raw.includes(forbidden), `bootstrap must not contain ${forbidden}`);
    }

    for (const p of data.products) {
      assert.deepEqual(
        Object.keys(p).sort(),
        ['available', 'description', 'id', 'img', 'meat', 'name', 'price', 'short', 'soldOut', 'tone'].sort()
      );
    }
  });

  test('areas endpoint publishes fees but nothing else', async () => {
    const { data } = await call('GET', '/api/areas');
    assert.ok(data.areas.length >= 24, `expected ~25 zones, got ${data.areas.length}`);
    for (const a of data.areas) assert.deepEqual(Object.keys(a).sort(), ['fee', 'kind', 'name']);
    const named = Object.fromEntries(data.areas.map(a => [a.name, a.fee]));
    assert.equal(named.Kilimani, 250);
    assert.equal(named.Karen, 400);
    assert.equal(named.Rongai, 450);
    assert.equal(named['Pickup Mtaani point'], 150);
  });
});

/* -------------------------------------------------------------------------- */
describe('removed bloat and superseded endpoints return 404', { skip: up ? false : 'no server' }, () => {
  test('demo, coupon, waitlist, review, pixel/traction and legacy PIN endpoints all 404', async () => {
    const owner = await loginOwner();
    const cases = [
      ['POST', '/api/demo/reset'],
      ['POST', '/api/orders/PB-1042/approve'],
      ['POST', '/api/coupons/verify'],
      ['POST', '/api/leads'],
      ['POST', '/api/orders/PB-1039/review'],
      ['GET', '/api/staff/roster'],
      ['POST', '/api/staff/login'],
      ['GET', '/api/staff/session'],
      ['POST', '/api/staff/logout'],
      ['GET', '/api/admin/setup'],
      ['POST', '/api/admin/login'],
      ['POST', '/api/admin/pin'],
      ['GET', '/api/admin/session'],
      ['POST', '/api/admin/logout'],
      ['GET', '/api/admin/coupons'],
      ['POST', '/api/admin/coupons'],
      ['GET', '/api/admin/leads'],
      ['GET', '/api/admin/leads.csv'],
      ['GET', '/api/admin/reviews'],
      ['GET', '/api/admin/traction'],
      ['POST', '/api/admin/meats']
    ];
    for (const [method, path] of cases) {
      const res = await call(method, path, {
        body: method === 'POST' ? {} : undefined,
        cookies: owner
      });
      assert.equal(res.status, 404, `${method} ${path} should return 404, got ${res.status}`);
    }
  });
});

/* -------------------------------------------------------------------------- */
describe('order creation and pricing', { skip: up ? false : 'no server' }, () => {
  test('prices come from the database, not the request', async () => {
    const order = await placeOrder({ coupon: 'WELCOME10', discount: 999, total: 1 });
    assert.equal(order.subtotal, 2400, '2 × cheese @ 1,200');
    assert.equal(order.discount, 0, 'coupons are removed and client discounts ignored');
    assert.equal(order.fee, 250, 'Kilimani fee');
    assert.equal(order.total, 2650);
    assert.equal(order.status, 0);
    assert.equal(order.trackingToken.length, 48, 'unguessable 24-byte token');
  });

  test('quantities are validated and cannot be smuggled', async () => {
    const res = await call('POST', '/api/orders', {
      body: { items: [{ id: 'cheese', qty: 999 }], customer: { name: 'X', phone: uniquePhone(), area: 'Kilimani', street: 'S', landmark: 'L' } }
    });
    assert.equal(res.status, 400);
    assert.ok(res.data.fields.bag);
  });

  test('an unknown product is rejected', async () => {
    const res = await call('POST', '/api/orders', {
      body: { items: [{ id: 'gold-leaf', qty: 1 }], customer: { name: 'X', phone: uniquePhone(), area: 'Kilimani', street: 'S', landmark: 'L' } }
    });
    assert.equal(res.status, 400);
  });

  test('a sold-out product cannot be ordered', async () => {
    const owner = await loginOwner();
    const products = await call('GET', '/api/admin/products', { cookies: owner });
    const cheese = products.data.products.find(p => p.id === 'cheese');
    await call('POST', '/api/admin/products/cheese/stock', { body: { stock: false }, cookies: owner });
    try {
      const res = await call('POST', '/api/orders', {
        body: { items: [{ id: 'cheese', qty: 1 }], customer: { name: 'X', phone: uniquePhone(), area: 'Kilimani', street: 'S', landmark: 'L' } }
      });
      assert.equal(res.status, 400);
      assert.match(res.data.error, /sold out/i);
    } finally {
      await call('POST', '/api/admin/products/cheese/stock', { body: { stock: cheese.stock === 1 }, cookies: owner });
    }
  });

  test('an unknown delivery area is refused with a field error', async () => {
    const res = await call('POST', '/api/orders', {
      body: {
        items: [{ id: 'cheese', qty: 1 }],
        customer: { name: 'X', phone: uniquePhone(), area: 'Mombasa CBD', street: 'S', landmark: 'L' }
      }
    });
    assert.equal(res.status, 400);
    assert.ok(res.data.fields['c-area']);
  });

  test('the same requestId does not create two orders', async () => {
    const requestId = 'test_' + Date.now();
    const payload = {
      items: [{ id: 'cheese', qty: 1 }],
      requestId,
      customer: { name: 'Double Tap', phone: uniquePhone(), area: 'Kilimani', street: 'S', landmark: 'L' }
    };
    const first = await call('POST', '/api/orders', { body: payload });
    const second = await call('POST', '/api/orders', { body: payload });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.data.order.id, first.data.order.id, 'idempotent');
    assert.equal(second.data.order.reused, true);
  });

  test('a request id cannot be replayed from a different phone', async () => {
    const requestId = 'test_replay_' + Date.now();
    const phone = uniquePhone();
    const payload = {
      items: [{ id: 'cheese', qty: 1 }],
      requestId,
      customer: { name: 'First', phone, area: 'Kilimani', street: 'S', landmark: 'L' }
    };
    const first = await call('POST', '/api/orders', { body: payload });
    assert.equal(first.status, 200);
    const second = await call('POST', '/api/orders', {
      body: {
        ...payload,
        customer: { ...payload.customer, name: 'Second', phone: uniquePhone() }
      }
    });
    assert.equal(second.status, 409, 'the second phone must not receive the first order');
    assert.ok(!JSON.stringify(second.data).includes(first.data.order.trackingToken));
  });
});

/* -------------------------------------------------------------------------- */
describe('tracking access control', { skip: up ? false : 'no server' }, () => {
  test('an order needs its token or its phone number', async () => {
    const order = await placeOrder();
    assert.equal((await call('GET', `/api/orders/${order.id}`)).status, 403);
    assert.equal((await call('GET', `/api/orders/${order.id}?t=wrong`)).status, 403);
    assert.equal((await call('GET', `/api/orders/${order.id}?phone=0711111111`)).status, 403);
    const ok = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.order.id, order.id);
    assert.equal(ok.data.order.customer.phone, order.phone);
  });

  test('no internal columns are exposed to the buyer', async () => {
    const order = await placeOrder();
    const res = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    const raw = JSON.stringify(res.data);
    for (const forbidden of ['tracking_token', 'trackingToken', 'seq', 'request_key', 'payment_ref', 'utm_source']) {
      assert.ok(!raw.includes(forbidden), `${forbidden} must not be in the customer payload`);
    }
  });

  test('lookup requires the matching phone', async () => {
    const order = await placeOrder();
    const wrong = await call('POST', '/api/orders/lookup', { body: { orderId: order.id, phone: '0711111111' } });
    assert.equal(wrong.status, 404);
    const right = await call('POST', '/api/orders/lookup', {
      body: { orderId: order.id.replace('PB-', ''), phone: order.phone }
    });
    assert.equal(right.status, 200);
    assert.equal(right.data.order.id, order.id);
    const plus = await call('POST', '/api/orders/lookup', {
      body: { orderId: order.id, phone: '+254' + order.phone.slice(1) }
    });
    assert.equal(plus.status, 200);
  });

  test('ETag revalidation returns 304 when nothing moved', async () => {
    const order = await placeOrder();
    const first = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    const etag = first.res.headers.get('etag');
    assert.ok(etag);
    const second = await fetch(`${BASE}/api/orders/${order.id}?t=${order.trackingToken}`, {
      headers: { 'if-none-match': etag }
    });
    assert.equal(second.status, 304);
  });
});

/* -------------------------------------------------------------------------- */
describe('the payment-locked dispatch guard', { skip: up ? false : 'no server' }, () => {
  test('staff can never move 2 → 3', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);
    const res = await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 3 }, cookies: staff });
    assert.equal(res.status, 403);
    assert.match(res.data.error, /M-Pesa|owner/i);
    const after = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    assert.equal(after.data.order.status, 2, 'status must be untouched');
  });

  test('staff can never move 2 → 4 (dispatch) while unpaid', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);
    const res = await call('POST', `/api/staff/orders/${order.id}/advance`, {
      body: { to: 4, riderName: 'Sneaky Rider', riderPhone: '0700111222' },
      cookies: staff
    });
    assert.equal(res.status, 409);
    assert.match(res.data.error, /not paid/i);
    const after = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    assert.equal(after.data.order.status, 2);
  });

  test('the owner cannot dispatch an unpaid pack either', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);
    const res = await call('POST', `/api/admin/orders/${order.id}/advance`, {
      body: { to: 4, riderName: 'Owner Rider', riderPhone: '0700111222' },
      cookies: owner
    });
    assert.equal(res.status, 409);
  });

  test('verified Paystack webhook payment unlocks dispatch and delivery', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);

    await payOrder(order);

    const dispatch = await call('POST', `/api/staff/orders/${order.id}/advance`, {
      body: { to: 4, riderName: 'Rider Mwangi', riderPhone: '0700111222' },
      cookies: staff
    });
    assert.equal(dispatch.status, 200, JSON.stringify(dispatch.data));
    assert.equal(dispatch.data.order.status, 4);

    const delivered = await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 5 }, cookies: staff });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.data.order.status, 5);
  });

  test('dispatch needs a valid rider phone', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);
    await payOrder(order);
    const bad = await call('POST', `/api/staff/orders/${order.id}/advance`, {
      body: { to: 4, riderName: 'Rider', riderPhone: '12' },
      cookies: staff
    });
    assert.equal(bad.status, 400);
  });

  test('steps cannot be skipped', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    const skip = await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 2 }, cookies: staff });
    assert.equal(skip.status, 409, '0 → 2 is not one step');
  });

  test('a delivered order is terminal', async () => {
    const staff = await loginStaff();
    const order = await placeOrder();
    await cookOrder(order, staff);
    await payOrder(order);
    await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 4, riderName: 'R', riderPhone: '0700111222' }, cookies: staff });
    await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 5 }, cookies: staff });
    const again = await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 5 }, cookies: staff });
    assert.ok(again.status === 409 || again.status === 400);
  });
});

/* -------------------------------------------------------------------------- */
describe('receipt uniqueness', { skip: up ? false : 'no server' }, () => {
  test('offline receipts are refused unless the owner turns them on', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    await setOffline(owner, false);

    const order = await placeOrder();
    await cookOrder(order, staff);
    const blocked = await call('POST', `/api/staff/orders/${order.id}/receipt`, {
      body: { receipt: 'OFFLINE' + Date.now() },
      cookies: staff
    });
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.error, /switched off/i);
  });

  test('one receipt can only ever pay for one order', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    await setOffline(owner, true);
    try {
      const first = await placeOrder();
      const second = await placeOrder();
      await cookOrder(first, staff);
      await cookOrder(second, staff);

      const receipt = 'QK' + String(Date.now()).slice(-8);
      const paid = await call('POST', `/api/staff/orders/${first.id}/receipt`, { body: { receipt }, cookies: staff });
      assert.equal(paid.status, 200, JSON.stringify(paid.data));
      assert.equal(paid.data.status, 3);

      const replay = await call('POST', `/api/staff/orders/${second.id}/receipt`, { body: { receipt }, cookies: staff });
      assert.equal(replay.status, 409);
      assert.match(replay.data.error, /already used/i);

      const view = await call('GET', `/api/orders/${second.id}?t=${second.trackingToken}`);
      assert.equal(view.data.order.status, 2);
    } finally {
      await setOffline(owner, false);
    }
  });

  test('receipts must look like receipts', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    await setOffline(owner, true);
    try {
      const order = await placeOrder();
      await cookOrder(order, staff);
      const short = await call('POST', `/api/staff/orders/${order.id}/receipt`, { body: { receipt: 'AB1' }, cookies: staff });
      assert.equal(short.status, 400);
    } finally {
      await setOffline(owner, false);
    }
  });
});

/* -------------------------------------------------------------------------- */
describe('Lipa na M-Pesa fallback (Pochi la Biashara / help line)', { skip: up ? false : 'no server' }, () => {
  test('owner sets Pochi la Biashara + help line; invalid numbers are refused', async () => {
    const owner = await loginOwner();
    const badPochi = await call('PUT', '/api/admin/settings', { body: { mpesaPochi: 'not-a-phone' }, cookies: owner });
    assert.equal(badPochi.status, 400);
    const badHelp = await call('PUT', '/api/admin/settings', { body: { helpPhone: '123' }, cookies: owner });
    assert.equal(badHelp.status, 400);

    const saved = await call('PUT', '/api/admin/settings', {
      body: { mpesaPochi: '0712 345 678', helpPhone: '0700 111 222' },
      cookies: owner
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));

    try {
      const mpesa = await call('GET', '/api/admin/mpesa', { cookies: owner });
      assert.equal(mpesa.status, 200);
      assert.equal(mpesa.data.pochi, '0712345678');
      assert.equal(mpesa.data.helpPhone, '0700111222');
      assert.equal(mpesa.data.paystack.pochiConfigured, true);

      const boot = await call('GET', '/api/bootstrap');
      assert.equal(boot.data.settings.mpesaPochi, '0712345678');
      assert.equal(boot.data.settings.helpPhone, '0700111222');
      assert.equal(boot.data.settings.manualPaymentEnabled, true);
      assert.ok(!JSON.stringify(boot.data).includes('SESSION_SECRET'));
    } finally {
      await call('PUT', '/api/admin/settings', { body: { mpesaPochi: '', helpPhone: '' }, cookies: owner });
    }
  });

  test('customer tracker payload carries the Lipa na M-Pesa options and help line', async () => {
    const owner = await loginOwner();
    const set = await call('PUT', '/api/admin/settings', {
      body: { mpesaPochi: '0712345678', helpPhone: '0700111222', mpesaPaybill: '247247', mpesaAccount: 'Perfect Bite' },
      cookies: owner
    });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    try {
      const staff = await loginStaff();
      const order = await placeOrder();
      await cookOrder(order, staff);
      const view = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
      assert.equal(view.status, 200);
      assert.equal(view.data.mpesa.pochi, '0712345678');
      assert.equal(view.data.mpesa.helpPhone, '0700111222');
      assert.equal(view.data.mpesa.paybill, '247247');
      assert.equal(view.data.mpesa.account, 'Perfect Bite');
    } finally {
      await call('PUT', '/api/admin/settings', {
        body: { mpesaPochi: '', helpPhone: '', mpesaPaybill: '', mpesaAccount: 'Perfect Bite' },
        cookies: owner
      });
    }
  });

  test('claiming a receipt works when only Pochi la Biashara is configured (STK still on)', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    await setOffline(owner, false);
    await call('PUT', '/api/admin/settings', { body: { mpesaTill: '', mpesaPaybill: '', mpesaPochi: '' }, cookies: owner });

    const order = await placeOrder();
    await cookOrder(order, staff);
    const refused = await call('POST', `/api/orders/${order.id}/claim-receipt?t=${order.trackingToken}`, {
      body: { receipt: 'QK' + String(Date.now()).slice(-8) }
    });
    assert.equal(refused.status, 403, 'claims must stay closed until a manual option is configured');

    await call('PUT', '/api/admin/settings', { body: { mpesaPochi: '0712345678' }, cookies: owner });
    try {
      const claimCode = 'QK' + String(Date.now()).slice(-8);
      const claimed = await call('POST', `/api/orders/${order.id}/claim-receipt?t=${order.trackingToken}`, {
        body: { receipt: claimCode }
      });
      assert.equal(claimed.status, 200, JSON.stringify(claimed.data));
      assert.equal(claimed.data.claimedReceipt, claimCode);

      const view = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
      assert.equal(view.data.order.claimedReceipt, claimCode);
      assert.equal(view.data.order.status, 2, 'a claim never unlocks dispatch by itself');

      const staffTicket = await call('GET', `/api/staff/orders/${order.id}`, { cookies: staff });
      assert.equal(staffTicket.data.order.claimedReceipt, claimCode, 'staff ticket surfaces the claim');
    } finally {
      await call('PUT', '/api/admin/settings', { body: { mpesaPochi: '' }, cookies: owner });
    }
  });

  test('help line falls back to the storefront phone when no help line is set', async () => {
    const owner = await loginOwner();
    await call('PUT', '/api/admin/settings', { body: { helpPhone: '', phone: '0711222333' }, cookies: owner });
    try {
      const boot = await call('GET', '/api/bootstrap');
      assert.equal(boot.data.settings.helpPhone, '0711222333');
    } finally {
      await call('PUT', '/api/admin/settings', { body: { phone: '' }, cookies: owner });
    }
  });
});

/* -------------------------------------------------------------------------- */
describe('role isolation', { skip: up ? false : 'no server' }, () => {
  test('staff cannot reach any owner endpoint', async () => {
    const staff = await loginStaff();
    const endpoints = [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/products'],
      ['GET', '/api/admin/pricing'],
      ['GET', '/api/admin/staff'],
      ['GET', '/api/admin/audit'],
      ['GET', '/api/admin/settings'],
      ['GET', '/api/admin/orders.csv'],
      ['GET', '/api/admin/backup'],
      ['PUT', '/api/admin/settings']
    ];
    for (const [method, path] of endpoints) {
      const res = await call(method, path, { body: method === 'PUT' ? { offline: true } : undefined, cookies: staff });
      assert.equal(res.status, 401, `${method} ${path} should be 401 for staff, got ${res.status}`);
    }
  });

  test('owner session cannot read the staff board', async () => {
    const owner = await loginOwner();
    const res = await call('GET', '/api/staff/board', { cookies: owner });
    assert.equal(res.status, 401);
  });

  test('no session at all is refused everywhere', async () => {
    for (const path of ['/api/admin/overview', '/api/staff/board', '/api/admin/products']) {
      const res = await call('GET', path);
      assert.equal(res.status, 401, path);
    }
  });

  test('the staff board carries tickets, never revenue or products', async () => {
    const staff = await loginStaff();
    const res = await call('GET', '/api/staff/board', { cookies: staff });
    assert.equal(res.status, 200);
    const raw = JSON.stringify(res.data);
    assert.ok(res.data.orders.length >= 1);
    for (const forbidden of ['revenue', 'pin_hash', 'coupon', 'WELCOME10', 'products', 'leads', 'customer_email']) {
      assert.ok(!raw.includes(forbidden), `staff board must not include ${forbidden}`);
    }
    const ticket = res.data.orders[0];
    assert.ok(ticket.customer.name && ticket.customer.phone && ticket.customer.area && ticket.customer.landmark);
    assert.ok(Array.isArray(ticket.items));
    assert.ok('allowedNext' in ticket);
  });

  test('a paused login stops working immediately', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff('2222', 'packer');
    assert.equal((await call('GET', '/api/staff/board', { cookies: staff })).status, 200);
    await call('PUT', '/api/admin/staff/s2', { body: { active: false }, cookies: owner });
    try {
      const after = await call('GET', '/api/staff/board', { cookies: staff });
      assert.equal(after.status, 401, 'paused staff must be signed out');
    } finally {
      await call('PUT', '/api/admin/staff/s2', { body: { active: true }, cookies: owner });
    }
  });

  test('a revoked login cannot sign back in', async () => {
    const owner = await loginOwner();
    await call('DELETE', '/api/admin/staff/s3', { cookies: owner });
    try {
      const res = await call('POST', '/api/auth/login', { body: { username: 'dispatch', password: '3333' } });
      assert.equal(res.status, 400);
    } finally {
      const created = await call('POST', '/api/admin/staff', {
        body: { name: 'Dispatch C', username: 'dispatch', role: 'Dispatch', password: '3333', accountRole: 'staff' },
        cookies: owner
      });
      assert.equal(created.status, 200);
    }
  });
});

/* -------------------------------------------------------------------------- */
describe('credential and session hardening', { skip: up ? false : 'no server' }, () => {
  test('a wrong password is refused with a generic message', async () => {
    const res = await call('POST', '/api/auth/login', { body: { username: 'cook', password: '0000' } });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /Invalid username or password/i);
  });

  test('password hashes never appear in a response', async () => {
    const owner = await loginOwner();
    const res = await call('GET', '/api/admin/staff', { cookies: owner });
    const raw = JSON.stringify(res.data);
    assert.ok(!raw.includes('pin_hash'));
    assert.ok(!raw.includes('pin_salt'));
    assert.ok(!raw.includes('380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d'));
  });

  test('session cookies are HttpOnly and SameSite=Strict', async () => {
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'cook', password: '1111' })
    });
    const cookie = (res.headers.getSetCookie?.() ?? []).join(';');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\//);
  });

  test('a tampered session cookie is rejected', async () => {
    const staff = await loginStaff();
    const forged = staff.header.replace(/pb_staff=([^.]*)\./, 'pb_staff=eyJrIjoib3duZXIifQ.');
    const res = await call('GET', '/api/admin/overview', { cookies: forged });
    assert.equal(res.status, 401);
  });
});

/* -------------------------------------------------------------------------- */
describe('Paystack webhook', { skip: up ? false : 'no server' }, () => {
  const signed = body => createHmac('sha512', SECRET).update(body).digest('hex');

  test('an unsigned or badly signed event is refused', async () => {
    const body = JSON.stringify({ event: 'charge.success', data: { status: 'success', reference: 'X1' } });
    const unsigned = await call('POST', '/api/webhooks/paystack', { body, headers: { 'content-type': 'application/json' } });
    assert.equal(unsigned.status, 401);
    const wrong = await call('POST', '/api/webhooks/paystack', {
      body,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': 'deadbeef' }
    });
    assert.equal(wrong.status, 401);
  });

  test('a validly signed success for a real order pays it exactly once', async () => {
    const staff = await loginStaff();
    const order = await placeOrder({ items: [{ id: 'classic', qty: 1 }] });
    await cookOrder(order, staff);

    const reference = 'PSK' + Date.now();
    const body = JSON.stringify({
      event: 'charge.success',
      data: {
        status: 'success',
        reference,
        amount: order.total * 100,
        currency: 'KES',
        metadata: { order_id: order.id }
      }
    });
    const signature = signed(body);

    const first = await call('POST', '/api/webhooks/paystack', {
      body,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': signature }
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));

    const view = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    assert.equal(view.data.order.status, 3);
    assert.equal(view.data.order.receipt, reference);

    const replay = await call('POST', '/api/webhooks/paystack', {
      body,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': signature }
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.ignored || replay.data.ok, true);
  });

  test('a signed event with the wrong amount is refused', async () => {
    const staff = await loginStaff();
    const order = await placeOrder({ items: [{ id: 'classic', qty: 1 }] });
    await cookOrder(order, staff);

    const variants = [
      { label: 'zero-ish', amount: 1 },
      { label: 'missing', amount: undefined },
      { label: 'short by 1 KSh', amount: (order.total - 1) * 100 },
      { label: 'short by 1 minor unit', amount: order.total * 100 - 1 },
      { label: 'overpaid by 1 KSh', amount: (order.total + 1) * 100 }
    ];

    for (const v of variants) {
      const data = { status: 'success', reference: `BAD${v.label.length}${Date.now()}`, metadata: { order_id: order.id } };
      if (v.amount !== undefined) data.amount = v.amount;
      const body = JSON.stringify({ event: 'charge.success', data });
      const res = await call('POST', '/api/webhooks/paystack', {
        body,
        headers: { 'content-type': 'application/json', 'x-paystack-signature': signed(body) }
      });
      assert.ok(res.status >= 400, `${v.label}: expected rejection, got ${res.status}`);
    }

    const view = await call('GET', `/api/orders/${order.id}?t=${order.trackingToken}`);
    assert.equal(view.data.order.status, 2, 'must stay unpaid');
    assert.equal(view.data.order.receipt, null, 'no receipt may be recorded');
  });

  test('a failed charge is acknowledged and changes nothing', async () => {
    const body = JSON.stringify({ event: 'charge.failed', data: { status: 'failed', reference: 'NOPE1' } });
    const res = await call('POST', '/api/webhooks/paystack', {
      body,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': signed(body) }
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ignored, true);
  });
});

/* -------------------------------------------------------------------------- */
describe('owner operations', { skip: up ? false : 'no server' }, () => {
  test('delivery fees can be edited and are honoured at checkout', async () => {
    const owner = await loginOwner();
    const areas = await call('GET', '/api/admin/areas', { cookies: owner });
    const karen = areas.data.areas.find(a => a.name === 'Karen');
    assert.ok(karen);
    const original = karen.fee;
    try {
      await call('PUT', `/api/admin/areas/${karen.id}`, { body: { fee: 999 }, cookies: owner });
      const order = await placeOrder({
        items: [{ id: 'classic', qty: 1 }],
        customer: { name: 'Karen Buyer', phone: uniquePhone(), area: 'Karen', street: 'S', landmark: 'L' }
      });
      assert.equal(order.fee, 999, 'server must use the edited fee');
    } finally {
      await call('PUT', `/api/admin/areas/${karen.id}`, { body: { fee: original }, cookies: owner });
    }
  });

  test('an area can be added and removed', async () => {
    const owner = await loginOwner();
    const name = 'Test Estate ' + Date.now();
    const created = await call('POST', '/api/admin/areas', { body: { name, fee: 275 }, cookies: owner });
    assert.equal(created.status, 200);
    const area = created.data.areas.find(a => a.name === name);
    assert.ok(area);
    const removed = await call('DELETE', `/api/admin/areas/${area.id}`, { cookies: owner });
    assert.equal(removed.status, 200);
    assert.ok(!removed.data.areas.some(a => a.name === name));
  });

  test('rotating a staff password works and invalidates the old password', async () => {
    const owner = await loginOwner();
    const username = 'tempcook' + Date.now().toString(36).slice(-4);
    const created = await call('POST', '/api/admin/staff', {
      body: { name: 'Temp Cook', username, role: 'Kitchen', password: '4444' },
      cookies: owner
    });
    assert.equal(created.status, 200);
    try {
      const good = await call('POST', '/api/auth/login', { body: { username, password: '4444' } });
      assert.equal(good.status, 200);
      await call('PUT', `/api/admin/staff/${created.data.id}`, { body: { password: '5555' }, cookies: owner });
      const old = await call('POST', '/api/auth/login', { body: { username, password: '4444' } });
      assert.equal(old.status, 400);
      const fresh = await call('POST', '/api/auth/login', { body: { username, password: '5555' } });
      assert.equal(fresh.status, 200);
    } finally {
      await call('DELETE', `/api/admin/staff/${created.data.id}`, { cookies: owner });
    }
  });

  test('photo upload lands in D1 and serves with immutable caching', async () => {
    const owner = await loginOwner();
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await call('POST', '/api/admin/media', { body: { dataUrl: png }, cookies: owner });
    assert.equal(up.status, 200, JSON.stringify(up.data));
    const img = await fetch(`${BASE}/api/media/${up.data.id}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.match(img.headers.get('cache-control') ?? '', /immutable/);
  });

  test('the audit log records what staff and owners did', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff();
    const order = await placeOrder();
    await call('POST', `/api/staff/orders/${order.id}/advance`, { body: { to: 1 }, cookies: staff });
    const res = await call('GET', '/api/admin/audit?limit=50', { cookies: owner });
    assert.equal(res.status, 200);
    const raw = JSON.stringify(res.data.log);
    assert.ok(raw.includes(order.id), 'order id should be audited');
    assert.ok(raw.includes('order.start'), 'staff action should be audited');
    assert.ok(/order\.placed|auth\.login/.test(raw));
  });
});

/* -------------------------------------------------------------------------- */
describe('hygiene', { skip: up ? false : 'no server' }, () => {
  test('unknown endpoints 404 without a stack trace', async () => {
    const res = await call('GET', '/api/nope');
    assert.equal(res.status, 404);
    assert.ok(!JSON.stringify(res.data).includes('at '));
  });

  test('security headers are present on API responses', async () => {
    const res = await fetch(`${BASE}/api/bootstrap`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  });

  test('writing without JSON is refused', async () => {
    const res = await fetch(`${BASE}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'items=1'
    });
    assert.equal(res.status, 400);
  });

  test('a cross-site origin is refused', async () => {
    const res = await call('POST', '/api/orders', {
      body: { items: [{ id: 'cheese', qty: 1 }] },
      headers: { origin: 'https://evil.example.com' }
    });
    assert.equal(res.status, 403);
  });

  test('the health probe reports the database state', async () => {
    const res = await call('GET', '/api/health');
    assert.equal(res.data.db, 'ok');
  });
});

after(() => {
  if (!up) console.log(`\nStart the server first:  npm run db:local && npm run dev\n(base ${BASE})\n`);
});

/* -------------------------------------------------------------------------- */
/* Owner / Staff accounts                                                     */
/* -------------------------------------------------------------------------- */
describe('owner & staff accounts', { skip: up ? false : 'no server' }, () => {
  test('the isolated demo administrator signs in with admin / 0000 when ENVIRONMENT=demo and DEMO_MODE=true', async () => {
    const jarA = jar();
    const res = await call('POST', '/api/auth/login', {
      body: { username: 'admin', password: '0000' },
      cookies: jarA
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.role, 'admin');
    assert.equal(res.data.user.username, 'admin');

    const session = await call('GET', '/api/auth/session', { cookies: jarA });
    assert.equal(session.data.signedIn, true);
    assert.equal(session.data.role, 'admin');

    const adminOnly = await call('GET', '/api/admin/mpesa', { cookies: jarA });
    assert.equal(adminOnly.status, 200);
    assert.ok(adminOnly.data.status.state);
    assert.ok(!JSON.stringify(adminOnly.data).includes('sk_'), 'secret keys never leave the server');
  });

  test('a wrong password gets a generic refusal', async () => {
    const res = await call('POST', '/api/auth/login', {
      body: { username: 'admin', password: '9999' }
    });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /Invalid username or password/i);
  });

  test('the owner creates a staff account that can sign in and only sees orders', async () => {
    const owner = await loginOwner();
    const suffix = Date.now().toString(36).slice(-5);
    const username = `jane${suffix}`;
    const created = await call('POST', '/api/admin/staff', {
      body: { name: 'Jane Mwangi', username, password: '4321', accountRole: 'staff' },
      cookies: owner
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));

    const dup = await call('POST', '/api/admin/staff', {
      body: { name: 'Jane Again', username: username.toUpperCase(), password: '4321' },
      cookies: owner
    });
    assert.equal(dup.status, 400, 'usernames are unique case-insensitively');

    const staff = jar();
    const login = await call('POST', '/api/auth/login', {
      body: { username, password: '4321' },
      cookies: staff
    });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    assert.equal(login.data.role, 'staff');

    for (const path of ['/api/admin/overview', '/api/admin/staff', '/api/admin/mpesa', '/api/admin/settings']) {
      const res = await call('GET', path, { cookies: staff });
      assert.equal(res.status, 401, `${path} must be owner-only`);
    }

    const board = await call('GET', '/api/staff/board', { cookies: staff });
    assert.equal(board.status, 200);
    assert.ok(Array.isArray(board.data.orders));
    assert.ok(board.data.staff.username === username);
    assert.ok(board.data.settings.expectedMinutes >= 15);

    await call('PUT', `/api/admin/staff/${created.data.id}`, { body: { active: false }, cookies: owner });
    const after = await call('GET', '/api/staff/board', { cookies: staff });
    assert.equal(after.status, 401);
    await call('PUT', `/api/admin/staff/${created.data.id}`, { body: { active: true }, cookies: owner });
    await call('DELETE', `/api/admin/staff/${created.data.id}`, { cookies: owner });
  });

  test('staff see full order details and can set any non-payment status', async () => {
    const staff = await loginStaff('1111', 'cook');
    const board = await call('GET', '/api/staff/board', { cookies: staff });
    assert.equal(board.status, 200);
    const order = board.data.orders.find(o => o.status === 1) ?? board.data.orders[0];
    assert.ok(order, 'fixture seed has open orders');

    const detail = await call('GET', `/api/staff/orders/${order.id}`, { cookies: staff });
    assert.equal(detail.status, 200);
    const ticket = detail.data.order;
    for (const key of ['customer', 'items', 'total', 'statusLabel', 'expectedAt']) {
      assert.ok(key in ticket, `ticket must expose ${key}`);
    }
    assert.ok(Array.isArray(ticket.items) && ticket.items[0].qty >= 1);

    const toReady = await call('POST', `/api/staff/orders/${order.id}/status`, {
      body: { status: 'ready' },
      cookies: staff
    });
    assert.equal(toReady.status, 200, JSON.stringify(toReady.data));
    const backToPreparing = await call('POST', `/api/staff/orders/${order.id}/status`, {
      body: { status: 'preparing' },
      cookies: staff
    });
    assert.equal(backToPreparing.status, 200);

    const pay = await call('POST', `/api/staff/orders/${order.id}/status`, {
      body: { status: 'paid' },
      cookies: staff
    });
    assert.equal(pay.status, 403);

    const dispatch = await call('POST', `/api/staff/orders/${order.id}/status`, {
      body: { status: 'out', riderName: 'Kim', riderPhone: '0712345678' },
      cookies: staff
    });
    assert.equal(dispatch.status, 409);
    const complete = await call('POST', `/api/staff/orders/${order.id}/status`, {
      body: { status: 'completed' },
      cookies: staff
    });
    assert.equal(complete.status, 409, 'an unpaid order cannot be completed');
  });

  test('overdue is derived from expectedMinutes', async () => {
    const owner = await loginOwner();
    const staff = await loginStaff('1111', 'cook');
    const created = await call('POST', '/api/orders', {
      body: {
        items: [{ id: 'cheese', qty: 1 }],
        customer: {
          name: 'Overdue Tester',
          phone: '0711222333',
          area: 'Kilimani',
          street: 'Test Street',
          landmark: 'Test landmark'
        }
      }
    });
    assert.equal(created.status, 200, JSON.stringify(created.data));
    const id = created.data.order.id;

    const board = await call('GET', '/api/staff/board', { cookies: staff });
    const fresh = [...board.data.orders, ...board.data.completed].find(o => o.id === id);
    assert.ok(fresh, 'the new order is on the staff board');
    assert.equal(fresh.overdue, false);
    assert.ok(fresh.expectedAt > Date.now(), 'expected time is in the future');

    const overdueNow = await call('GET', '/api/admin/orders?status=overdue', { cookies: owner });
    assert.equal(overdueNow.status, 200);
    assert.ok(Array.isArray(overdueNow.data.orders));

    const cancelled = await call('POST', '/api/staff/orders/' + id + '/status', {
      body: { status: 'cancelled', reason: 'test cleanup' },
      cookies: staff
    });
    assert.equal(cancelled.status, 200);
  });
});

/* -------------------------------------------------------------------------- */
/* Owner-editable pricing                                                     */
/* -------------------------------------------------------------------------- */
describe('owner-editable pricing', { skip: up ? false : 'no server' }, () => {
  test('one save updates the menu, delivery fee and new orders; old orders keep their snapshot', async () => {
    const owner = await loginOwner();
    const before = await call('GET', '/api/admin/pricing', { cookies: owner });
    assert.equal(before.status, 200, JSON.stringify(before.data));
    const classic = before.data.products.find(p => p.id === 'classic');
    const kilimani = before.data.areas.find(a => a.name === 'Kilimani');
    assert.ok(classic && kilimani, 'catalogue and Kilimani zone exist');

    const oldOrder = await call('GET', '/api/admin/orders/PB-1041', { cookies: owner });
    const oldItems = oldOrder.data.items.map(i => i.price * i.qty);
    const oldTotal = oldOrder.data.raw.total;
    const oldFee = oldOrder.data.raw.fee;

    const nextPrice = classic.price - 100;
    const nextFee = kilimani.fee + 50;

    try {
      const saved = await call('PUT', '/api/admin/pricing', {
        body: {
          prices: [{ id: 'classic', price: nextPrice }],
          fees: [{ id: kilimani.id, fee: nextFee }]
        },
        cookies: owner
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.ok(saved.data.changed.length >= 2);

      const boot = await call('GET', '/api/bootstrap');
      assert.equal(boot.data.products.find(p => p.id === 'classic').price, nextPrice);
      assert.equal(boot.data.areas.find(a => a.name === 'Kilimani').fee, nextFee);

      const faq = await fetch(`${BASE}/faq`).then(r => r.text());
      assert.ok(
        faq.includes(saved.data.tokens.deliveryFrom),
        'FAQ delivery copy follows the live cheapest fee'
      );

      const productPage = await fetch(`${BASE}/product/classic`).then(r => r.text());
      assert.ok(
        productPage.includes(String(nextPrice)) || productPage.includes(nextPrice.toLocaleString('en-KE')),
        'product SSR page reflects live updated price'
      );

      const placed = await call('POST', '/api/orders', {
        body: {
          items: [{ id: 'classic', qty: 1 }],
          customer: {
            name: 'Pricing Tester',
            phone: '0722334455',
            area: 'Kilimani',
            street: 'Price Street',
            landmark: 'Near the price board'
          }
        }
      });
      assert.equal(placed.status, 200, JSON.stringify(placed.data));
      const created = await call('GET', `/api/admin/orders/${placed.data.order.id}`, { cookies: owner });
      assert.equal(created.data.items[0].price, nextPrice, 'new order records the new price');
      assert.equal(created.data.raw.fee, nextFee, 'new order records the new fee');
      assert.equal(created.data.raw.total, nextPrice + nextFee);

      const after = await call('GET', '/api/admin/orders/PB-1041', { cookies: owner });
      assert.deepEqual(after.data.items.map(i => i.price * i.qty), oldItems);
      assert.equal(after.data.raw.total, oldTotal);
      assert.equal(after.data.raw.fee, oldFee);

      await call('POST', `/api/staff/orders/${placed.data.order.id}/status`, {
        body: { status: 'cancelled', reason: 'pricing test cleanup' },
        cookies: await loginStaff('1111', 'cook')
      });
    } finally {
      await call('PUT', '/api/admin/pricing', {
        body: {
          prices: [{ id: 'classic', price: classic.price }],
          fees: [{ id: kilimani.id, fee: kilimani.fee }]
        },
        cookies: owner
      });
    }
  });

  test('pricing rejects nonsense instead of writing it', async () => {
    const owner = await loginOwner();
    const bad = await call('PUT', '/api/admin/pricing', {
      body: { prices: [{ id: 'classic', price: 0 }] },
      cookies: owner
    });
    assert.equal(bad.status, 400);
    const missing = await call('PUT', '/api/admin/pricing', {
      body: { prices: [{ id: 'not-a-real-pack', price: 100 }] },
      cookies: owner
    });
    assert.equal(missing.status, 400);
    const fee = await call('PUT', '/api/admin/pricing', {
      body: { fees: [{ id: 999999, fee: 100 }] },
      cookies: owner
    });
    assert.equal(fee.status, 400);
  });

  test('staff cannot read or write pricing', async () => {
    const staff = await loginStaff('1111', 'cook');
    assert.equal((await call('GET', '/api/admin/pricing', { cookies: staff })).status, 401);
    assert.equal(
      (await call('PUT', '/api/admin/pricing', { body: { prices: [] }, cookies: staff })).status,
      401
    );
  });
});
