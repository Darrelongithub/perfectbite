/**
 * Tracking, payment, review, and Paystack webhook endpoints.
 *
 * Access to an order's detail requires EITHER:
 *   • the tracking token issued at creation (?t=… or x-tracking-token), or
 *   • a matching { orderId, phone } pair, or
 *   • an active, unrevoked staff / owner session.
 */
import {
  ok,
  readJson,
  badRequest,
  forbidden,
  notFound,
  conflict,
  clientIp,
  assertSameOrigin,
  json,
} from '../http';
import { getSettings, normalizeOrderId, normalizePhone } from '../catalog';
import { group, type Handler, type Ctx } from '../route';
import {
  claimCustomerReceipt,
  loadOrder,
  markPaid,
  publicOrder,
  recordPrompt,
  audit,
  type Actor,
} from '../orders';
import { enforce, LIMITS } from '../ratelimit';
import { isDemo, randomToken, requireOwner, requireStaff, safeEqual } from '../crypto';
import {
  orderIdFromEvent,
  stkLive,
  submitChargeOtp,
  triggerCharge,
  verifyTransaction,
  verifyWebhookSignature,
  type PaystackEvent,
} from '../paystack';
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

  // 1. Tracking token (the buyer's own browser — check first so an owner testing
  //    their own order link in the same browser still gets customer capabilities).
  const token = url.searchParams.get('t') ?? request.headers.get('x-tracking-token') ?? '';
  if (token && order.tracking_token && safeEqual(token, order.tracking_token)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  // 2. Order id + phone pair.
  const phone = normalizePhone(url.searchParams.get('phone'));
  if (phone && safeEqual(phone, order.customer_phone)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  // 3. Active owner session (fingerprint-verified).
  try {
    const owner = await requireOwner(env, request);
    return { actor: { type: 'owner', name: owner.name }, canPay: false, privileged: true };
  } catch {
    /* not owner */
  }

  // 4. Active staff session (epoch-verified, read-only on tracker).
  try {
    const staff = await requireStaff(env, request);
    return { actor: { type: 'staff', name: staff.name }, canPay: false, privileged: true };
  } catch {
    /* not staff */
  }

  return null;
}

async function requireViewer(ctx: Ctx) {
  const id = normalizeOrderId(ctx.params.id ?? '');
  const found = await loadOrder(ctx.env, id);
  if (!found) throw notFound('We could not find that order.');
  const viewer = await resolveViewer(ctx, found.order);
  if (!viewer) {
    throw forbidden('Check the order number and phone number, or open the link we sent you.');
  }
  return { order: found.order, items: found.items, viewer };
}

/* -------------------------------------------------------------------------- */
/* GET /api/orders/:id?t=… | ?phone=…                                          */
/* -------------------------------------------------------------------------- */
const getOrder: Handler = async (ctx) => {
  const { order, items, viewer } = await requireViewer(ctx);
  const [reviewRow, settings] = await Promise.all([
    ctx.env.DB.prepare('SELECT id, rating, approved FROM reviews WHERE order_id = ?')
      .bind(order.id)
      .first<{ id: number; rating: number; approved: number }>(),
    getSettings(ctx.env),
  ]);
  const reviewed = Boolean(reviewRow);
  const offlinePayments = settings.offline === '1';

  const etag = `"${order.id}-${order.status}-${order.updated_at}-${reviewed ? 1 : 0}-${offlinePayments ? 1 : 0}"`;
  if (ctx.request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } });
  }
  const pub = publicOrder(order, items);
  return json(
    {
      ok: true,
      order: { ...pub, reviewed },
      reviewed,
      canPay: viewer.canPay,
      paystackLive: stkLive(ctx.env),
      offlinePayments,
      mpesa: {
        till: settings.mpesa_till ?? '',
        paybill: settings.mpesa_paybill ?? '',
        account: settings.mpesa_account ?? '',
      },
      privileged: viewer.privileged,
    },
    { cacheSeconds: 0, headers: { etag } },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/lookup   { orderId, phone }                               */
/* -------------------------------------------------------------------------- */
const lookup: Handler = async ({ request, env }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `lookup:${ip}`,
    LIMITS.lookup.limit,
    LIMITS.lookup.window,
    'Too many lookups. Wait a few minutes.',
  );

  const body = await readJson<{ orderId?: string; phone?: string }>(request);
  const id = normalizeOrderId(body.orderId);
  const phone = normalizePhone(body.phone);
  const fields: Record<string, string> = {};
  if (!id) fields['t-id'] = 'Enter your order number.';
  if (!phone) fields['t-phone'] = 'Enter the phone number you ordered with.';
  if (Object.keys(fields).length) throw badRequest('Check both fields.', fields);

  const found = await loadOrder(env, id);
  if (!found || !safeEqual(found.order.customer_phone, phone as string)) {
    throw notFound('No order matches that number and phone. Check both.');
  }
  const reviewRow = await env.DB.prepare('SELECT id FROM reviews WHERE order_id = ?')
    .bind(found.order.id)
    .first<{ id: number }>();
  return ok(
    {
      order: { ...publicOrder(found.order, found.items), reviewed: Boolean(reviewRow) },
      trackingToken: found.order.tracking_token,
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/prompt  — "Resend M-Pesa prompt"                      */
/* -------------------------------------------------------------------------- */
const prompt: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can request a prompt here.');
  const count = await recordPrompt(ctx.env, order.id, viewer.actor, clientIp(ctx.request));
  return ok({ promptsSent: count }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/pay  — trigger the Paystack M-Pesa STK push           */
/* -------------------------------------------------------------------------- */
const pay: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const ip = clientIp(ctx.request);
  await enforce(
    ctx.env,
    `pay:${ip}`,
    LIMITS.pay.limit,
    LIMITS.pay.window,
    'Too many payment attempts.',
  );

  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can pay for this order.');
  if (order.cancelled_at) throw conflict('This order was cancelled.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');

  if (!stkLive(ctx.env)) {
    if (isDemo(ctx.env)) {
      const sent = await recordPrompt(ctx.env, order.id, viewer.actor, ip);
      return ok(
        {
          simulated: true,
          promptsSent: sent,
          message: 'Demo M-Pesa prompt sent to your phone.',
        },
        { cacheSeconds: 0 },
      );
    }
    throw conflict(
      'Automated M-Pesa prompts are not switched on yet. Use manual M-Pesa instructions if shown, or message us on WhatsApp.',
    );
  }

  const charge = await triggerCharge(ctx.env, order);
  if (!charge.ok) throw conflict(charge.message);

  const now = Date.now();
  await ctx.env.DB.prepare(
    `UPDATE orders
        SET payment_ref = COALESCE(?, payment_ref),
            prompts_sent = prompts_sent + 1,
            updated_at = ?
      WHERE id = ? AND status = 2`,
  )
    .bind(charge.reference ?? null, now, order.id)
    .run();

  await audit(ctx.env, viewer.actor, 'order.pay.prompt', order.id, charge.state, ip);

  // If Paystack synchronously reported success, verify server-to-server immediately.
  if (charge.state === 'success' && charge.reference) {
    const verified = await verifyTransaction(ctx.env, charge.reference);
    if (
      verified.ok &&
      verified.status === 'success' &&
      verified.currency === 'KES' &&
      verified.amountMinor === order.total * 100 &&
      (!verified.orderId || verified.orderId === order.id)
    ) {
      const paid = await markPaid(ctx.env, order.id, {
        receipt: charge.reference.toUpperCase().slice(0, 40),
        source: 'paystack_verify',
        reference: charge.reference,
        actor: viewer.actor,
        ip,
        expectedTotal: order.total,
      });
      return ok(
        {
          reference: charge.reference,
          state: 'success',
          verified: true,
          status: paid.status,
          receipt: paid.receipt,
          message: 'Payment confirmed.',
        },
        { cacheSeconds: 0 },
      );
    }
  }

  return ok(
    {
      reference: charge.reference,
      state: charge.state,
      promptsSent: order.prompts_sent + 1,
      message: charge.message,
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/pay/otp  { otp, reference? }                          */
/* -------------------------------------------------------------------------- */
const payOtp: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const ip = clientIp(ctx.request);
  await enforce(
    ctx.env,
    `pay:${ip}`,
    LIMITS.pay.limit,
    LIMITS.pay.window,
    'Too many payment attempts.',
  );

  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can confirm this prompt.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');
  if (!stkLive(ctx.env)) throw conflict('Payments are not switched on.');

  const body = await readJson<{ otp?: string; reference?: string }>(ctx.request);
  const otp = String(body.otp ?? '').trim();
  const reference = String(body.reference ?? order.payment_ref ?? '').trim();
  if (!/^\d{4,8}$/.test(otp)) {
    throw badRequest('Enter the 4–8 digit OTP sent to your phone.', {
      'pay-otp': 'Enter a valid numeric OTP.',
    });
  }
  if (!reference) throw badRequest('Start a payment prompt first.');

  const res = await submitChargeOtp(ctx.env, reference, otp);
  if (!res.ok) throw conflict(res.message);

  if (res.state === 'success') {
    const verified = await verifyTransaction(ctx.env, reference);
    if (
      verified.ok &&
      verified.status === 'success' &&
      verified.currency === 'KES' &&
      verified.amountMinor === order.total * 100
    ) {
      const paid = await markPaid(ctx.env, order.id, {
        receipt: reference.toUpperCase().slice(0, 40),
        source: 'paystack_verify',
        reference,
        actor: viewer.actor,
        ip,
        expectedTotal: order.total,
      });
      return ok(
        { state: 'success', verified: true, status: paid.status, receipt: paid.receipt },
        { cacheSeconds: 0 },
      );
    }
  }
  return ok({ state: res.state, message: res.message }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/pay/verify  { reference }                             */
/* -------------------------------------------------------------------------- */
const payVerify: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay && !viewer.privileged) throw forbidden();
  if (order.status >= 3) {
    return ok({ status: order.status, alreadyPaid: true, receipt: order.receipt }, { cacheSeconds: 0 });
  }
  if (!stkLive(ctx.env)) throw conflict('Automated M-Pesa verification is not switched on.');

  const body = await readJson<{ reference?: string }>(ctx.request).catch(() => ({
    reference: undefined,
  }));
  const reference = String(body.reference ?? order.payment_ref ?? '').trim();
  if (!reference) throw badRequest('No payment reference to verify yet — send the prompt first.');

  const verified = await verifyTransaction(ctx.env, reference);
  if (!verified.ok || verified.status !== 'success') {
    return ok(
      {
        status: order.status,
        verified: false,
        message: 'M-Pesa has not confirmed this payment yet.',
      },
      { cacheSeconds: 0 },
    );
  }
  if (verified.currency !== 'KES') {
    throw conflict('The payment currency does not match this order.');
  }
  if (verified.orderId && verified.orderId !== order.id) {
    throw conflict('That payment belongs to another order.');
  }
  if (!Number.isSafeInteger(verified.amountMinor) || verified.amountMinor !== order.total * 100) {
    throw conflict('The amount paid does not match this order.');
  }

  const paid = await markPaid(ctx.env, order.id, {
    receipt: reference.toUpperCase().slice(0, 40),
    source: 'paystack_verify',
    reference,
    actor: viewer.actor,
    ip: clientIp(ctx.request),
    expectedTotal: order.total,
  });
  return ok({ status: paid.status, verified: true, receipt: paid.receipt }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/claim-receipt  { receipt }                            */
/* -------------------------------------------------------------------------- */
const claimReceipt: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const ip = clientIp(ctx.request);
  await enforce(
    ctx.env,
    `pay:${ip}`,
    LIMITS.pay.limit,
    LIMITS.pay.window,
    'Too many attempts. Wait a minute.',
  );

  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can submit an M-Pesa confirmation code.');
  const body = await readJson<{ receipt?: string }>(ctx.request);
  const updated = await claimCustomerReceipt(ctx.env, order.id, body.receipt, ip);
  return ok(
    {
      claimedReceipt: updated.claimed_receipt ?? null,
      status: updated.status,
      message:
        'Confirmation code sent to the kitchen. Your rider will be released once the shop verifies the M-Pesa SMS.',
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/webhooks/paystack                                                */
/* -------------------------------------------------------------------------- */
const webhook: Handler = async ({ request, env }) => {
  const raw = await request.text();
  const signature = request.headers.get('x-paystack-signature');
  const valid = await verifyWebhookSignature(env, raw, signature);
  if (!valid) {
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

  if (event.event !== 'charge.success') {
    return json({ ok: true, ignored: true, reason: 'not_a_charge' }, { cacheSeconds: 0 });
  }

  if (String(event.data?.currency ?? '').toUpperCase() !== 'KES') {
    console.error('paystack webhook for a non-KES currency', orderId, event.data?.currency);
    return json({ ok: false, error: 'Unsupported currency.' }, { status: 400, cacheSeconds: 0 });
  }

  if (status !== 'success' || !reference) {
    return json({ ok: true, ignored: true }, { cacheSeconds: 0 });
  }

  const targetId =
    orderId ??
    (
      await env.DB.prepare('SELECT id FROM orders WHERE payment_ref = ?')
        .bind(reference)
        .first<{ id: string }>()
    )?.id ??
    null;
  if (!targetId) {
    return json({ ok: true, ignored: true, reason: 'unknown_order' }, { cacheSeconds: 0 });
  }

  const order = await env.DB.prepare('SELECT total FROM orders WHERE id = ?')
    .bind(targetId)
    .first<{ total: number }>();
  if (!order) {
    return json({ ok: true, ignored: true, reason: 'unknown_order' }, { cacheSeconds: 0 });
  }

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
      expectedTotal: order.total,
    });
  } catch (e) {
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
const review: Handler = async (ctx) => {
  assertSameOrigin(ctx.request, ctx.env);
  const ip = clientIp(ctx.request);
  await enforce(
    ctx.env,
    `review:${ip}`,
    LIMITS.review.limit,
    LIMITS.review.window,
    'Too many review attempts.',
  );

  const { order, viewer } = await requireViewer(ctx);
  if (order.status !== 5) {
    throw conflict('You can review this once your pack has been delivered.');
  }
  if (!viewer.canPay) {
    throw forbidden('Only the customer who received this order can review it.');
  }

  const body = await readJson<{
    rating?: number;
    body?: string;
    name?: string;
    productId?: string;
  }>(ctx.request);
  const rating = Math.round(Number(body.rating));
  const text = String(body.body ?? '')
    .trim()
    .slice(0, 400);
  const name =
    String(body.name ?? '')
      .trim()
      .slice(0, 40) || firstName(order.customer_name);

  const fields: Record<string, string> = {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    fields['r-rating'] = 'Pick a rating from 1 to 5 stars.';
  }
  if (!text) fields['r-body'] = 'Add a line about your order.';
  if (Object.keys(fields).length) throw badRequest('Check the highlighted fields.', fields);

  const existing = await ctx.env.DB.prepare('SELECT id FROM reviews WHERE order_id = ?')
    .bind(order.id)
    .first<{ id: number }>();
  if (existing) throw conflict('You have already reviewed this order. Thank you.');

  // Validate productId if provided so reviews cannot reference nonexistent products
  let productId = String(body.productId ?? '')
    .trim()
    .slice(0, 40);
  if (productId) {
    const prod = await ctx.env.DB.prepare('SELECT id FROM products WHERE id = ?')
      .bind(productId)
      .first<{ id: string }>();
    if (!prod) productId = '';
  }

  try {
    await ctx.env.DB.prepare(
      `INSERT INTO reviews (order_id, product_id, name, rating, body, approved, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
      .bind(order.id, productId, name, rating, text, Date.now())
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) {
      throw conflict('You have already reviewed this order. Thank you.');
    }
    throw e;
  }

  await audit(ctx.env, viewer.actor, 'review.submitted', order.id, `${rating}/5`, ip);
  return ok({ submitted: true, pending: true }, { cacheSeconds: 0 });
};

const firstName = (full: string): string => {
  const first = String(full ?? '').trim().split(/\s+/)[0] ?? '';
  return first ? `${first.charAt(0).toUpperCase()}${first.slice(1)}` : 'A customer';
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/demo-approve — DEMO_MODE only, 404 in production      */
/* -------------------------------------------------------------------------- */
const demoApprove: Handler = async (ctx) => {
  if (!isDemo(ctx.env)) throw notFound();
  assertSameOrigin(ctx.request, ctx.env);
  const ip = clientIp(ctx.request);
  const { order, viewer } = await requireViewer(ctx);
  if (!viewer.canPay) throw forbidden('Only the customer can approve this prompt.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');
  const receipt = `SIM${randomToken(4).toUpperCase()}`;
  const paid = await markPaid(ctx.env, order.id, {
    receipt,
    source: 'demo',
    actor: viewer.actor,
    ip,
    expectedTotal: order.total,
  });
  return ok({ status: paid.status, receipt: paid.receipt, simulated: true }, { cacheSeconds: 0 });
};

group('/api', [
  ['GET', '/orders/:id', getOrder],
  ['POST', '/orders/lookup', lookup],
  ['POST', '/orders/:id/prompt', prompt],
  ['POST', '/orders/:id/pay', pay],
  ['POST', '/orders/:id/pay/otp', payOtp],
  ['POST', '/orders/:id/pay/verify', payVerify],
  ['POST', '/orders/:id/approve', demoApprove],
  ['POST', '/orders/:id/demo-approve', demoApprove],
  ['POST', '/orders/:id/claim-receipt', claimReceipt],
  ['POST', '/orders/:id/review', review],
  ['POST', '/webhooks/paystack', webhook],
]);
