/**
 * The order state machine. Every mutation of `orders` goes through this file so
 * the payment-locked dispatch guard cannot be bypassed by any screen or route.
 *
 *   0 Received → 1 Cooking & packing → 2 Pack ready, pay now
 *   → 3 Payment confirmed → 4 Out for delivery → 5 Delivered
 *
 * Rules enforced here (and mirrored by CHECK constraints in 0001_init.sql):
 *   • one step at a time, never backwards
 *   • 2 → 3 ONLY through markPaid() (Paystack webhook/verify, or verified
 *     offline M-Pesa receipt recorded by authorized staff/owner)
 *   • 3 → 4 requires status === 3 AND a non-empty receipt locked to the order
 *   • a receipt string is globally unique (UNIQUE index), so replay fails
 */
import type { Env, OrderItemRow, OrderRow, Role } from './types';
import { ApiError, badRequest, conflict, forbidden, notFound } from './http';
import { randomToken } from './crypto';
import { normalizePhone } from './catalog';

export const STATUS_LABELS = [
  'Order received',
  'Cooking and packing',
  'Pack ready, pay now',
  'Payment confirmed',
  'Out for delivery',
  'Delivered',
] as const;

export const STATUS_HINTS = [
  'The kitchen has your ticket.',
  'In the pan right now.',
  'Pay by M-Pesa to release your pack.',
  'Your receipt is locked to this order.',
  'Your rider is on the way.',
  'Enjoy your food.',
] as const;

export const STATUS_SHORT = [
  'We’ve got your order',
  'Cooking fresh now',
  'Your pack is ready',
  'Paid. Thank you.',
  'On its way to you',
  'Delivered',
] as const;

/**
 * Staff/owner-facing labels (migration 0007 redesign). The customer tracker
 * keeps STATUS_LABELS above; dashboards use these friendlier names. Index
 * matches the internal status number. "Accepted" is status 1's first moment:
 * the UI offers an explicit Accept button that moves 0 → 1.
 */
export const STAFF_STATUS_LABELS = [
  'Pending',
  'Preparing',
  'Ready — awaiting payment',
  'Payment confirmed',
  'Out for delivery',
  'Completed',
] as const;

export const STAFF_STATUS_HINTS = [
  'New order — accept it to start preparing.',
  'Accepted and being prepared.',
  'Packed and waiting for the M-Pesa payment.',
  'Paid. Ready to hand to a rider.',
  'With the rider, on the way.',
  'Delivered. Nothing left to do.',
] as const;

export const STAFF_STATUS_KEYS = [
  'pending',
  'preparing',
  'ready',
  'paid',
  'out',
  'completed',
] as const;

/** Parses a staff status choice (number, key, or label) into 0–5 or 'cancelled'. */
export function parseStaffStatus(input: unknown): number | 'cancelled' | null {
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 5) {
    return input;
  }
  const s = String(input ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (/^[0-5]$/.test(s)) return Number(s);
  const keyIdx = (STAFF_STATUS_KEYS as readonly string[]).indexOf(s);
  if (keyIdx >= 0) return keyIdx;
  const aliases: Record<string, number> = {
    received: 0,
    new: 0,
    accepted: 1,
    accept: 1,
    cooking: 1,
    packing: 1,
    'cooking and packing': 1,
    delivered: 5,
    complete: 5,
    done: 5,
    'out for delivery': 4,
    dispatched: 4,
    'payment confirmed': 3,
    paid: 3,
    'pack ready': 2,
    ready: 2,
  };
  return aliases[s] ?? null;
}

/* ------------------------------------------------------------------------- */
/* Overdue detection                                                          */
/* ------------------------------------------------------------------------- */

export interface OverdueSettings {
  overdueMinutes: number;
  expectedMinutes: number;
}

export async function getOverdueSettings(env: Env): Promise<OverdueSettings> {
  try {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE key IN ('overdue_minutes', 'expected_minutes')",
    ).all<{ key: string; value: string }>();
    const map = Object.fromEntries((results ?? []).map((r) => [r.key, r.value]));
    const overdue = Number(map.overdue_minutes);
    const expected = Number(map.expected_minutes);
    return {
      overdueMinutes: Number.isFinite(overdue) && overdue >= 5 && overdue <= 1440 ? overdue : 60,
      expectedMinutes:
        Number.isFinite(expected) && expected >= 15 && expected <= 1440 ? expected : 90,
    };
  } catch {
    return { overdueMinutes: 60, expectedMinutes: 90 };
  }
}

