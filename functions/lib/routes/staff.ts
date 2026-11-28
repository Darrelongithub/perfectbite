/**
 * /api/staff/* — kitchen, packing, and dispatch board.
 *
 * A staff session can see active tickets and move them through their permitted
 * stages. It can NEVER:
 *   • confirm a payment by hand unless the owner explicitly opened the manual
 *     M-Pesa fallback (`offline === '1'`),
 *   • dispatch an unpaid pack (3 → 4 requires status 3 + a locked receipt),
 *   • read revenue, products, coupons, leads, or manage other staff.
 */
import { ok, readJson, badRequest, forbidden, clientIp, assertSameOrigin } from '../http';
import { group, type Handler } from '../route';
import {
  advanceOrder,
  audit,
  markPaid,
  nextAction,
  normalizeReceipt,
  receiptProblem,
  ticketOrder,
  loadOrder,
  STATUS_HINTS,
  STATUS_LABELS,
} from '../orders';
import { enforce, clear, hit, LIMITS } from '../ratelimit';
import {
  COOKIE_STAFF,
  clearCookie,
  cookieOptions,
  hashPin,
  isDemo,
  issueSession,
  readSession,
  requireStaff,
  safeEqual,
  sessionCookie,
  staffFingerprint,
} from '../crypto';
import { normalizePhone } from '../catalog';
import type { OrderItemRow, OrderRow } from '../types';

