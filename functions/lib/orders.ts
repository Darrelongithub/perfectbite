/**
 * The order state machine. Every mutation of `orders` goes through this file so
 * the payment-locked dispatch guard cannot be bypassed by any screen or route.
 *
 *   0 Received → 1 Cooking & packing → 2 Pack ready, pay now
 *   → 3 Payment confirmed → 4 Out for delivery → 5 Delivered
 *
 * Rules enforced here (and mirrored by CHECK constraints in 0001_init.sql):
 *   • one step at a time, never backwards
 *   • 2 → 3 ONLY through markPaid() (Paystack webhook/verify, owner-enabled
 *     offline receipt, or the demo approve endpoint)
 *   • 3 → 4 requires status === 3 AND a non-empty receipt locked to the order
 *   • a receipt string is globally unique (UNIQUE index), so replay fails
 */
import type { Env, OrderItemRow, OrderRow } from './types';
import { ApiError, badRequest, conflict, forbidden, notFound } from './http';
import { randomToken } from './crypto';

export const STATUS_LABELS = [
  'Order received',
  'Cooking and packing',
  'Pack ready, pay now',
  'Payment confirmed',
  'Out for delivery',
  'Delivered'
] as const;

export const STATUS_HINTS = [
  'The kitchen has your ticket.',
  'In the pan right now.',
  'Pay by M-Pesa to release your pack.',
  'Your receipt is locked to this order.',
  'Your rider is on the way.',
  'Enjoy your food.'
] as const;

export const STATUS_SHORT = [
  'We’ve got your order',
  'Cooking fresh now',
  'Your pack is ready',
  'Paid. Thank you.',
  'On its way to you',
  'Delivered'
] as const;

export type ActorType = 'staff' | 'owner' | 'customer' | 'system';

export interface Actor {
  type: ActorType;
  /** display label for the audit log, e.g. "Cook A" */
  name: string;
}

export async function audit(
  env: Env,
  actor: Actor,
  action: string,
  subject = '',
  detail = '',
  ip = ''
): Promise<void> {
  const label = actor.type === 'staff' || actor.type === 'owner' ? `${actor.type}:${actor.name}` : actor.type;
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, subject, detail, ip) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(Date.now(), label, action, subject, detail.slice(0, 300), ip)
    .run();
}

/* ------------------------------------------------------------------------- */
/* Reads                                                                      */
/* ------------------------------------------------------------------------- */

export async function loadOrder(env: Env, id: string): Promise<{ order: OrderRow; items: OrderItemRow[] } | null> {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
  if (!order) return null;
  const { results } = await env.DB.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id')
    .bind(id)
    .all<OrderItemRow>();
  return { order, items: results ?? [] };
}

/** The customer-facing shape. No internal columns leak. */
export function publicOrder(order: OrderRow, items: OrderItemRow[]) {
  return {
    id: order.id,
    status: order.status,
    statusLabel: STATUS_LABELS[order.status],
    statusHint: STATUS_HINTS[order.status],
    statusShort: STATUS_SHORT[order.status],
    items: items.map(i => ({ id: i.product_id, name: i.name, price: i.price, qty: i.qty, note: i.note })),
    subtotal: order.subtotal,
    discount: order.discount,
    fee: order.fee,
    total: order.total,
    coupon: order.coupon_code,
    receipt: order.receipt,
    paidAt: order.paid_at,
    promptsSent: order.prompts_sent,
    rider: order.status >= 4 ? { name: order.rider_name, phone: order.rider_phone } : null,
    customer: {
      name: order.customer_name,
      phone: order.customer_phone,
      area: order.area,
      street: order.street,
      landmark: order.landmark
    },
    times: {
      0: order.created_at,
      ...(order.ready_at ? { 2: order.ready_at } : {}),
      ...(order.paid_at ? { 3: order.paid_at } : {}),
      ...(order.dispatched_at ? { 4: order.dispatched_at } : {}),
      ...(order.delivered_at ? { 5: order.delivered_at } : {})
    },
    updatedAt: order.updated_at
  };
}

/** The kitchen-ticket shape: what staff need, nothing they must not see. */
export function ticketOrder(order: OrderRow, items: OrderItemRow[], allowedNext: number | null) {
  return {
    id: order.id,
    status: order.status,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    paid: Boolean(order.receipt),
    receipt: order.receipt,
    total: order.total,
    items: items.map(i => ({ name: i.name, qty: i.qty, note: i.note })),
    customer: {
      name: order.customer_name,
      phone: order.customer_phone,
      area: order.area,
      street: order.street,
      landmark: order.landmark,
      riderNote: order.rider_note
    },
    rider: order.rider_name ? { name: order.rider_name, phone: order.rider_phone } : null,
    allowedNext
  };
}

