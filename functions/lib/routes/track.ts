/**
 * Live order tracking, M-Pesa payment, and Paystack webhook endpoints.
 *
 * Access to an order's detail requires EITHER:
 *   • the tracking token issued at creation (?t=… or x-tracking-token), or
 *   • a matching { orderId, phone } pair, or
 *   • an active, unrevoked staff / owner session.
 */
import {
  ApiError,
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
import { contactActions, paymentReadiness } from '../readiness';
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
import { requireOwner, requireStaff, safeEqual } from '../crypto';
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

interface Viewer {
  actor: Actor;
  canPay: boolean;
  privileged: boolean;
}

async function resolveViewer(ctx: Ctx, order: OrderRow): Promise<Viewer | null> {
  const { env, url, request } = ctx;

  const token = url.searchParams.get('t') ?? request.headers.get('x-tracking-token') ?? '';
  if (token && order.tracking_token && safeEqual(token, order.tracking_token)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  const phone = normalizePhone(url.searchParams.get('phone'));
  if (phone && safeEqual(phone, order.customer_phone)) {
    return { actor: { type: 'customer', name: 'Customer' }, canPay: true, privileged: false };
  }

  try {
    const owner = await requireOwner(env, request);
    return { actor: { type: 'owner', name: owner.name }, canPay: false, privileged: true };
  } catch {
    /* not owner */
  }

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
/* GET /api/orders/:id?t=… | ?phone=…                                         */
/* -------------------------------------------------------------------------- */
const getOrder: Handler = async (ctx) => {
  const { order, items, viewer } = await requireViewer(ctx);
  const settings = await getSettings(ctx.env);
  const offlinePayments = settings.offline === '1';
  const payments = paymentReadiness(ctx.env, settings);
  const contact = contactActions(settings);
  const mpesa = {
    till: payments.till,
    paybill: payments.paybill,
    account: settings.mpesa_account ?? '',
    instructions: settings.mpesa_instructions ?? '',
    pochi: payments.pochi,
    helpPhone: contact.helpPhone,
  };
  // Config values are normalised digits/phones (they are validated at write
  // time); encode them anyway so the ETag is always a safe quoted string.
  const cfgSig = encodeURIComponent(
    [mpesa.till, mpesa.paybill, mpesa.pochi, mpesa.helpPhone, offlinePayments ? 1 : 0].join('|'),
  );
  const etag = `"${order.id}-${order.status}-${order.updated_at}-${cfgSig}"`;
  if (ctx.request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } });
  }
  const pub = publicOrder(order, items);
  return json(
    {
      ok: true,
      order: pub,
      canPay: viewer.canPay,
      paystackLive: payments.stkLive,
      offlinePayments,
      mpesa,
      privileged: viewer.privileged,
      /**
       * What this deployment can actually do about payment, so the tracker
       * never promises an M-Pesa prompt that cannot be sent, and never hides
       * the only route a customer has to prove they paid.
       */
      payment: {
        state: payments.state,
        stkLive: payments.stkLive,
        manualDetailsConfigured: payments.manualDetailsConfigured,
        customerCanPay: payments.customerCanPay,
        customerCanClaim: payments.customerCanClaim,
        message: payments.customerMessage,
      },
      /** Contact actions that exist; empty strings mean "render nothing". */
      contact: {
        whatsapp: contact.whatsapp,
        phone: contact.phone,
        whatsappLink: contact.whatsappLink,
        phoneLink: contact.phoneLink,
        helpPhone: contact.helpPhone,
        helpLink: contact.helpLink,
        configured: contact.configured,
      },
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
  return ok(
    {
      order: publicOrder(found.order, found.items),
      trackingToken: found.order.tracking_token,
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/orders/:id/prompt  — "Resend M-Pesa prompt"                      */
/* -------------------------------------------------------------------------- */
/**
 * Really sends the STK prompt (and is rate limited exactly like `/pay`, so it
 * cannot be used to bypass that budget). With no Paystack secret on this
 * deployment it refuses instead of silently counting a prompt that was never
 * sent — a counter increment must never read as "check your phone".
 */
const prompt: Handler = async (ctx) => {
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
  if (!viewer.canPay) throw forbidden('Only the customer can request a prompt here.');
  if (order.cancelled_at) throw conflict('This order was cancelled.');
  if (order.status !== 2) throw conflict('This pack is not waiting for payment.');

  const settings = await getSettings(ctx.env);
  const payments = paymentReadiness(ctx.env, settings);
  if (!payments.stkLive) {
    const contact = contactActions(settings);
    throw new ApiError(
      409,
      payments.manualDetailsConfigured
        ? 'No prompt was sent: automated M-Pesa is not switched on. Use the Lipa na M-Pesa details on this page and paste your confirmation code.'
        : `No prompt was sent: automated M-Pesa is not switched on and no M-Pesa details are published. The kitchen will call you on ${order.customer_phone} to arrange payment.${
            contact.helpPhone ? ` Need it now? Call ${contact.helpPhone}.` : ''
          }`,
      'payments_not_configured',
    );
  }

  const charge = await triggerCharge(ctx.env, order);
  if (!charge.ok) throw conflict(charge.message);

  const count = await recordPrompt(ctx.env, order.id, viewer.actor, ip);
  await ctx.env.DB.prepare(
    `UPDATE orders
        SET payment_ref = COALESCE(?, payment_ref), updated_at = ?
      WHERE id = ? AND status = 2 AND cancelled_at IS NULL`,
  )
    .bind(charge.reference ?? null, Date.now(), order.id)
    .run();
  await audit(ctx.env, viewer.actor, 'order.pay.prompt', order.id, charge.state, ip);

  return ok(
    {
      promptsSent: count,
      reference: charge.reference ?? null,
      state: charge.state,
      message: charge.message,
    },
    { cacheSeconds: 0 },
  );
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

  const settings = await getSettings(ctx.env);
  const payments = paymentReadiness(ctx.env, settings);
  if (!payments.stkLive) {
    /*
     * No Paystack secret on this deployment: never pretend a prompt is on its
     * way. Point the customer at what *is* configured — published Lipa na
     * M-Pesa details, a help line, or (nothing configured) the kitchen calling
     * them — and flag the gap for the owner in /api/health + /admin.
     */
    const contact = contactActions(settings);
    const where = payments.manualDetailsConfigured
      ? 'Use the Lipa na M-Pesa details on this page, then paste your M-Pesa confirmation code so the kitchen can verify it.'
      : 'The shop has not published M-Pesa payment details yet, so the kitchen will call you on the number you ordered with to arrange payment.';
    const help = contact.helpPhone
      ? ` Need it now? Call ${contact.helpPhone}.`
      : ' You can also reach the shop from the contact options on this page.';
    throw new ApiError(409, `${where}${help}`, 'payments_not_configured');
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
  if (!stkLive(ctx.env)) {
    throw new ApiError(
      409,
      'Automated M-Pesa prompts are not switched on, so there is no prompt to confirm. Use the Lipa na M-Pesa details on this page, or contact the shop.',
      'payments_not_configured',
    );
  }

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
      verified.amountMinor === order.total * 100 &&
      /*
       * Bind the verified transaction to *this* order: a successful Paystack
       * reference belonging to a different order must never pay this one,
       * even when the amounts happen to match.
       */
      (!verified.orderId || verified.orderId === order.id)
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
    return ok(
      { status: order.status, alreadyPaid: true, receipt: order.receipt },
      { cacheSeconds: 0 },
    );
  }
  if (!stkLive(ctx.env)) {
    throw new ApiError(
      409,
      'Automated M-Pesa verification is not switched on. If you already paid, paste your M-Pesa confirmation code on this page for the kitchen to verify.',
      'payments_not_configured',
    );
  }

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

group('/api', [
  ['GET', '/orders/:id', getOrder],
  ['POST', '/orders/lookup', lookup],
  ['POST', '/orders/:id/prompt', prompt],
  ['POST', '/orders/:id/pay', pay],
  ['POST', '/orders/:id/pay/otp', payOtp],
  ['POST', '/orders/:id/pay/verify', payVerify],
  ['POST', '/orders/:id/claim-receipt', claimReceipt],
  ['POST', '/webhooks/paystack', webhook],
]);