export function expectedAtFor(order: OrderRow, settings: OverdueSettings): number {
  if (order.expected_at) return order.expected_at;
  return order.created_at + settings.expectedMinutes * 60_000;
}

export interface OverdueInfo {
  overdue: boolean;
  expectedAt: number;
  ageMinutes: number;
  minutesOverdue: number;
}

export function overdueInfo(
  order: OrderRow,
  settings: OverdueSettings,
  now = Date.now(),
): OverdueInfo {
  const expectedAt = expectedAtFor(order, settings);
  const ageMinutes = Math.max(0, Math.round((now - order.created_at) / 60_000));
  const open = !order.cancelled_at && order.status < 5;
  const minutesOverdue = open ? Math.max(0, Math.round((now - expectedAt) / 60_000)) : 0;
  return {
    overdue: open && now > expectedAt,
    expectedAt,
    ageMinutes,
    minutesOverdue,
  };
}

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
  ip = '',
): Promise<void> {
  const label =
    actor.type === 'staff' || actor.type === 'owner' ? `${actor.type}:${actor.name}` : actor.type;
  await env.DB.prepare(
    'INSERT INTO audit_log (at, actor, action, subject, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(Date.now(), label, action, subject, detail.slice(0, 300), ip)
    .run();
}

/* ------------------------------------------------------------------------- */
/* Reads                                                                      */
/* ------------------------------------------------------------------------- */

export async function loadOrder(
  env: Env,
  id: string,
): Promise<{ order: OrderRow; items: OrderItemRow[] } | null> {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  if (!order) return null;
  const { results } = await env.DB.prepare(
    'SELECT * FROM order_items WHERE order_id = ? ORDER BY id',
  )
    .bind(id)
    .all<OrderItemRow>();
  return { order, items: results ?? [] };
}

/** The customer-facing shape. No internal secrets leak. */
export function publicOrder(order: OrderRow, items: OrderItemRow[]) {
  const cancelled = Boolean(order.cancelled_at);
  return {
    id: order.id,
    status: order.status,
    statusLabel: cancelled ? 'Cancelled' : STATUS_LABELS[order.status],
    statusHint: cancelled
      ? order.cancel_reason || 'This order was cancelled.'
      : STATUS_HINTS[order.status],
    statusShort: cancelled ? 'Order cancelled' : STATUS_SHORT[order.status],
    cancelled,
    cancelledAt: order.cancelled_at ?? null,
    cancelReason: order.cancel_reason || '',
    refunded: Boolean(order.refunded_at),
    refundedAt: order.refunded_at ?? null,
    refundAmount: order.refund_amount ?? 0,
    items: items.map((i) => ({
      id: i.product_id,
      name: i.name,
      price: i.price,
      qty: i.qty,
      note: i.note,
    })),
    subtotal: order.subtotal,
    discount: order.discount,
    fee: order.fee,
    total: order.total,
    coupon: order.coupon_code,
    paid: order.status >= 3 && Boolean(order.receipt),
    receipt: order.receipt,
    claimedReceipt: order.claimed_receipt ?? null,
    refundRef: order.refund_ref ?? '',
    paidAt: order.paid_at,
    promptsSent: order.prompts_sent,
    rider: order.status >= 4 ? { name: order.rider_name, phone: order.rider_phone } : null,
    customer: {
      name: order.customer_name,
      phone: order.customer_phone,
      area: order.area,
      street: order.street,
      landmark: order.landmark,
    },
    times: {
      0: order.created_at,
      ...(order.ready_at ? { 2: order.ready_at } : {}),
      ...(order.paid_at ? { 3: order.paid_at } : {}),
      ...(order.dispatched_at ? { 4: order.dispatched_at } : {}),
      ...(order.delivered_at ? { 5: order.delivered_at } : {}),
    },
    updatedAt: order.updated_at,
  };
}

/**
 * The staff-ticket shape: full order details staff need, nothing they must
 * not see. Deliberately carries no revenue aggregates, no product catalogue,
 * no discount-code listing and no credential material — the staff board
 * test asserts those substrings never appear in this payload.
 */
export function ticketOrder(
  order: OrderRow,
  items: OrderItemRow[],
  allowedNext: number | null,
  overdue?: OverdueInfo,
) {
  return {
    id: order.id,
    status: order.status,
    statusLabel: order.cancelled_at
      ? 'Cancelled'
      : (STAFF_STATUS_LABELS[order.status] ?? String(order.status)),
    cancelled: Boolean(order.cancelled_at),
    cancelledAt: order.cancelled_at ?? null,
    cancelReason: order.cancel_reason ?? '',
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    expectedAt: overdue?.expectedAt ?? order.expected_at ?? null,
    overdue: Boolean(overdue?.overdue),
    ageMinutes: overdue?.ageMinutes ?? Math.max(0, Math.round((Date.now() - order.created_at) / 60_000)),
    minutesOverdue: overdue?.minutesOverdue ?? 0,
    paid: Boolean(order.receipt),
    receipt: order.receipt,
    claimedReceipt: order.claimed_receipt ?? null,
    paymentMethod: order.payment_method ?? null,
    paidAt: order.paid_at ?? null,
    subtotal: order.subtotal,
    discount: order.discount,
    fee: order.fee,
    total: order.total,
    items: items.map((i) => ({
      name: i.name,
      price: i.price,
      qty: i.qty,
      note: i.note,
      lineTotal: i.price * i.qty,
    })),
    customer: {
      name: order.customer_name,
      phone: order.customer_phone,
      county: order.county,
      constituency: order.constituency,
      area: order.area,
      street: order.street,
      landmark: order.landmark,
      riderNote: order.rider_note,
    },
    rider: order.rider_name ? { name: order.rider_name, phone: order.rider_phone } : null,
    times: {
      createdAt: order.created_at,
      readyAt: order.ready_at ?? null,
      paidAt: order.paid_at ?? null,
      dispatchedAt: order.dispatched_at ?? null,
      deliveredAt: order.delivered_at ?? null,
      cancelledAt: order.cancelled_at ?? null,
    },
    allowedNext: order.cancelled_at ? null : allowedNext,
  };
}

/**
 * The kitchen workflow is gone: every signed-in staff member may move an
 * order through every non-payment stage. The payment gate (→ 3 only via
 * markPaid, → 4 only when paid) is enforced in advanceOrder/setOrderStatus,
 * never by role. Kept as a function so legacy call sites stay valid.
 */
export function roleAllowsTransition(_role: Role | string | undefined, _to: number): boolean {
  return true;
}

/** Which transition, if any, this caller may perform on this order. */
export function nextAction(order: OrderRow, role?: Role | string): number | null {
  if (order.cancelled_at) return null;
  if (order.status >= 5) return null;
  const to = order.status + 1;
  if (to === 3) return null; // payment is never a staff button
  if (to === 4 && !(order.status === 3 && order.receipt)) return null;
  if (!roleAllowsTransition(role, to)) return null;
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
  /** True when the coupon ran out between checkout and submit and was dropped. */
  couponDropped?: boolean;
}

export async function createOrder(
  env: Env,
  input: CreateOrderInput,
  priced: {
    items: { product_id: string; name: string; price: number; qty: number; note: string }[];
    subtotal: number;
    area: { name: string; fee: number } | null;
    settings?: Record<string, string>;
  },
  coupon: { code: string; pct: number; discount: number } | null,
  ip: string,
  requestKey: string | null = null,
): Promise<CreateOrderResult> {
  const c = input.customer;
  if (!c.area) throw badRequest('Choose your delivery area.', { 'c-area': 'Choose your area.' });
  if (!priced.area) {
    throw badRequest('That delivery area changed. Choose again.', {
      'c-area': 'That area changed. Choose again.',
    });
  }
  if ((c.county ?? 'Nairobi') !== 'Nairobi') {
    throw badRequest('We deliver across Nairobi only for now.', {
      'c-county': 'We deliver across Nairobi only for now.',
    });
  }

  const fee = priced.area.fee;
  const discount = coupon?.discount ?? 0;
  const total = priced.subtotal - discount + fee;
  const now = Date.now();

  const overdueSettings = await getOverdueSettings(env);
  const expectedMinutesRaw = Number(priced.settings?.expected_minutes);
  const expectedMinutes =
    Number.isFinite(expectedMinutesRaw) && expectedMinutesRaw >= 15 && expectedMinutesRaw <= 1440
      ? expectedMinutesRaw
      : overdueSettings.expectedMinutes;

  const seqRow = await env.DB.prepare(
    `UPDATE counters SET value = value + 1 WHERE name = 'order_seq' RETURNING value`,
  ).first<{ value: number }>();
  if (!seqRow) throw new ApiError(500, 'Order counter missing.', 'misconfigured');
  const seq = seqRow.value;
  const id = `PB-${seq}`;
  const trackingToken = randomToken(24);
  const src = input.source ?? {};
  const expectedAt = now + expectedMinutes * 60_000;

  const statements = [
    env.DB.prepare(
      `INSERT INTO orders (id, seq, status, customer_name, customer_phone, county, constituency, area, street, landmark,
                           rider_note, subtotal, discount, fee, total, coupon_code, tracking_token, request_key,
                           created_at, updated_at, utm_source, utm_medium, utm_campaign, referrer, expected_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      normaliseUtm(src.referrer),
      expectedAt,
    ),
    ...priced.items.map((i) =>
      env.DB.prepare(
        'INSERT INTO order_items (order_id, product_id, name, price, qty, note) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(id, i.product_id, i.name, i.price, i.qty, i.note),
    ),
    env.DB.prepare(
      'INSERT INTO audit_log (at, actor, action, subject, detail, ip) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(now, 'customer', 'order.placed', id, `${priced.items.length} line(s), ${total} KSh`, ip),
  ];

  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (coupon && String(error).toLowerCase().includes('coupon exhausted')) {
      const retry = await createOrder(env, input, priced, null, ip, requestKey);
      return { ...retry, couponDropped: true };
    }
    throw error;
  }
  return { id, trackingToken, total, subtotal: priced.subtotal, discount, fee, status: 0 };
}

/* ------------------------------------------------------------------------- */
/* Transitions                                                               */
/* ------------------------------------------------------------------------- */

interface AdvanceOptions {
  riderName?: string;
  riderPhone?: string;
  ip?: string;
  role?: string;
}

export async function advanceOrder(
  env: Env,
  id: string,
  to: number,
  actor: Actor,
  opts: AdvanceOptions = {},
): Promise<{ order: OrderRow; from: number }> {
  const found = await loadOrder(env, id);
  if (!found) throw notFound('That order does not exist.');
  const { order } = found;

  if (order.cancelled_at) throw conflict('This order was cancelled and cannot move forward.');
  if (!Number.isInteger(to) || to < 1 || to > 5) throw badRequest('Unknown status.');

  if (to === 3) {
    throw forbidden('Payments are confirmed by M-Pesa or the owner, never by hand here.');
  }
  if (to === 4 && !(order.status === 3 && order.receipt && order.receipt.trim())) {
    throw conflict('This pack is not paid for yet.');
  }
  if (order.status >= 5) throw conflict('That ticket is already delivered.');
  if (to !== order.status + 1) {
    throw conflict('That ticket has already moved. Refresh the board.');
  }

  // No role gate: every staff member may advance every non-payment stage.
  // The payment gate below (→ 3 forbidden, → 4 requires a locked receipt)
  // is the only hard rule, and it applies to owner and staff alike.

  const now = Date.now();
  const sets = ['status = ?', 'updated_at = ?'];
  const binds: unknown[] = [to, now];

  if (to === 2) {
    sets.push('ready_at = ?');
    binds.push(now);
  }
  if (to === 4) {
    const riderName = String(opts.riderName ?? '').trim();
    const riderPhone = normalizePhone(opts.riderPhone);
    if (!riderName || !riderPhone) {
      throw badRequest('Add the rider’s name and a valid Kenyan phone number.', {
        ['rn-' + id]: riderName ? '' : 'Enter the rider’s name.',
        ['rp-' + id]: riderPhone ? '' : 'Enter a Kenyan phone like 07XX XXX XXX.',
        'or-rname': riderName ? '' : 'Enter the rider’s name.',
        'or-rphone': riderPhone ? '' : 'Enter a Kenyan phone like 07XX XXX XXX.',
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
  const res = await env.DB.prepare(
    `UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ? AND cancelled_at IS NULL`,
  )
    .bind(...binds)
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    throw conflict('Someone else moved that ticket first. Refresh the board.');
  }

  const verb =
    ['', 'started', 'marked ready', 'confirmed payment for', 'handed to rider', 'marked delivered'][
      to
    ] ?? 'moved';
  await audit(
    env,
    actor,
    `order.${verb.replace(/\s+/g, '-')}`,
    id,
    `status ${order.status} → ${to}`,
    opts.ip ?? '',
  );

  const after = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  return { order: after ?? order, from: order.status };
}

/**
 * Flexible manual status setting for the redesigned staff/owner dashboards.
 * Unlike advanceOrder (strict one-step), this lets staff pick any status
 * from the dashboard dropdown — forwards or backwards to correct a mistake —
 * while keeping the two money rules absolute:
 *   • → 3 (Payment confirmed) is NEVER set here; only markPaid() does that.
 *   • → 4 (Out for delivery) requires status 3 + a locked receipt.
 * Cancellation is handled by cancelOrder() and is only allowed while unpaid;
 * paid orders must go through the owner refund flow instead.
 */
export async function setOrderStatus(
  env: Env,
  id: string,
  target: unknown,
  actor: Actor,
  opts: AdvanceOptions & { reason?: string } = {},
): Promise<{ order: OrderRow; from: number; to: number }> {
  const parsed = parseStaffStatus(target);
  if (parsed === null) throw badRequest('Unknown status. Choose a valid order status.');

  if (parsed === 'cancelled') {
    const order = await cancelOrder(env, id, opts.reason ?? 'Cancelled from dashboard', actor, opts.ip ?? '');
    return { order, from: order.status, to: order.status };
  }

  const to = parsed;
  const found = await loadOrder(env, id);
  if (!found) throw notFound('That order does not exist.');
  const { order } = found;

  if (order.cancelled_at) throw conflict('This order was cancelled and cannot move.');
  if (to === order.status) return { order, from: order.status, to };
  if (to === 3) {
    throw forbidden(
      'Payment is confirmed by M-Pesa or the owner recording a receipt — never from the status menu.',
    );
  }
  if (
    to >= 4 &&
    !(order.receipt && order.receipt.trim() && (order.status >= 3 || order.paid_at))
  ) {
    throw conflict(
      to === 4
        ? 'This order is not paid for yet. It cannot go out for delivery until payment is confirmed.'
        : 'This order is not paid for yet. Record the customer’s M-Pesa receipt first.',
    );
  }
  if (order.status >= 5) throw conflict('That order is already completed.');

  const now = Date.now();
  const sets = ['status = ?', 'updated_at = ?'];
  const binds: unknown[] = [to, now];

  if (to === 2) {
    sets.push('ready_at = ?');
    binds.push(now);
  } else if (to < 2 && order.ready_at) {
    sets.push('ready_at = NULL');
  }
  if (to === 4) {
    const riderName = String(opts.riderName ?? order.rider_name ?? '').trim();
    const riderPhoneRaw = String(opts.riderPhone ?? order.rider_phone ?? '').trim();
    const riderPhone = riderPhoneRaw ? normalizePhone(riderPhoneRaw) : null;
    if (!riderName || !riderPhone) {
      throw badRequest('Add the rider’s name and a valid Kenyan phone number before dispatch.', {
        ['rn-' + id]: riderName ? '' : 'Enter the rider’s name.',
        ['rp-' + id]: riderPhone ? '' : 'Enter a Kenyan phone like 07XX XXX XXX.',
      });
    }
    sets.push('rider_name = ?', 'rider_phone = ?', 'dispatched_at = ?');
    binds.push(riderName.slice(0, 60), riderPhone, now);
  } else if (to < 4 && order.dispatched_at) {
    sets.push('dispatched_at = NULL');
  }
  if (to === 5) {
    sets.push('delivered_at = ?');
    binds.push(now);
  } else if (to < 5 && order.delivered_at) {
    sets.push('delivered_at = NULL');
  }

  binds.push(id, order.status);
  const res = await env.DB.prepare(
    `UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ? AND cancelled_at IS NULL`,
  )
    .bind(...binds)
    .run();
  if ((res.meta?.changes ?? 0) === 0) {
    throw conflict('Someone else moved that order first. Refresh and try again.');
  }

  await audit(
    env,
    actor,
    'order.status.set',
    id,
    `status ${order.status} → ${to} (${STAFF_STATUS_LABELS[to] ?? to})`,
    opts.ip ?? '',
  );
  const after = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  return { order: after ?? order, from: order.status, to };
}

export type PaymentSource = 'paystack_webhook' | 'paystack_verify' | 'offline' | 'demo';

export const RECEIPT_MIN = 6;
export const RECEIPT_MAX = 40;
const RECEIPT_SHAPE = /^[A-Z0-9-]+$/;

export function normalizeReceipt(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase();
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
    expectedTotal?: number;
  },
): Promise<OrderRow> {
  const receipt = normalizeReceipt(opts.receipt);
  const problem = receiptProblem(receipt);
  if (problem) {
    throw badRequest(problem, { receipt: problem, 'or-receipt': problem });
  }

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  if (!order) throw notFound('That order does not exist.');
  if (order.cancelled_at) throw conflict('This order was cancelled.');
  if (order.status === 3 || order.status === 4 || order.status === 5) {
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
  if (clash) {
    throw conflict('That receipt code is already used on another order.', {
      receipt: 'Already used.',
      'or-receipt': 'Already used on another order.',
    });
  }

  const now = Date.now();
  try {
    const res = await env.DB.prepare(
      `UPDATE orders
          SET status = 3,
              receipt = ?,
              payment_method = ?,
              payment_ref = COALESCE(?, payment_ref),
              paid_at = ?,
              updated_at = ?
        WHERE id = ? AND status = 2 AND cancelled_at IS NULL`,
    )
      .bind(receipt, opts.source, opts.reference ?? null, now, now, id)
      .run();
    if ((res.meta?.changes ?? 0) === 0) throw conflict('That ticket already moved. Refresh.');
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (String(e).includes('UNIQUE')) {
      throw conflict('That receipt code is already used on another order.', {
        receipt: 'Already used.',
        'or-receipt': 'Already used on another order.',
      });
    }
    throw e;
  }

  await audit(
    env,
    opts.actor,
    `order.paid.${opts.source}`,
    id,
    `receipt ${receipt}`,
    opts.ip ?? '',
  );
  const after = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  return after ?? order;
}

/** "Resend M-Pesa prompt" — counts nudges, only meaningful while unpaid. */
export async function recordPrompt(env: Env, id: string, actor: Actor, ip = ''): Promise<number> {
  const order = await env.DB.prepare(
    'SELECT status, prompts_sent, cancelled_at FROM orders WHERE id = ?',
  )
    .bind(id)
    .first<{ status: number; prompts_sent: number; cancelled_at?: number | null }>();
  if (!order) throw notFound('That order does not exist.');
  if (order.cancelled_at) throw conflict('This order was cancelled.');
  if (order.status !== 2) throw conflict('This order is not waiting for payment.');
  await env.DB.prepare(
    'UPDATE orders SET prompts_sent = prompts_sent + 1, updated_at = ? WHERE id = ?',
  )
    .bind(Date.now(), id)
    .run();
  await audit(env, actor, 'order.prompt.sent', id, `prompt #${order.prompts_sent + 1}`, ip);
  return order.prompts_sent + 1;
}

/**
 * Customer submits their M-Pesa confirmation code when manual Till/Paybill
 * fallback is enabled (`offline === '1'`). Never marks `status = 3`; surfaces
 * `claimed_receipt` on the kitchen/owner screens for SMS verification.
 */
export async function claimCustomerReceipt(
  env: Env,
  id: string,
  rawReceipt: unknown,
  ip = '',
): Promise<OrderRow> {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  if (!order) throw notFound('That order does not exist.');
  if (order.cancelled_at) throw conflict('This order was cancelled.');
  if (order.status !== 2) {
    throw conflict(
      order.status < 2
        ? 'Wait until your pack is marked ready before submitting payment.'
        : 'Payment is already confirmed for this order.',
    );
  }

  const { results: manualRows } = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key IN ('offline', 'mpesa_till', 'mpesa_paybill')",
  ).all<{ key: string; value: string }>();
  const cfg = Object.fromEntries((manualRows ?? []).map((r) => [r.key, r.value]));
  const manualOpen =
    cfg.offline === '1' ||
    Boolean((cfg.mpesa_till ?? '').trim()) ||
    Boolean((cfg.mpesa_paybill ?? '').trim()) ||
    !(env.PAYSTACK_SECRET_KEY ?? '').trim();
  if (!manualOpen) {
    throw forbidden('Manual M-Pesa code submission is not enabled.');
  }

  const code = normalizeReceipt(rawReceipt);
  const problem = receiptProblem(code);
  if (problem) throw badRequest(problem, { 'claim-code': problem, 'claim-receipt': problem });

  const usedPaid = await env.DB.prepare('SELECT id FROM orders WHERE receipt = ?')
    .bind(code)
    .first<{ id: string }>();
  if (usedPaid) {
    throw conflict('That receipt code was already used on another order.', {
      'claim-code': 'Code already used on another order.',
      'claim-receipt': 'Code already used on another order.',
    });
  }
  const usedOpen = await env.DB.prepare(
    'SELECT id FROM orders WHERE claimed_receipt = ? AND id <> ? AND status = 2 AND cancelled_at IS NULL',
  )
    .bind(code, id)
    .first<{ id: string }>();
  if (usedOpen) {
    throw conflict('That receipt code was already submitted on another open order.', {
      'claim-code': 'Code already submitted on another order.',
      'claim-receipt': 'Code already submitted on another order.',
    });
  }

  const now = Date.now();
  await env.DB.prepare(
    'UPDATE orders SET claimed_receipt = ?, updated_at = ? WHERE id = ? AND status = 2',
  )
    .bind(code, now, id)
    .run();
  await audit(
    env,
    { type: 'customer', name: order.customer_name },
    'order.receipt.claimed',
    id,
    `claimed ${code}`,
    ip,
  );
  return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>())!;
}

/**
 * Cancel an unpaid order (`status < 3`). Restores any reserved coupon use so
 * limited-run codes are not leaked by abandoned orders.
 */
export async function cancelOrder(
  env: Env,
  id: string,
  reason: string,
  actor: Actor,
  ip = '',
): Promise<OrderRow> {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  if (!order) throw notFound('That order does not exist.');
  if (order.cancelled_at) return order;
  if (order.status >= 3 || order.receipt) {
    throw conflict('This order is already paid — issue a refund instead of cancelling.');
  }

  const cleanReason = String(reason ?? '').trim().slice(0, 240) || 'Cancelled by owner';
  const now = Date.now();
  const stmts = [
    env.DB.prepare(
      'UPDATE orders SET cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ? AND status < 3 AND cancelled_at IS NULL',
    ).bind(now, cleanReason, now, id),
  ];
  if (order.coupon_code) {
    stmts.push(
      env.DB.prepare(
        'UPDATE coupons SET uses = CASE WHEN uses > 0 THEN uses - 1 ELSE 0 END WHERE code = ? COLLATE NOCASE',
      ).bind(order.coupon_code),
    );
  }
  const batchRes = await env.DB.batch(stmts);
  if ((batchRes[0]?.meta?.changes ?? 0) === 0) {
    throw conflict('Order state changed — refresh first.');
  }
  await audit(env, actor, 'order.cancelled', id, cleanReason, ip);
  return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>())!;
}