/** Which transition, if any, this caller may perform on this order. */
export function nextAction(order: OrderRow): number | null {
  if (order.status >= 5) return null;
  const to = order.status + 1;
  if (to === 3) return null; // payment is never a staff button
  if (to === 4 && !(order.status === 3 && order.receipt)) return null;
  return to;
}

/* ------------------------------------------------------------------------- */
/* Order creation — all prices recomputed server-side                        */
/* ------------------------------------------------------------------------- */

export interface CreateOrderInput {
  items: { id: string; qty: number; note?: string }[];
  customer: {
    name: string;
    phone: string;
    county?: string;
    constituency?: string;
    area: string;
    street: string;
    landmark: string;
    riderNote?: string;
  };
  coupon?: string;
  /** Marketing attribution captured on the visitor's first page view. */
  source?: Campaign;
}

/** Raw, untrusted attribution as it arrives from the browser. */
export interface Campaign {
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  referrer?: unknown;
}

export interface CreateOrderResult {
  id: string;
  trackingToken: string;
  total: number;
  subtotal: number;
  discount: number;
  fee: number;
  status: number;
  reused?: boolean;
}

export async function createOrder(
  env: Env,
  input: CreateOrderInput,
  priced: { items: { product_id: string; name: string; price: number; qty: number; note: string }[]; subtotal: number; area: { name: string; fee: number } | null },
  coupon: { code: string; pct: number; discount: number } | null,
  ip: string,
  requestKey: string | null = null
): Promise<CreateOrderResult> {
  const c = input.customer;
  if (!c.area) throw badRequest('Choose your delivery area.', { 'c-area': 'Choose your area.' });
  if (!priced.area) throw badRequest('That delivery area changed. Choose again.', { 'c-area': 'That area changed. Choose again.' });
  if ((c.county ?? 'Nairobi') !== 'Nairobi') {
    throw badRequest('We deliver across Nairobi only for now.', { 'c-county': 'We deliver across Nairobi only for now.' });
  }

  const fee = priced.area.fee;
  const discount = coupon?.discount ?? 0;
  const total = priced.subtotal - discount + fee;
  const now = Date.now();

  // Atomic sequence allocation: no two concurrent checkouts can share PB-XXXX.
  const seqRow = await env.DB.prepare(
    `UPDATE counters SET value = value + 1 WHERE name = 'order_seq' RETURNING value`
  ).first<{ value: number }>();
  if (!seqRow) throw new ApiError(500, 'Order counter missing.', 'misconfigured');
  const seq = seqRow.value;
  const id = `PB-${seq}`;
  const trackingToken = randomToken(24);
  const src = input.source ?? {};

  const statements = [
    env.DB.prepare(
      `INSERT INTO orders (id, seq, status, customer_name, customer_phone, county, constituency, area, street, landmark,
                           rider_note, subtotal, discount, fee, total, coupon_code, tracking_token, request_key,
                           created_at, updated_at, utm_source, utm_medium, utm_campaign, referrer)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      seq,
      String(c.name).slice(0, 80),
      String(c.phone),
      c.county || 'Nairobi',
      String(c.constituency ?? '').slice(0, 60),
      priced.area.name,
      String(c.street).slice(0, 120),
      String(c.landmark).slice(0, 120),
      String(c.riderNote ?? '').slice(0, 200),
      priced.subtotal,
      discount,
      fee,
      total,
      coupon?.code ?? null,
      trackingToken,
      requestKey,
      now,
      now,
      normaliseUtm(src.utmSource),
      normaliseUtm(src.utmMedium),
      normaliseUtm(src.utmCampaign),
      normaliseUtm(src.referrer)
    ),
    ...priced.items.map(i =>
      env.DB.prepare(
        'INSERT INTO order_items (order_id, product_id, name, price, qty, note) VALUES (?, ?, ?, ?, ?, ?)'
      ).bind(id, i.product_id, i.name, i.price, i.qty, i.note)
    ),
    env.DB.prepare('INSERT INTO audit_log (at, actor, action, subject, detail, ip) VALUES (?, ?, ?, ?, ?, ?)').bind(
      now,
      'customer',
      'order.placed',
      id,
      `${priced.items.length} line(s), ${total} KSh`,
      ip
    )
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    /*
     * Coupon availability was read before checkout, so another request may
     * consume the final use before this order reaches D1. The INSERT trigger
     * reserves a use atomically with order creation. If that conditional
     * reservation loses, retry this otherwise-valid order at full price rather
     * than returning a 500 or exceeding max_uses.
     */
    if (coupon && String(error).toLowerCase().includes('coupon exhausted')) {
      return createOrder(env, input, priced, null, ip, requestKey);
    }
    throw error;
  }
  return { id, trackingToken, total, subtotal: priced.subtotal, discount, fee, status: 0 };
}

/* ------------------------------------------------------------------------- */
/* Transitions                                                               */
/* ------------------------------------------------------------------------- */

interface AdvanceOptions {
  /** rider details required for 3 → 4 */
  riderName?: string;
  riderPhone?: string;
  ip?: string;
  /** staff role check: who may do what */
  role?: string;
}

/**
 * Moves an order exactly one step forward — except into "payment confirmed",
 * which is structurally unreachable from here. Use markPaid().
 */
export async function advanceOrder(
  env: Env,
  id: string,
  to: number,
  actor: Actor,
  opts: AdvanceOptions = {}
): Promise<{ order: OrderRow; from: number }> {
  const found = await loadOrder(env, id);
  if (!found) throw notFound('That order does not exist.');
  const { order } = found;

  if (!Number.isInteger(to) || to < 1 || to > 5) throw badRequest('Unknown status.');

  // --- The guard that matters -------------------------------------------------
  if (to === 3) {
    // Payment confirmation is not a staff action. Full stop.
    throw forbidden('Payments are confirmed by M-Pesa or the owner, never by hand here.');
  }
  if (to === 4 && !(order.status === 3 && order.receipt && order.receipt.trim())) {
    throw conflict('This pack is not paid for yet.');
  }
  if (order.status >= 5) throw conflict('That ticket is already delivered.');
  if (to !== order.status + 1) throw conflict('That ticket has already moved. Refresh the board.');

  // Role checks: Kitchen and Packing may cook/pack; Dispatch hands over.
  if (actor.type === 'staff') {
    const role = opts.role ?? '';
    if (to === 4 && role !== 'Dispatch' && role !== 'Kitchen') {
      throw forbidden('Only dispatch or the kitchen can hand a pack to a rider.');
    }
    if (to === 5 && role !== 'Dispatch' && role !== 'Kitchen') {
      throw forbidden('Only dispatch can mark a pack delivered.');
    }
  }

  const now = Date.now();
  const sets = ['status = ?', 'updated_at = ?'];
  const binds: unknown[] = [to, now];

  if (to === 2) {
    sets.push('ready_at = ?');
    binds.push(now);
  }
  if (to === 4) {
    const riderName = String(opts.riderName ?? '').trim();
    const riderPhone = String(opts.riderPhone ?? '').trim();
    if (!riderName || !riderPhone) {
      throw badRequest('Add the rider’s name and a valid phone number.', {
        ['rn-' + id]: riderName ? '' : 'Enter the rider’s name.',
        ['rp-' + id]: riderPhone ? '' : 'Enter the rider’s phone.'
      });
    }
    sets.push('rider_name = ?', 'rider_phone = ?', 'dispatched_at = ?');
    binds.push(riderName.slice(0, 60), riderPhone, now);
  }
  if (to === 5) {
    sets.push('delivered_at = ?');
    binds.push(now);
  }

  binds.push(id, order.status);
  const res = await env.DB.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ?`)
    .bind(...binds)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw conflict('Someone else moved that ticket first. Refresh the board.');

  const verb = ['', 'started', 'marked ready', 'confirmed payment for', 'handed to rider', 'marked delivered'][to] ?? 'moved';
  await audit(env, actor, `order.${verb.replace(/\s+/g, '-')}`, id, `status ${order.status} → ${to}`, opts.ip ?? '');

  const after = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
  return { order: after ?? order, from: order.status };
}

export type PaymentSource = 'paystack_webhook' | 'paystack_verify' | 'offline' | 'demo';

/**
 * The ONLY path into status 3. Uniqueness of `receipt` is enforced by the
 * partial UNIQUE index, so a replayed M-Pesa code can never pay twice.
 */
/**
 * A payment reference, normalised and validated in exactly one place.
 *
 * Paystack references are longer than an M-Pesa SMS code, so the ceiling is set
 * by the longest real source (40) and the floor by the shortest (an M-Pesa code
 * is 10). Staff typing a code and the owner typing the same code therefore
 * cannot disagree about what is acceptable: before this, the kitchen form said
 * 6–20 while `markPaid` said 6–40, so a valid 21-character reference was
 * rejected by the form and accepted by the API.
 */
export const RECEIPT_MIN = 6;
export const RECEIPT_MAX = 40;
const RECEIPT_SHAPE = /^[A-Z0-9-]+$/;

export function normalizeReceipt(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

export function receiptProblem(receipt: string): string | null {
  if (receipt.length < RECEIPT_MIN || receipt.length > RECEIPT_MAX) {
    return `Enter a receipt code of ${RECEIPT_MIN} to ${RECEIPT_MAX} letters and numbers.`;
  }
  if (!RECEIPT_SHAPE.test(receipt)) return 'Use only letters, numbers and dashes.';
  return null;
}

export async function markPaid(
  env: Env,
  id: string,
  opts: {
    receipt: string;
    source: PaymentSource;
    reference?: string;
    actor: Actor;
    ip?: string;
    /** paystack callers pass the amount they verified, in KSh */
    expectedTotal?: number;
  }
): Promise<OrderRow> {
  const receipt = normalizeReceipt(opts.receipt);
  const problem = receiptProblem(receipt);
  if (problem) throw badRequest(problem);

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
  if (!order) throw notFound('That order does not exist.');
  if (order.status === 3 || order.status === 4 || order.status === 5) {
    // Idempotent: the same webhook delivered twice is not an error.
    if (order.receipt === receipt) return order;
    throw conflict('This order is already paid.');
  }
  if (order.status !== 2) throw conflict('This pack is not ready for payment yet.');
  if (opts.expectedTotal !== undefined && opts.expectedTotal !== order.total) {
    throw conflict('The amount paid does not match this order.');
  }

  const clash = await env.DB.prepare('SELECT id FROM orders WHERE receipt = ? AND id <> ?')
    .bind(receipt, id)
    .first<{ id: string }>();
  if (clash) throw conflict('That receipt code is already used on another order.', { receipt: 'Already used.' });

  const now = Date.now();
  try {
    const res = await env.DB.prepare(
      `UPDATE orders SET status = 3, receipt = ?, payment_method = ?, payment_ref = ?, paid_at = ?, updated_at = ?
       WHERE id = ? AND status = 2`
    )
      .bind(receipt, opts.source, opts.reference ?? null, now, now, id)
      .run();
    if ((res.meta?.changes ?? 0) === 0) throw conflict('That ticket already moved. Refresh.');
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (String(e).includes('UNIQUE')) throw conflict('That receipt code is already used on another order.');
    throw e;
  }

  await audit(env, opts.actor, `order.paid.${opts.source}`, id, `receipt ${receipt}`, opts.ip ?? '');
  const after = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>();
  return after ?? order;
}

/** "Resend M-Pesa prompt" — counts nudges, only meaningful while unpaid. */
export async function recordPrompt(env: Env, id: string, actor: Actor, ip = ''): Promise<number> {
  const order = await env.DB.prepare('SELECT status, prompts_sent FROM orders WHERE id = ?')
    .bind(id)
    .first<{ status: number; prompts_sent: number }>();
  if (!order) throw notFound('That order does not exist.');
  if (order.status !== 2) throw conflict('This order is not waiting for payment.');
  await env.DB.prepare('UPDATE orders SET prompts_sent = prompts_sent + 1, updated_at = ? WHERE id = ?')
    .bind(Date.now(), id)
    .run();
  await audit(env, actor, 'order.prompt.sent', id, `prompt #${order.prompts_sent + 1}`, ip);
  return order.prompts_sent + 1;
}

/* ------------------------------------------------------------------------- */
/* Marketing attribution                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Attribution values are attacker-controlled (they arrive in a URL anyone can
 * craft), so they are bounded and stripped to a safe alphabet before they reach
 * D1 or the owner's dashboard. Empty becomes NULL so the "where orders come
 * from" GROUP BY does not grow a blank bucket.
 */
export function normaliseUtm(value: unknown): string | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return null;
  const clean = raw.replace(/[^a-z0-9._\-/]/g, '').slice(0, 60);
  return clean || null;
}
