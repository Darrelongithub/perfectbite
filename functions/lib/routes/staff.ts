/**
 * /api/staff/* — the operational order desk for signed-in staff.
 *
 * Authentication uses `/api/auth/*`. Staff can view full order tickets and
 * update non-payment statuses (`0`..`2`, and once paid `4`..`5`, or cancel
 * unpaid). Staff can never confirm payment unless the owner explicitly enables
 * manual M-Pesa receipt entry (`offline === '1'`), cannot dispatch unpaid
 * orders, and cannot access admin settings, catalogue, pricing, or accounts.
 */
import { ok, readJson, badRequest, forbidden, notFound, clientIp, assertSameOrigin } from '../http';
import { group, type Handler } from '../route';
import {
  advanceOrder,
  audit,
  getOverdueSettings,
  loadOrder,
  markPaid,
  nextAction,
  normalizeReceipt,
  overdueInfo,
  parseStaffStatus,
  receiptProblem,
  setOrderStatus,
  STAFF_STATUS_HINTS,
  STAFF_STATUS_KEYS,
  STAFF_STATUS_LABELS,
  ticketOrder,
} from '../orders';
import { requireStaff } from '../crypto';
import { normalizePhone } from '../catalog';
import { mpesaStatus } from '../paystack';
import type { OrderItemRow, OrderRow } from '../types';

/** Midnight in Africa/Nairobi (UTC+3), as unix ms. */
function startOfNairobiDay(now = Date.now()): number {
  const NAIROBI_OFFSET_MS = 3 * 3600 * 1000;
  const shifted = new Date(now + NAIROBI_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return shifted.getTime() - NAIROBI_OFFSET_MS;
}

async function itemsFor(
  env: Parameters<Handler>[0]['env'],
  ids: string[],
): Promise<Map<string, OrderItemRow[]>> {
  const map = new Map<string, OrderItemRow[]>();
  if (!ids.length) return map;
  const CHUNK = 80;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
    )
      .bind(...chunk)
      .all<OrderItemRow>();
    for (const it of results ?? []) {
      const list = map.get(it.order_id) ?? [];
      list.push(it);
      map.set(it.order_id, list);
    }
  }
  return map;
}