/**
 * Record a full or partial refund on a paid order (`status >= 3`).
 */
export async function recordOrderRefund(
  env: Env,
  id: string,
  input: { amount: number; ref: string; reason: string; actor: Actor; ip?: string },
): Promise<OrderRow> {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>();
  if (!order) throw notFound('That order does not exist.');
  if (order.status < 3 || !order.receipt) {
    throw conflict('Only paid orders can be refunded.');
  }
  if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > order.total) {
    throw badRequest(`Refund amount must be between KSh 1 and KSh ${order.total}.`, {
      'rf-amount': `Enter 1 to ${order.total}.`,
    });
  }
  const ref = String(input.ref ?? '').trim().slice(0, 80);
  const reason = String(input.reason ?? '').trim().slice(0, 240);
  if (!reason) {
    throw badRequest('Add a short refund reason for the audit log.', {
      'rf-reason': 'Enter the reason for this refund.',
    });
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE orders
        SET refunded_at = ?,
            refund_amount = ?,
            refund_ref = ?,
            refund_reason = ?,
            updated_at = ?
      WHERE id = ?`,
  )
    .bind(now, input.amount, ref, reason, now, id)
    .run();

  await audit(
    env,
    input.actor,
    'order.refunded',
    id,
    `KSh ${input.amount}${ref ? ` (${ref})` : ''} — ${reason}`,
    input.ip ?? '',
  );
  return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>())!;
}

/* ------------------------------------------------------------------------- */
/* Marketing attribution                                                     */
/* ------------------------------------------------------------------------- */

export function normaliseUtm(value: unknown): string | null {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  const clean = raw.replace(/[^a-z0-9._\-/]/g, '').slice(0, 60);
  return clean || null;
}