/** Midnight in Africa/Nairobi (UTC+3), as unix ms. */
function startOfNairobiDay(now = Date.now()): number {
  const NAIROBI_OFFSET_MS = 3 * 3600 * 1000;
  const shifted = new Date(now + NAIROBI_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return shifted.getTime() - NAIROBI_OFFSET_MS;
}

/* -------------------------------------------------------------------------- */
/* GET /api/staff/session — is there a live session?                          */
/* -------------------------------------------------------------------------- */
const session: Handler = async ({ env, request }) => {
  const s = await readSession(env, COOKIE_STAFF, request);
  if (!s || s.k !== 'staff') return ok({ signedIn: false }, { cacheSeconds: 0 });
  const me = await requireStaff(env, request).catch(() => null);
  if (!me) return ok({ signedIn: false }, { cacheSeconds: 0 });
  return ok(
    { signedIn: true, staff: { id: me.staffId, name: me.name, role: me.role } },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/staff/roster — names only, for the sign-in dropdown               */
/* -------------------------------------------------------------------------- */
const DEMO_PINS: Record<string, string> = { s1: '1111', s2: '2222', s3: '3333' };

const roster: Handler = async ({ env }) => {
  const { results } = await env.DB.prepare(
    'SELECT id, name, role FROM staff WHERE active = 1 AND revoked = 0 ORDER BY name',
  ).all<{ id: string; name: string; role: string }>();
  const demo = isDemo(env);
  const staff = (results ?? []).map((s) =>
    demo && DEMO_PINS[s.id] ? { ...s, demoPin: DEMO_PINS[s.id] } : s,
  );
  return ok({ staff }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/login  { staffId, pin }                                    */
/* -------------------------------------------------------------------------- */
const login: Handler = async ({ env, request }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `staff-pin:${ip}`,
    LIMITS.staffPin.limit,
    LIMITS.staffPin.window,
    'Too many wrong PINs.',
  );

  const body = await readJson<{ staffId?: string; pin?: string }>(request);
  const staffId = String(body.staffId ?? '').trim();
  const pin = String(body.pin ?? '').trim();
  if (!staffId) throw badRequest('Choose your name.', { 's-who': 'Choose your name.' });
  if (!/^\d{4}$/.test(pin)) {
    throw badRequest('Enter your 4-digit PIN.', { 's-pin': 'Enter your 4-digit PIN.' });
  }

  const row = await env.DB.prepare(
    'SELECT id, name, role, pin_hash, pin_salt, active, revoked, session_epoch FROM staff WHERE id = ?',
  )
    .bind(staffId)
    .first<{
      id: string;
      name: string;
      role: string;
      pin_hash: string;
      pin_salt: string;
      active: number;
      revoked: number;
      session_epoch: number;
    }>();

  if (
    !row ||
    !row.active ||
    row.revoked ||
    !safeEqual(await hashPin(row.pin_salt, pin), row.pin_hash)
  ) {
    await audit(
      env,
      { type: 'system', name: 'system' },
      'auth.staff.failed',
      staffId.slice(0, 20),
      '',
      ip,
    );
    throw badRequest('Wrong PIN. Check with the owner.', {
      's-pin': 'Wrong PIN. Check with the owner.',
    });
  }

  const prior = await hit(env, `staff-pin:${ip}`, LIMITS.staffPin.limit, LIMITS.staffPin.window);
  if (prior.ok && prior.remaining >= LIMITS.staffPin.limit - 1) {
    await clear(env, `staff-pin:${ip}`);
  }
  await env.DB.prepare('UPDATE staff SET last_login = ? WHERE id = ?')
    .bind(Date.now(), row.id)
    .run();
  const token = await issueSession(env, {
    k: 'staff',
    id: row.id,
    name: row.name,
    role: row.role as never,
    fp: await staffFingerprint(row),
  });
  await audit(env, { type: 'staff', name: row.name }, 'auth.staff.signin', row.id, '', ip);
  return ok(
    { staff: { id: row.id, name: row.name, role: row.role } },
    {
      cacheSeconds: 0,
      headers: { 'set-cookie': sessionCookie('staff', token, cookieOptions(request, env)) },
    },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/logout                                                     */
/* -------------------------------------------------------------------------- */
const logout: Handler = async ({ env, request }) => {
  assertSameOrigin(request, env);
  const s = await readSession(env, COOKIE_STAFF, request);
  if (s?.k === 'staff') {
    await audit(env, { type: 'staff', name: s.name ?? 'Staff' }, 'auth.staff.signout');
  }
  return ok(
    { message: 'Signed out.' },
    { cacheSeconds: 0, headers: { 'set-cookie': clearCookie('staff', cookieOptions(request, env)) } },
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/staff/board?since=…                                               */
/* -------------------------------------------------------------------------- */
const board: Handler = async ({ env, request, url }) => {
  const me = await requireStaff(env, request);
  const since = Number(url.searchParams.get('since') ?? 0);
  const dayStart = startOfNairobiDay();

  const [openRes, deliveredRes, todayRes, offlineRow] = await Promise.all([
    env.DB.prepare(
      'SELECT * FROM orders WHERE status < 5 AND cancelled_at IS NULL ORDER BY created_at ASC LIMIT 120',
    ).all<OrderRow>(),
    env.DB.prepare(
      'SELECT * FROM orders WHERE status = 5 AND cancelled_at IS NULL ORDER BY delivered_at DESC LIMIT 12',
    ).all<OrderRow>(),
    env.DB.prepare(
      'SELECT COUNT(*) AS n FROM orders WHERE status = 5 AND delivered_at >= ? AND cancelled_at IS NULL',
    )
      .bind(dayStart)
      .first<{ n: number }>(),
    env.DB.prepare("SELECT value FROM settings WHERE key = 'offline'").first<{ value: string }>(),
  ]);

  const open = openRes.results ?? [];
  const delivered = deliveredRes.results ?? [];

  const ids = [...open, ...delivered].map((o) => o.id);
  const itemsByOrder = new Map<string, OrderItemRow[]>();
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    const { results: items } = await env.DB.prepare(
      `SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
    )
      .bind(...ids)
      .all<OrderItemRow>();
    for (const it of items ?? []) {
      const list = itemsByOrder.get(it.order_id) ?? [];
      list.push(it);
      itemsByOrder.set(it.order_id, list);
    }
  }

  const shape = (o: OrderRow) =>
    ticketOrder(o, itemsByOrder.get(o.id) ?? [], nextAction(o, me.role));

  return ok(
    {
      staff: { id: me.staffId, name: me.name, role: me.role },
      columns: [
        { key: 'new', label: 'New', statuses: [0] },
        { key: 'cooking', label: 'Cooking', statuses: [1] },
        { key: 'ready', label: 'Ready', statuses: [2, 3] },
        { key: 'out', label: 'Out for delivery', statuses: [4] },
      ],
      orders: open.map(shape),
      delivered: delivered.map(shape),
      deliveredToday: Number(todayRes?.n ?? 0),
      offlinePayments: offlineRow?.value === '1',
      serverTime: Date.now(),
      changed: open.filter((o) => o.updated_at > since).map((o) => o.id),
      statusLabels: STATUS_LABELS,
      statusHints: STATUS_HINTS,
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
    throw forbidden('Only M-Pesa or the owner can confirm a payment. Never a kitchen button.');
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
  return ok(
    {
      order: ticketOrder(order, details?.items ?? [], nextAction(order, me.role)),
      from,
      to,
      message: [STATUS_LABELS[to], STATUS_HINTS[to]].filter(Boolean).join(' · '),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* POST /api/staff/orders/:id/receipt   — OFFLINE fallback only               */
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
      'Offline receipts are switched off. Ask the owner to turn them on in Settings.',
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
  ['GET', '/session', session],
  ['GET', '/roster', roster],
  ['POST', '/login', login],
  ['POST', '/logout', logout],
  ['GET', '/board', board],
  ['POST', '/orders/:id/advance', advance],
  ['POST', '/orders/:id/receipt', offlineReceipt],
]);