/* -------------------------------------------------------------------------- */
/* GET /api/staff/board?since=… — live, completed & cancelled tickets         */
/* -------------------------------------------------------------------------- */
const board: Handler = async ({ env, request, url }) => {
  const me = await requireStaff(env, request);
  const since = Number(url.searchParams.get('since') ?? 0);
  const now = Date.now();
  const dayStart = startOfNairobiDay(now);
  const settings = await getOverdueSettings(env);

  const [liveRes, completedRes, cancelledRes, todayRes, offlineRow, manualRows] = await Promise.all([
    env.DB.prepare(
      'SELECT * FROM orders WHERE status < 5 AND cancelled_at IS NULL ORDER BY created_at ASC LIMIT 200',
    ).all<OrderRow>(),
    env.DB.prepare(
      'SELECT * FROM orders WHERE status = 5 AND cancelled_at IS NULL ORDER BY delivered_at DESC LIMIT 40',
    ).all<OrderRow>(),
    env.DB.prepare(
      'SELECT * FROM orders WHERE cancelled_at IS NOT NULL ORDER BY cancelled_at DESC LIMIT 20',
    ).all<OrderRow>(),
    env.DB.prepare(
      'SELECT COUNT(*) AS n FROM orders WHERE status = 5 AND delivered_at >= ? AND cancelled_at IS NULL',
    )
      .bind(dayStart)
      .first<{ n: number }>(),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'offline'").first<{ value: string }>(),
    env.DB.prepare(
      "SELECT key, value FROM settings WHERE key IN ('mpesa_till', 'mpesa_paybill', 'mpesa_pochi')",
    ).all<{ key: string; value: string }>(),
  ]);

  const paymentCfg = Object.fromEntries(
    [offlineRow, ...(manualRows?.results ?? [])]
      .filter((r): r is { key?: string; value: string } => Boolean(r))
      .map((r) => [r.key ?? 'offline', r.value]),
  );
  /*
   * Same rule as the storefront (`mpesaStatus`): the desk is told what
   * customers can actually do, and separately whether this deployment lets
   * staff record a hand-verified receipt (`offline = 1`) — the two are not the
   * same thing, and conflating them showed staff a receipt field the API
   * would refuse.
   */
  const payments = mpesaStatus(env, paymentCfg);
  const manualMpesaConfigured = payments.manualDetailsConfigured;

  const live = liveRes.results ?? [];
  const completed = completedRes.results ?? [];
  const cancelled = cancelledRes.results ?? [];
  const itemsByOrder = await itemsFor(
    env,
    [...live, ...completed, ...cancelled].map((o) => o.id),
  );

  const shaped = [...live, ...completed, ...cancelled].map((o) => ({
    ...ticketOrder(
      o,
      itemsByOrder.get(o.id) ?? [],
      nextAction(o, me.role),
      overdueInfo(o, settings, now),
    ),
    statusKey: o.cancelled_at ? 'cancelled' : (STAFF_STATUS_KEYS[o.status] ?? 'pending'),
  }));
  const byId = new Map(shaped.map((t) => [t.id, t]));
  const shapeList = (rows: OrderRow[]) =>
    rows.map((o) => byId.get(o.id)).filter((t): t is NonNullable<typeof t> => Boolean(t));

  const openTickets = shapeList(live);
  const overdue = openTickets.filter((t) => t.overdue);

  return ok(
    {
      staff: {
        id: me.staffId,
        name: me.name,
        role: me.role,
        username: me.username,
        accountRole: me.accountRole,
      },
      orders: openTickets,
      completed: shapeList(completed),
      cancelled: shapeList(cancelled),
      counts: {
        all: live.length + completed.length + cancelled.length,
        incoming: live.filter((o) => o.status === 0).length,
        active: live.filter((o) => o.status >= 1 && o.status <= 4).length,
        pending: live.filter((o) => o.status === 0 || o.status === 2).length,
        overdue: overdue.length,
        completed: completed.length,
        completedToday: Number(todayRes?.n ?? 0),
        cancelled: cancelled.length,
      },
      settings: {
        expectedMinutes: settings.expectedMinutes,
      },
      statusOptions: [
        { key: 'pending', value: 0, label: 'Pending' },
        { key: 'preparing', value: 1, label: 'Accepted / Preparing' },
        { key: 'ready', value: 2, label: 'Ready — awaiting payment' },
        { key: 'paid', value: 3, label: 'Payment confirmed', locked: true },
        { key: 'out', value: 4, label: 'Out for delivery' },
        { key: 'completed', value: 5, label: 'Completed' },
        { key: 'cancelled', value: -1, label: 'Cancelled' },
      ],
      statusLabels: STAFF_STATUS_LABELS,
      statusHints: STAFF_STATUS_HINTS,
      offlinePayments: offlineRow?.value === '1',
      manualMpesaConfigured,
      payments: {
        state: payments.state,
        stkLive: payments.stkLive,
        manualDetailsConfigured: payments.manualDetailsConfigured,
        /** True when POST /api/staff/orders/:id/receipt will be accepted. */
        receiptEntryEnabled: payments.offlineEnabled,
        customerCanPay: payments.customerCanPay,
      },
      serverTime: now,
      changed: [...live, ...completed, ...cancelled]
        .filter((o) => o.updated_at > since)
        .map((o) => o.id),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/staff/orders/:id — one full ticket + its timeline                 */
/* -------------------------------------------------------------------------- */
const orderDetail: Handler = async ({ env, request, params }) => {
  const me = await requireStaff(env, request);
  const found = await loadOrder(env, String(params.id ?? '').toUpperCase());
  if (!found) throw notFound('That order does not exist.');
  const settings = await getOverdueSettings(env);
  const { results: events } = await env.DB.prepare(
    'SELECT at, actor, action, detail FROM audit_log WHERE subject = ? ORDER BY id DESC LIMIT 30',
  )
    .bind(found.order.id)
    .all<{ at: number; actor: string; action: string; detail: string }>();
  return ok(
    {
      order: {
        ...ticketOrder(
          found.order,
          found.items,
          nextAction(found.order, me.role),
          overdueInfo(found.order, settings),
        ),
        statusKey: found.order.cancelled_at
          ? 'cancelled'
          : (STAFF_STATUS_KEYS[found.order.status] ?? 'pending'),
      },
      events: events ?? [],
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/orders/:id/status  { status, riderName?, riderPhone?, reason? } */
/* -------------------------------------------------------------------------- */
const setStatus: Handler = async ({ env, request, params }) => {
  assertSameOrigin(request, env);
  const me = await requireStaff(env, request);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{
    status?: string | number;
    to?: string | number;
    riderName?: string;
    riderPhone?: string;
    reason?: string;
  }>(request);
  const choice = body.status ?? body.to;

  const parsed = parseStaffStatus(choice);
  if (parsed === null) throw badRequest('Choose a valid order status.');

  if (parsed === 3) {
    await audit(
      env,
      { type: 'staff', name: me.name },
      'order.status.blocked',
      id,
      'staff tried to confirm payment',
      clientIp(request),
    );
    throw forbidden(
      'Payment is confirmed by M-Pesa or by the owner recording a receipt — not from the status menu.',
    );
  }

  const riderPhone = body.riderPhone ? normalizePhone(body.riderPhone) : '';
  if (parsed === 4) {
    if (!String(body.riderName ?? '').trim()) {
      throw badRequest('Enter the rider’s name.', { ['rn-' + id]: 'Enter the rider’s name.' });
    }
    if (!riderPhone) {
      throw badRequest('Enter the rider’s phone.', {
        ['rp-' + id]: 'Enter a valid Kenyan phone number.',
      });
    }
  }

  const { order } = await setOrderStatus(
    env,
    id,
    parsed,
    { type: 'staff', name: me.name },
    {
      riderName: String(body.riderName ?? '').trim(),
      riderPhone: riderPhone || '',
      ip: clientIp(request),
      reason: String(body.reason ?? '').trim().slice(0, 200),
    },
  );

  const details = await loadOrder(env, id);
  const settings = await getOverdueSettings(env);
  const label = order.cancelled_at
    ? 'Cancelled'
    : (STAFF_STATUS_LABELS[order.status] ?? String(order.status));
  return ok(
    {
      order: {
        ...ticketOrder(
          order,
          details?.items ?? [],
          nextAction(order, me.role),
          overdueInfo(order, settings),
        ),
        statusKey: order.cancelled_at
          ? 'cancelled'
          : (STAFF_STATUS_KEYS[order.status] ?? 'pending'),
      },
      message: `Order ${order.id} → ${label}`,
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/orders/:id/advance  { to, riderName?, riderPhone? }        */
/* -------------------------------------------------------------------------- */
const advance: Handler = async ({ env, request, params }) => {
  assertSameOrigin(request, env);
  const me = await requireStaff(env, request);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ to?: number; riderName?: string; riderPhone?: string }>(request);
  const to = Number(body.to);

  if (to === 3) {
    await audit(
      env,
      { type: 'staff', name: me.name },
      'order.advance.blocked',
      id,
      'staff tried to confirm payment',
      clientIp(request),
    );
    throw forbidden('Only M-Pesa or the owner can confirm a payment.');
  }
  if (!Number.isInteger(to) || to < 1 || to > 5) throw badRequest('Unknown status.');

  const riderPhone = body.riderPhone ? normalizePhone(body.riderPhone) : '';
  if (to === 4) {
    if (!String(body.riderName ?? '').trim()) {
      throw badRequest('Enter the rider’s name.', { ['rn-' + id]: 'Enter the rider’s name.' });
    }
    if (!riderPhone) {
      throw badRequest('Enter the rider’s phone.', {
        ['rp-' + id]: 'Enter a valid Kenyan phone number.',
      });
    }
  }

  const { order, from } = await advanceOrder(
    env,
    id,
    to,
    { type: 'staff', name: me.name },
    {
      riderName: String(body.riderName ?? '').trim(),
      riderPhone: riderPhone || '',
      role: me.role,
      ip: clientIp(request),
    },
  );

  const details = await loadOrder(env, id);
  const settings = await getOverdueSettings(env);
  return ok(
    {
      order: ticketOrder(
        order,
        details?.items ?? [],
        nextAction(order, me.role),
        overdueInfo(order, settings),
      ),
      from,
      to,
      message: [STAFF_STATUS_LABELS[to], STAFF_STATUS_HINTS[to]].filter(Boolean).join(' · '),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/orders/:id/receipt   — manual M-Pesa receipt when enabled  */
/* -------------------------------------------------------------------------- */
const offlineReceipt: Handler = async ({ env, request, params }) => {
  assertSameOrigin(request, env);
  const me = await requireStaff(env, request);

  const setting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'offline'").first<{
    value: string;
  }>();
  if (setting?.value !== '1') {
    await audit(
      env,
      { type: 'staff', name: me.name },
      'order.offline.blocked',
      String(params.id ?? ''),
      '',
      clientIp(request),
    );
    throw forbidden(
      'Offline receipts are switched off. Ask the owner to turn them on in M-Pesa settings.',
    );
  }

  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ receipt?: string }>(request);
  const receipt = normalizeReceipt(body.receipt);
  const problem = receiptProblem(receipt);
  if (problem) throw badRequest(problem, { ['r-' + id]: problem });

  const order = await markPaid(env, id, {
    receipt,
    source: 'offline',
    actor: { type: 'staff', name: me.name },
    ip: clientIp(request),
  });
  return ok({ status: order.status, receipt: order.receipt }, { cacheSeconds: 0 });
};

group('/api/staff', [
  ['GET', '/board', board],
  ['GET', '/orders/:id', orderDetail],
  ['POST', '/orders/:id/status', setStatus],
  ['POST', '/orders/:id/advance', advance],
  ['POST', '/orders/:id/receipt', offlineReceipt],
]);
