/**
 * Public storefront endpoints. No session, no secrets, no cross-customer data.
 */
import { ok, readJson, badRequest, notFound, conflict, clientIp, assertSameOrigin } from '../http';
import { buildBootstrap } from '../bootstrap';
import {
  listAreas,
  listProducts,
  meatAvailability,
  normalizePhone,
  priceCart,
  resolveCoupon,
  toPublicProduct
} from '../catalog';
import { group, type Handler } from '../route';
import { createOrder, audit } from '../orders';
import { enforce, LIMITS } from '../ratelimit';
import { isDemo } from '../crypto';

/* -------------------------------------------------------------------------- */
/* GET /api/bootstrap                                                         */
/* -------------------------------------------------------------------------- */
const bootstrap: Handler = async ({ env }) => {
  const body = await buildBootstrap(env);
  const etag = `"${await shortHash(JSON.stringify(body))}"`;
  return ok(body, { cacheSeconds: 5, headers: { etag } });
};

async function shortHash(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)]
    .slice(0, 8)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/* -------------------------------------------------------------------------- */
/* POST /api/coupons/verify   — validates one code, never lists any           */
/* -------------------------------------------------------------------------- */
const verifyCoupon: Handler = async ({ request, env }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(env, `coupon:${ip}`, LIMITS.coupon.limit, LIMITS.coupon.window, 'Too many code attempts.');

  const body = await readJson<{ code?: string; subtotal?: number; items?: { id?: string; qty?: number }[] }>(request);

  // Prefer the real bag so the discount is computed against server prices.
  let subtotal = 0;
  if (Array.isArray(body.items) && body.items.length) {
    try {
      const priced = await priceCart(
        env,
        body.items.map(i => ({ id: String(i.id ?? ''), qty: Number(i.qty ?? 0) })),
        ''
      );
      subtotal = priced.subtotal;
    } catch {
      return ok({ valid: false, error: 'Something in your bag is sold out. Remove it and try again.' });
    }
  } else {
    subtotal = Number(body.subtotal);
    if (!Number.isFinite(subtotal) || subtotal < 0) throw badRequest('Send the bag subtotal.');
  }

  const { coupon, reason } = await resolveCoupon(env, body.code, subtotal);
  if (!coupon) return ok({ valid: false, error: reason ?? 'That code is not active.' });
  return ok({
    valid: true,
    code: coupon.code,
    kind: coupon.kind,
    pct: coupon.pct,
    amount: coupon.amount,
    minSpend: coupon.minSpend,
    expiresAt: coupon.expiresAt,
    discount: coupon.discount
  });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders  — server-side pricing + unguessable tracking token        */
/* -------------------------------------------------------------------------- */
const create: Handler = async ({ request, env }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `order:${ip}`,
    LIMITS.createOrder.limit,
    LIMITS.createOrder.window,
    'Too many orders from this connection.'
  );

  const body = await readJson<{
    items?: { id?: string; qty?: number; note?: string }[];
    customer?: Record<string, unknown>;
    coupon?: string;
    requestId?: string;
    /** { utmSource, utmMedium, utmCampaign, referrer } from the browser */
    source?: Record<string, unknown>;
  }>(request);

  /*
   * `items` and `customer` are the two fields the rest of this function maps
   * over, so their shape is checked before the map rather than after it. A bag
   * of `"classic"` or `{}` used to throw inside `.map` and come back as a 500.
   */
  if (!Array.isArray(body.items)) throw badRequest('Send the bag as a list.', { bag: 'Your bag is empty.' });
  const items = body.items.map(i => {
    if (!i || typeof i !== 'object') throw badRequest('Bag item missing.', { bag: 'Bag item missing.' });
    /*
     * Quantity is passed through as sent, never coerced: `Number("3")` would
     * turn a string into a valid 3 and let a type the client never meant to
     * send slip past the integer check downstream. The pricing layer rejects
     * anything that is not a whole number from 1 to 20.
     */
    return { id: String(i.id ?? ''), qty: i.qty as number, note: String(i.note ?? '') };
  });
  const cust = body.customer && typeof body.customer === 'object' && !Array.isArray(body.customer) ? body.customer : {};

  const name = String(cust.name ?? '').trim();
  const phone = normalizePhone(cust.phone);
  const area = String(cust.area ?? '').trim();
  const street = String(cust.street ?? '').trim();
  const landmark = String(cust.landmark ?? '').trim();
  const county = String(cust.county ?? 'Nairobi').trim() || 'Nairobi';

  const fields: Record<string, string> = {};
  if (!name) fields['c-name'] = 'Enter your name.';
  if (!phone) fields['c-phone'] = 'Enter a Kenyan number, like 07XX XXX XXX.';
  if (!area) fields['c-area'] = 'Choose your area to set the delivery fee.';
  if (!street) fields['c-street'] = 'Enter your street or building.';
  if (!landmark) fields['c-landmark'] = 'Add a landmark so the rider can find you.';
  if (county !== 'Nairobi') fields['c-county'] = 'We deliver across Nairobi only for now.';
  if (Object.keys(fields).length) throw badRequest('Check the highlighted fields.', fields);

  const priced = await priceCart(env, items, area);
  if (!priced.area) {
    throw badRequest('That area changed. Choose again.', { 'c-area': 'That area changed. Choose again.' });
  }

  const { coupon } = await resolveCoupon(env, body.coupon, priced.subtotal);
  /** The customer sent a code that is no longer valid at submit time. */
  const couponDropped = Boolean(body.coupon && !coupon);

  /**
   * Where the sale came from. Captured client-side on the first page view and
   * carried through checkout, then bounded here: it is user input, so it is
   * normalised rather than trusted (see normaliseUtm).
   */
  const source = {
    utmSource: body.source?.utmSource,
    utmMedium: body.source?.utmMedium,
    utmCampaign: body.source?.utmCampaign,
    referrer: body.source?.referrer
  };

  /* Idempotency: a repeated requestId returns the order already created. */
  const requestKey = body.requestId ? String(body.requestId).slice(0, 64) : null;
  if (requestKey) {
    const existing = await env.DB.prepare(
      'SELECT id, tracking_token, total, subtotal, discount, fee, status, customer_phone FROM orders WHERE request_key = ?'
    )
      .bind(requestKey)
      .first<{
        id: string;
        tracking_token: string;
        total: number;
        subtotal: number;
        discount: number;
        fee: number;
        status: number;
        customer_phone: string;
      }>();
    if (existing) {
      /*
       * A request id belongs to the customer who first used it. Returning the
       * order (and its tracking token) to a different phone would leak another
       * customer's order if a request id ever became known.
       */
      if (normalizePhone(existing.customer_phone) !== phone) {
        throw conflict('That request has already been used. Refresh and try again.');
      }
      return ok(
        {
          order: {
            id: existing.id,
            trackingToken: existing.tracking_token,
            subtotal: existing.subtotal,
            discount: existing.discount,
            fee: existing.fee,
            total: existing.total,
            status: existing.status,
            reused: true,
            couponDropped: false
          }
        },
        { cacheSeconds: 0 }
      );
    }
  }

  const created = await createOrder(
    env,
    {
      items,
      customer: {
        name,
        phone: phone as string,
        county,
        constituency: String(cust.constituency ?? ''),
        area,
        street,
        landmark,
        riderNote: String(cust.riderNote ?? cust.rider ?? '')
      },
      coupon: body.coupon,
      source
    },
    priced,
    coupon,
    ip,
    requestKey
  );

  return ok(
    {
      order: {
        id: created.id,
        trackingToken: created.trackingToken,
        subtotal: created.subtotal,
        discount: created.discount,
        fee: created.fee,
        total: created.total,
        status: created.status,
        couponDropped: created.couponDropped === true || couponDropped
      }
    },
    { cacheSeconds: 0 }
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/products  — public menu only                                      */
/* -------------------------------------------------------------------------- */
const products: Handler = async ({ env }) => {
  const [list, meats] = await Promise.all([listProducts(env), meatAvailability(env)]);
  return ok({ products: list.map(p => toPublicProduct(p, meats)), meats }, { cacheSeconds: 30 });
};

/* -------------------------------------------------------------------------- */
/* GET /api/areas  — public delivery zones (fees are public by design)        */
/* -------------------------------------------------------------------------- */
const areas: Handler = async ({ env }) => {
  const list = await listAreas(env);
  return ok({ areas: list.map(a => ({ name: a.name, fee: a.fee, kind: a.kind })) }, { cacheSeconds: 60 });
};

/* -------------------------------------------------------------------------- */
/* -------------------------------------------------------------------------- */
/* POST /api/leads  — "Notify me" phone capture                               */
/* -------------------------------------------------------------------------- */
const lead: Handler = async ({ request, env }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(env, `lead:${ip}`, 10, 3600, 'Too many sign-ups from this connection.');
  const body = await readLead(request);
  const phone = normalizePhone(body.phone);
  if (!phone) throw badRequest('Enter a Kenyan number, like 07XX XXX XXX.', { lead: 'Enter a Kenyan number.' });
  const meat = String(body.meat ?? '').slice(0, 20);
  const existing = await env.DB.prepare('SELECT 1 FROM leads WHERE phone = ?').bind(phone).first();
  await env.DB.prepare(
    `INSERT INTO leads (phone, meat, created_at, source) VALUES (?, ?, ?, 'storefront')
     ON CONFLICT(phone) DO UPDATE SET meat = excluded.meat`
  )
    .bind(phone, meat, Date.now())
    .run();
  const isNew = existing === null;
  await audit(env, { type: 'customer', name: 'Customer' }, 'lead.captured', phone.slice(-4), meat, ip);

  if (!wantsJson(request)) {
    const name = encodeURIComponent(String(body.meat ?? '').slice(0, 20));
    return new Response(null, {
      status: 303,
      headers: { location: `/?notified=1${name ? `&meat=${name}` : ''}#meats`, 'cache-control': 'no-store' }
    });
  }
  return ok({ message: 'You’re on the list. We’ll message you at launch.', isNew }, { cacheSeconds: 0 });
};

async function readLead(request: Request): Promise<{ phone?: string; meat?: string }> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return readJson<{ phone?: string; meat?: string }>(request);
  const form = await request.formData().catch(() => null);
  return { phone: String(form?.get('phone') ?? ''), meat: String(form?.get('meat') ?? '') };
}

function wantsJson(request: Request): boolean {
  if (/application\/json/i.test(request.headers.get('content-type') ?? '')) return true;
  return /application\/json/i.test(request.headers.get('accept') ?? '');
}

/* -------------------------------------------------------------------------- */
/* POST /api/demo/reset — DEMO_MODE only, 404 in production                   */
/* -------------------------------------------------------------------------- */
const demoReset: Handler = async ({ env, request }) => {
  if (!isDemo(env)) throw notFound();
  assertSameOrigin(request, env);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM reviews'),
    env.DB.prepare('DELETE FROM order_items'),
    env.DB.prepare('DELETE FROM orders'),
    env.DB.prepare('DELETE FROM leads'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DELETE FROM rate_limits'),
    env.DB.prepare("UPDATE counters SET value = 1043 WHERE name = 'order_seq'"),
    env.DB.prepare("UPDATE settings SET value = 'standard' WHERE key = 'campaign'"),
    env.DB.prepare("UPDATE settings SET value = '' WHERE key = 'campaign_headline'"),
    env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'offline'"),
    env.DB.prepare('UPDATE coupons SET uses = 0'),
    env.DB.prepare(
      `INSERT INTO orders
        (id, seq, status, customer_name, customer_phone, county, constituency, area, street, landmark, rider_note,
         subtotal, discount, fee, total, coupon_code, receipt, payment_method, paid_at, tracking_token, prompts_sent,
         rider_name, rider_phone, utm_source, created_at, updated_at, ready_at, dispatched_at, delivered_at)
       VALUES
        ('PB-1038', 1038, 5, 'Example Customer 38', '0700000038', 'Nairobi', '', 'Kilimani',
         'Example Gardens', 'Opposite the bakery', '', 1100, 0, 250, 1350, NULL,
         'DEMOSEED1038', 'demo', ?, 'demo-token-1038', 1, 'Example Rider', '0700000099', 'whatsapp_share',
         ?, ?, ?, ?, ?),
        ('PB-1039', 1039, 5, 'Example Customer 39', '0700000039', 'Nairobi', '', 'South B',
         'Example Apartments', 'Next to the shopping centre', '', 2400, 0, 200, 2600, NULL,
         'DEMOSEED1039', 'demo', ?, 'demo-token-1039', 1, 'Example Rider', '0700000099', 'whatsapp_share',
         ?, ?, ?, ?, ?),
        ('PB-1041', 1041, 1, 'Example Customer 41', '0700000041', 'Nairobi', '', 'Kilimani',
         'Example Apartments', 'Behind the pharmacy', '', 1100, 0, 250, 1350, NULL,
         NULL, NULL, NULL, 'demo-token-1041', 0, '', '', 'ig_bio',
         ?, ?, NULL, NULL, NULL),
        ('PB-1042', 1042, 2, 'Example Customer 42', '0700000042', 'Nairobi', '', 'Kilimani',
         'Example Apartments', 'Opposite the petrol station', '', 2300, 0, 250, 2550, NULL,
         NULL, NULL, NULL, 'demo-token-1042', 1, '', '', 'tiktok',
         ?, ?, ?, NULL, NULL)`,
    ).bind(
      now - 4 * 3600_000,
      now - 5 * 3600_000,
      now - 3 * 3600_000,
      now - 4 * 3600_000,
      now - 3 * 3600_000,
      now - 3 * 3600_000,
      now - 80 * 60_000,
      now - 96 * 60_000,
      now - 60 * 60_000,
      now - 85 * 60_000,
      now - 70 * 60_000,
      now - 60 * 60_000,
      now - 22 * 60_000,
      now - 8 * 60_000,
      now - 34 * 60_000,
      now - 6 * 60_000,
      now - 6 * 60_000,
    ),
    env.DB.prepare(
      `INSERT INTO order_items (order_id, product_id, name, price, qty, note) VALUES
        ('PB-1038', 'classic', 'Classic Pork Sausage', 1100, 1, ''),
        ('PB-1039', 'cheese', 'Cheese Pork Sausage', 1200, 2, ''),
        ('PB-1041', 'classic', 'Classic Pork Sausage', 1100, 1, ''),
        ('PB-1042', 'cheese', 'Cheese Pork Sausage', 1200, 1, 'Pack in two halves'),
        ('PB-1042', 'chilli', 'Chilli Honey Pork Sausage', 1100, 1, '')`,
    ),
    env.DB.prepare(
      `INSERT INTO reviews (order_id, product_id, name, rating, body, approved, created_at, approved_at)
       VALUES ('PB-1038', '', 'Kevin O.', 5,
         'Ordered at 11, delivered by 2. You can taste the meat, not breadcrumbs. Paying after it is packed is what made me try it.',
         1, ?, ?)`,
    ).bind(now - 55 * 60_000, now - 50 * 60_000),
  ]);
  return ok({ message: 'Demo data reset. Orders and settings are back to the starting examples.' });
};

group('/api', [
  ['GET', '/bootstrap', bootstrap],
  ['GET', '/products', products],
  ['GET', '/areas', areas],
  ['POST', '/coupons/verify', verifyCoupon],
  ['POST', '/orders', create],
  ['POST', '/leads', lead],
  ['POST', '/demo/reset', demoReset]
]);
