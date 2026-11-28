/**
 * Tracking, payment and webhook endpoints.
 *
 * Access to an order's detail requires EITHER
 *   • the tracking token issued at creation (?t=…), or
 *   • a matching { orderId, phone } pair.
 * Owner/staff sessions also pass. Nothing else does.
 */
import { ok, readJson, badRequest, forbidden, notFound, conflict, clientIp, assertSameOrigin, json } from '../http';
import { normalizeOrderId, normalizePhone } from '../catalog';
import { group, type Handler, type Ctx } from '../route';
import { loadOrder, markPaid, publicOrder, recordPrompt, audit, type Actor } from '../orders';
import { enforce, LIMITS } from '../ratelimit';
import { isDemo, readSession, COOKIE_OWNER, COOKIE_STAFF, safeEqual } from '../crypto';
import { orderIdFromEvent, stkLive, triggerCharge, verifyTransaction, verifyWebhookSignature, type PaystackEvent } from '../paystack';
import type { OrderRow } from '../types';

/* -------------------------------------------------------------------------- */
/* Access control                                                             */
/* -------------------------------------------------------------------------- */

interface Viewer {
  actor: Actor;
  canPay: boolean;
  privileged: boolean;
}

async function resolveViewer(ctx: Ctx, order: OrderRow): Promise<Viewer | null> {
  const { env, url, request } = ctx;

  // 1. Owner session: sees everything, may simulate payment in demo mode.
  const owner = await readSession(env, COOKIE_OWNER, request);
  if (owner && owner.k === 'owner') {
    return { actor: { type: 'owner', name: owner.name ?? 'Owner' }, canPay: isDemo(env), privileged: true };
  }

  // 2. Staff session: read-only on the tracker, never a payment button.
  const staff = await readSession(env, COOKIE_STAFF, request);
  if (staff && staff.k === 'staff') {
    return { actor: { type: 'staff', name: staff.name ?? 'Staff' }, canPay: false, privileged: true };
  }

  // 3. Tracking token (the buyer's own browser).
  const token = url.searchParams.get('t') ?? request.headers.get('x-tracking-token') ?? '';
  if (token && order.tracking_token && safeEqual(token, order.tracking_token)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  // 4. Order id + phone pair.
  const phone = normalizePhone(url.searchParams.get('phone'));
  if (phone && safeEqual(phone, order.customer_phone)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  return null;
}

async function requireViewer(ctx: Ctx) {
  const id = normalizeOrderId(ctx.params.id ?? '');
  const found = await loadOrder(ctx.env, id);
  if (!found) throw notFound('We could not find that order.');
  const viewer = await resolveViewer(ctx, found.order);
  if (!viewer) throw forbidden('Check the order number and phone number, or open the link we sent you.');
  return { order: found.order, items: found.items, viewer };
}
/* -------------------------------------------------------------------------- */
/* GET /api/orders/:id?t=… | ?phone=…                                          */
/* -------------------------------------------------------------------------- */
const getOrder: Handler = async ctx => {
  const { order, items, viewer } = await requireViewer(ctx);
  const etag = `"${order.id}-${order.status}-${order.updated_at}"`;
  if (ctx.request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } });
  }
  return json(
    {
      ok: true,
      order: publicOrder(order, items),
      canPay: viewer.canPay,
      paystackLive: stkLive(ctx.env),
      demoMode: isDemo(ctx.env),
      /* whether the staff manual-receipt form is open — public but harmless */
      offlinePayments: false,
      privileged: viewer.privileged
    },
    { cacheSeconds: 0, headers: { etag } }
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/lookup   { orderId, phone }                               */
/* -------------------------------------------------------------------------- */
const lookup: Handler = async ({ request, env }) => {
  assertSameOrigin(request);
  const ip = clientIp(request);
  await enforce(env, `lookup:${ip}`, LIMITS.lookup.limit, LIMITS.lookup.window, 'Too many lookups. Wait a few minutes.');

  const body = await readJson<{ orderId?: string; phone?: string }>(request);
  const id = normalizeOrderId(body.orderId);
  const phone = normalizePhone(body.phone);
  const fields: Record<string, string> = {};
  if (!id) fields['t-id'] = 'Enter your order number.';
  if (!phone) fields['t-phone'] = 'Enter the phone number you ordered with.';
  if (Object.keys(fields).length) throw badRequest('Check both fields.', fields);

  const found = await loadOrder(env, id);
  if (!found || !safeEqual(found.order.customer_phone, phone as string)) {
    // Deliberately identical message for "no order" and "wrong phone".
    throw notFound('No order matches that number and phone. Check both.');
  }
  return ok(
    {
      order: publicOrder(found.order, found.items),
      /** a fresh capability link for this browser */
      trackingToken: found.order.tracking_token
    },
    { cacheSeconds: 0 }
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/prompt  — "Resend M-Pesa prompt"                      */
/* -------------------------------------------------------------------------- */
const prompt: Handler = async ctx => {
  assertSameOrigin(ctx.request);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can request a prompt here.');
  const count = await recordPrompt(ctx.env, order.id, viewer.actor, clientIp(ctx.request));
  return ok({ promptsSent: count }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/pay  — trigger the Paystack M-Pesa STK push           */
/* -------------------------------------------------------------------------- */
const pay: Handler = async ctx => {
  assertSameOrigin(ctx.request);
  const ip = clientIp(ctx.request);
  await enforce(ctx.env, `pay:${ip}`, LIMITS.pay.limit, LIMITS.pay.window, 'Too many payment attempts.');

  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can pay for this order.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');

  if (!stkLive(ctx.env)) {
    // Not configured. In demo mode the browser plays M-Pesa's part instead.
    if (isDemo(ctx.env)) {
      return ok(
        {
          simulated: true,
          reference: `DEMO-${Date.now().toString(36).toUpperCase()}`,
          message: 'Paystack keys are not set, so this prompt is simulated. Use “Approve M-Pesa (Demo)”.'
        },
        { cacheSeconds: 0 }
      );
    }
    throw conflict('Card and M-Pesa payments are not switched on yet. Please contact us on WhatsApp.');
  }

  const charge = await triggerCharge(ctx.env, order);
  if (!charge.ok) throw conflict(charge.message);
  if (charge.reference) {
    await ctx.env.DB.prepare('UPDATE orders SET payment_ref = ? WHERE id = ? AND payment_ref IS NULL')
      .bind(charge.reference, order.id)
      .run();
  }
  await audit(ctx.env, viewer.actor, 'order.pay.prompt', order.id, charge.state, ip);
  return ok({ simulated: false, reference: charge.reference, state: charge.state, message: charge.message }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/pay/verify  { reference }                             */
/* -------------------------------------------------------------------------- */
const payVerify: Handler = async ctx => {
  assertSameOrigin(ctx.request);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay && !viewer.privileged) throw forbidden();
  if (order.status >= 3) {
    return ok({ status: order.status, alreadyPaid: true, receipt: order.receipt }, { cacheSeconds: 0 });
  }
  if (!stkLive(ctx.env)) throw conflict('Payments are not switched on.');

  const body = await readJson<{ reference?: string }>(ctx.request).catch(() => ({ reference: undefined }));
  const reference = String(body.reference ?? order.payment_ref ?? '').trim();
  if (!reference) throw badRequest('No payment reference to verify.');

  const verified = await verifyTransaction(ctx.env, reference);
  if (!verified.ok || verified.status !== 'success') {
    return ok({ status: order.status, verified: false, message: 'M-Pesa has not confirmed this payment yet.' }, { cacheSeconds: 0 });
  }
  if (verified.currency !== 'KES') throw conflict('The payment currency does not match this order.');
  if (verified.orderId && verified.orderId !== order.id) throw conflict('That payment belongs to another order.');
  if (!Number.isSafeInteger(verified.amountMinor) || verified.amountMinor !== order.total * 100) {
    throw conflict('The amount paid does not match this order.');
  }

  const paid = await markPaid(ctx.env, order.id, {
    receipt: reference.toUpperCase().slice(0, 40),
    source: 'paystack_verify',
    reference,
    actor: viewer.actor,
    ip: clientIp(ctx.request),
    expectedTotal: order.total
  });
  return ok({ status: paid.status, verified: true, receipt: paid.receipt }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/approve  — DEMO_MODE only                             */
/* -------------------------------------------------------------------------- */
const approve: Handler = async ctx => {
  if (!isDemo(ctx.env)) throw notFound();
  assertSameOrigin(ctx.request);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can approve this prompt.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');

  const receipt = 'DEMO' + Date.now().toString(36).toUpperCase().padEnd(6, '0').slice(0, 10);
  const paid = await markPaid(ctx.env, order.id, {
    receipt,
    source: 'demo',
    actor: { type: 'system', name: 'M-Pesa (demo)' },
    ip: clientIp(ctx.request)
  });
  return ok({ status: paid.status, receipt: paid.receipt, simulated: true }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/webhooks/paystack                                                */
/* -------------------------------------------------------------------------- */
const webhook: Handler = async ({ request, env }) => {
  const raw = await request.text();
  const signature = request.headers.get('x-paystack-signature');
  const valid = await verifyWebhookSignature(env, raw, signature);
  if (!valid) {
    // Always 401 without leaking why: signature mismatch or unset secret.
    return json({ ok: false, error: 'Invalid signature.' }, { status: 401, cacheSeconds: 0 });
  }

  let event: PaystackEvent;
  try {
    event = JSON.parse(raw) as PaystackEvent;
  } catch {
    return json({ ok: false, error: 'Invalid payload.' }, { status: 400, cacheSeconds: 0 });
  }

  const reference = String(event.data?.reference ?? '').trim();
  const orderId = orderIdFromEvent(event);
  const status = String(event.data?.status ?? '').toLowerCase();

  /**
   * The event *name* is part of the contract, not decoration. `data.status`
   * alone was accepted, so a signed `charge.failed` (or any other event whose
   * data happened to carry status:"success") released a pack. Paystack always
   * sends `event`, so requiring it costs nothing and closes the door.
   */
  if (event.event !== 'charge.success') {
    return json({ ok: true, ignored: true, reason: 'not_a_charge' }, { cacheSeconds: 0 });
  }

  /**
   * We price in KES and charge in KES. A signed event for another currency is
   * not a payment for this order: ₹1,350 and KSh 1,350 are not the same money.
   */
  if (String(event.data?.currency ?? '').toUpperCase() !== 'KES') {
    console.error('paystack webhook for a non-KES currency', orderId, event.data?.currency);
    return json({ ok: false, error: 'Unsupported currency.' }, { status: 400, cacheSeconds: 0 });
  }

  if (status !== 'success' || !reference) {
    // A failed or pending charge is acknowledged, not retried forever.
    return json({ ok: true, ignored: true }, { cacheSeconds: 0 });
  }

  const targetId =
    orderId ??
    (
      await env.DB.prepare('SELECT id FROM orders WHERE payment_ref = ?').bind(reference).first<{ id: string }>()
    )?.id ??
    null;
  if (!targetId) return json({ ok: true, ignored: true, reason: 'unknown_order' }, { cacheSeconds: 0 });

  const order = await env.DB.prepare('SELECT total FROM orders WHERE id = ?').bind(targetId).first<{ total: number }>();
  if (!order) return json({ ok: true, ignored: true, reason: 'unknown_order' }, { cacheSeconds: 0 });

  /**
   * Paystack always reports `amount` in the smallest unit (kobo/cents), so a
   * real M-Pesa payment can never be 0. Never let a missing or zero amount act
   * as "skip the check": that would let a signed event for KSh 1 pay a KSh 2,550
   * order. Anything we cannot verify is refused and left for Paystack to retry.
   */
  const amountMinor = Number(event.data?.amount ?? 0);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    console.error('paystack webhook without a usable amount', targetId, event.data?.amount);
    return json({ ok: false, error: 'Missing amount.' }, { status: 400, cacheSeconds: 0 });
  }
  if (amountMinor !== order.total * 100) {
    console.error('paystack webhook amount mismatch', targetId, amountMinor, order.total * 100);
    return json({ ok: false, error: 'Amount mismatch.' }, { status: 409, cacheSeconds: 0 });
  }

  try {
    await markPaid(env, targetId, {
      receipt: reference.toUpperCase().slice(0, 40),
      source: 'paystack_webhook',
      reference,
      actor: { type: 'system', name: 'Paystack' },
      expectedTotal: order.total
    });
  } catch (e) {
    // Duplicate delivery is idempotent and fine. An amount mismatch must NOT be
    // swallowed (the order stays unpaid and Paystack's dashboard shows it), and
    // anything unexpected is a 500 so Paystack retries.
    const msg = e instanceof Error ? e.message : String(e);
    if (/already paid/i.test(msg) || /already used/i.test(msg)) {
      return json({ ok: true, ignored: true, reason: 'duplicate' }, { cacheSeconds: 0 });
    }
    if (/amount paid does not match/i.test(msg)) {
      console.error('paystack webhook amount mismatch after precheck', targetId, order.total);
      return json({ ok: false, error: 'Amount mismatch.' }, { status: 409, cacheSeconds: 0 });
    }
    console.error('paystack webhook failed', targetId, msg);
    return json({ ok: false, error: 'Payment rejected.' }, { status: 500, cacheSeconds: 0 });
  }
  return json({ ok: true }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/review  — verified-purchase review                     */
/* -------------------------------------------------------------------------- */
/**
 * A review can only be written by someone who can already prove they own the
 * order (tracking token, or order id + phone), and only once the order has
 * actually been delivered (status 5).
 *
 * Two independent guarantees, because one is not enough:
 *   • the status check here stops a review before the pack arrives;
 *   • the UNIQUE index on reviews.order_id stops a replayed request, a
 *     double-tap, or two browser tabs producing two reviews.
 *
 * The row lands with approved = 0. Nothing reaches the storefront, the landing
 * pages or the AggregateRating until the owner approves it in /admin, so an
 * unmoderated or hostile review can never be published.
 */
const review: Handler = async ctx => {
  assertSameOrigin(ctx.request);
  const ip = clientIp(ctx.request);
  await enforce(ctx.env, `review:${ip}`, LIMITS.review.limit, LIMITS.review.window, 'Too many review attempts.');

  const { order, viewer } = await requireViewer(ctx);
  if (order.status !== 5) throw conflict('You can review this once your pack has been delivered.');
  if (!viewer.canPay) throw forbidden('Only the customer who received this order can review it.');

  const body = await readJson<{ rating?: number; body?: string; name?: string; productId?: string }>(ctx.request);
  const rating = Math.round(Number(body.rating));
  const text = String(body.body ?? '').trim().slice(0, 400);
  const name = String(body.name ?? '').trim().slice(0, 40) || firstName(order.customer_name);

  const fields: Record<string, string> = {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fields['r-rating'] = 'Pick a rating from 1 to 5 stars.';
  if (!text) fields['r-body'] = 'Add a line about your order.';
  if (Object.keys(fields).length) throw badRequest('Check the highlighted fields.', fields);

  const existing = await ctx.env.DB.prepare('SELECT id FROM reviews WHERE order_id = ?').bind(order.id).first<{ id: number }>();
  if (existing) throw conflict('You have already reviewed this order. Thank you.');

  try {
    await ctx.env.DB.prepare(
      `INSERT INTO reviews (order_id, product_id, name, rating, body, approved, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    )
      .bind(order.id, String(body.productId ?? '').slice(0, 40), name, rating, text, Date.now())
      .run();
  } catch (e) {
    // The UNIQUE index is the real guard; a race loses here rather than winning.
    if (String(e).includes('UNIQUE')) throw conflict('You have already reviewed this order. Thank you.');
    throw e;
  }

  await audit(ctx.env, viewer.actor, 'review.submitted', order.id, `${rating}/5`, ip);
  return ok({ submitted: true, pending: true }, { cacheSeconds: 0 });
};

const firstName = (full: string): string => {
  const first = String(full ?? '').trim().split(/\s+/)[0] ?? '';
  return first ? `${first.charAt(0).toUpperCase()}${first.slice(1)}` : 'A customer';
};

group('/api', [
  ['GET', '/orders/:id', getOrder],
  ['POST', '/orders/lookup', lookup],
  ['POST', '/orders/:id/prompt', prompt],
  ['POST', '/orders/:id/pay', pay],
  ['POST', '/orders/:id/pay/verify', payVerify],
  ['POST', '/orders/:id/approve', approve],
  ['POST', '/orders/:id/review', review],
  ['POST', '/webhooks/paystack', webhook]
]);
