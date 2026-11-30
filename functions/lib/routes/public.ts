/**
 * Public storefront endpoints. No session, no secrets, no cross-customer data.
 */
import { ok, readJson, badRequest, conflict, clientIp, assertSameOrigin } from '../http';
import { buildBootstrap } from '../bootstrap';
import { listAreas, listProducts, normalizePhone, priceCart, toPublicProduct } from '../catalog';
import { group, type Handler } from '../route';
import { createOrder } from '../orders';
import { enforce, LIMITS } from '../ratelimit';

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
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/* -------------------------------------------------------------------------- */
/* POST /api/orders  — server-side pricing + unguessable tracking token       */
/* -------------------------------------------------------------------------- */
const create: Handler = async ({ request, env }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `order:${ip}`,
    LIMITS.createOrder.limit,
    LIMITS.createOrder.window,
    'Too many orders from this connection.',
  );

  const body = await readJson<{
    items?: { id?: string; qty?: number; note?: string }[];
    customer?: Record<string, unknown>;
    requestId?: string;
  }>(request);

  if (!Array.isArray(body.items)) {
    throw badRequest('Send the bag as a list.', { bag: 'Your bag is empty.' });
  }
  const items = body.items.map((i) => {
    if (!i || typeof i !== 'object') {
      throw badRequest('Bag item missing.', { bag: 'Bag item missing.' });
    }
    return { id: String(i.id ?? ''), qty: i.qty as number, note: String(i.note ?? '') };
  });
  const cust =
    body.customer && typeof body.customer === 'object' && !Array.isArray(body.customer)
      ? body.customer
      : {};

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

  /*
   * Idempotency comes before pricing: if the network dropped after the order
   * was created, a retry must return that order even when a price changed or a
   * line sold out in the meantime.
   */
  const requestKey = body.requestId ? String(body.requestId).slice(0, 64) : null;
  if (requestKey) {
    const existing = await env.DB.prepare(
      'SELECT id, tracking_token, customer_phone, total, subtotal, discount, fee, status FROM orders WHERE request_key = ?',
    )
      .bind(requestKey)
      .first<{
        id: string;
        tracking_token: string;
        customer_phone: string;
        total: number;
        subtotal: number;
        discount: number;
        fee: number;
        status: number;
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
          },
        },
        { cacheSeconds: 0 },
      );
    }
  }

  const priced = await priceCart(env, items, area);
  if (!priced.area) {
    throw badRequest('That area changed. Choose again.', {
      'c-area': 'That area changed. Choose again.',
    });
  }

  const created = await createOrder(
    env,
    {
      items,
      customer: {
        name,
        phone: phone as string,
        county,
        area,
        street,
        landmark,
        riderNote: String(cust.riderNote ?? cust.rider ?? ''),
      },
    },
    priced,
    ip,
    requestKey,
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
      },
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/products  — public menu only                                      */
/* -------------------------------------------------------------------------- */
const products: Handler = async ({ env }) => {
  const list = await listProducts(env);
  return ok({ products: list.map((p) => toPublicProduct(p)) }, { cacheSeconds: 30 });
};

/* -------------------------------------------------------------------------- */
/* GET /api/areas  — public delivery zones (fees are public by design)        */
/* -------------------------------------------------------------------------- */
const areas: Handler = async ({ env }) => {
  const list = await listAreas(env);
  return ok(
    { areas: list.map((a) => ({ name: a.name, fee: a.fee, kind: a.kind })) },
    { cacheSeconds: 60 },
  );
};

group('/api', [
  ['GET', '/bootstrap', bootstrap],
  ['GET', '/products', products],
  ['GET', '/areas', areas],
  ['POST', '/orders', create],
]);
