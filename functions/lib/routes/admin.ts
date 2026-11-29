/**
 * /api/admin/* — owner only. Every protected handler opens with requireOwner().
 *
 * Overview & stuck-order alerts, product CRUD + D1 media upload, stock & meat
 * toggles, area CRUD, percentage/fixed coupon CRUD with min-spend & expiry,
 * staff PIN/role CRUD/pause/revoke, seasonal campaign & ribbon switcher,
 * marketing pixels & attribution report, order search/filter/CSV/cancel/refund/notes,
 * leads filter/delete/CSV, searchable audit log, and operational JSON backup.
 */
import {
  ok,
  readJson,
  badRequest,
  forbidden,
  conflict,
  notFound,
  clientIp,
  assertSameOrigin,
} from '../http';
import { group, type Handler } from '../route';
import {
  advanceOrder,
  audit,
  cancelOrder,
  getOverdueSettings,
  loadOrder,
  markPaid,
  nextAction,
  overdueInfo,
  parseStaffStatus,
  recordOrderRefund,
  setOrderStatus,
  STAFF_STATUS_KEYS,
  STAFF_STATUS_LABELS,
  ticketOrder,
  STATUS_LABELS,
} from '../orders';
import { enforce, clear, hit, LIMITS } from '../ratelimit';
import {
  accountPasswordProblem,
  clearCookie,
  cookieOptions,
  ensureDefaultAdmin,
  getOwnerCredentialState,
  hasSessionSecret,
  isDemo,
  issueSession,
  makePin,
  ownerFingerprint,
  ownerPinProblem,
  randomToken,
  requireOwner,
  rotateOwnerPin,
  sessionCookie,
  setupOwnerPin,
  usernameProblem,
  verifyOwnerPin,
} from '../crypto';
import {
  listAreas,
  listProducts,
  meatAvailability,
  normalizePhone,
  setSetting,
  getSettings,
} from '../catalog';
import { isCampaign, CAMPAIGNS } from '../bootstrap';
import { initiatePaystackRefund, mpesaStatus, paystackMode, stkLive } from '../paystack';
import { landingsAsPaths, pingIndexNow } from '../render';
import { siteUrl } from '../seo';
import { pricingTokens } from '../../../src/pricing.js';
import type { CouponRow, Env, OrderRow, ProductRow } from '../types';

const money = (n: number) => n;

/** Midnight in Africa/Nairobi (UTC+3), as unix ms. */
function startOfNairobiDay(now = Date.now()): number {
  const NAIROBI_OFFSET_MS = 3 * 3600 * 1000;
  const shifted = new Date(now + NAIROBI_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return shifted.getTime() - NAIROBI_OFFSET_MS;
}

/** RFC-4180 CSV cell escaping + spreadsheet formula-injection guard. */
function csvCell(val: unknown): string {
  let s = String(val ?? '');
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/* -------------------------------------------------------------------------- */
/* Session, First-Time Setup & Owner PIN Rotation                             */
/* -------------------------------------------------------------------------- */
const session: Handler = async ({ env, request }) => {
  const cred = await getOwnerCredentialState(env);
  const me = await requireOwner(env, request).catch(() => null);
  return ok(
    {
      signedIn: Boolean(me),
      configured: cred.configured,
      sessionConfigured: hasSessionSecret(env),
      paystackLive: stkLive(env),
    },
    { cacheSeconds: 0 },
  );
};

const setup: Handler = async ({ env, request }) => {
  const cred = await getOwnerCredentialState(env);
  if (cred.configured) {
    throw forbidden('Owner PIN is already configured.');
  }
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `owner-pin:${ip}`,
    LIMITS.ownerPin.limit,
    LIMITS.ownerPin.window,
    'Too many attempts.',
  );

  const body = await readJson<{ pin?: string; confirmPin?: string }>(request);
  const pin = String(body.pin ?? '').trim();
  const prob = ownerPinProblem(pin);
  if (prob) throw badRequest(prob, { 'setup-pin': prob });
  if (body.confirmPin !== undefined && String(body.confirmPin).trim() !== pin) {
    throw badRequest('PINs do not match.', { 'setup-confirm': 'PINs do not match.' });
  }

  await setupOwnerPin(pin, env);
  const fp = await ownerFingerprint(env);
  const token = await issueSession(env, { k: 'owner', id: 'owner', name: 'Owner', fp });
  await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.setup', '', 'initial owner PIN set', ip);
  return ok(
    { configured: true, signedIn: true },
    {
      cacheSeconds: 0,
      headers: { 'set-cookie': sessionCookie('owner', token, cookieOptions(request, env)) },
    },
  );
};

const login: Handler = async ({ env, request }) => {
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `owner-pin:${ip}`,
    LIMITS.ownerPin.limit,
    LIMITS.ownerPin.window,
    'Too many wrong PINs.',
  );

  const cred = await getOwnerCredentialState(env);
  if (!cred.configured) {
    throw conflict('Create your owner PIN first to unlock the admin console.');
  }

  const body = await readJson<{ pin?: string }>(request);
  const pin = String(body.pin ?? '').trim();
  if (!pin) throw badRequest('Enter your PIN.', { 'o-pin': 'Enter your PIN.' });

  if (!(await verifyOwnerPin(pin, env))) {
    await audit(env, { type: 'system', name: 'system' }, 'auth.owner.failed', '', '', ip);
    throw badRequest('Wrong PIN.', { 'o-pin': 'Wrong PIN.' });
  }

  const prior = await hit(env, `owner-pin:${ip}`, LIMITS.ownerPin.limit, LIMITS.ownerPin.window);
  if (prior.ok && prior.remaining >= LIMITS.ownerPin.limit - 1) {
    await clear(env, `owner-pin:${ip}`);
  }
  const fp = await ownerFingerprint(env);
  const token = await issueSession(env, { k: 'owner', id: 'owner', name: 'Owner', fp });
  await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.signin', '', '', ip);
  return ok(
    { signedIn: true },
    {
      cacheSeconds: 0,
      headers: { 'set-cookie': sessionCookie('owner', token, cookieOptions(request, env)) },
    },
  );
};

const changePin: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const ip = clientIp(request);
  await enforce(
    env,
    `owner-pin:${ip}`,
    LIMITS.ownerPin.limit,
    LIMITS.ownerPin.window,
    'Too many PIN attempts.',
  );

  const body = await readJson<{ currentPin?: string; newPin?: string; confirmPin?: string }>(
    request,
  );
  const currentPin = String(body.currentPin ?? '').trim();
  const newPin = String(body.newPin ?? '').trim();
  if (!currentPin) {
    throw badRequest('Enter your current PIN.', { 'op-current': 'Enter your current PIN.' });
  }
  const prob = ownerPinProblem(newPin);
  if (prob) throw badRequest(prob, { 'op-new': prob });
  if (body.confirmPin !== undefined && String(body.confirmPin).trim() !== newPin) {
    throw badRequest('New PINs do not match.', { 'op-confirm': 'New PINs do not match.' });
  }
  if (currentPin === newPin) {
    throw badRequest('Choose a different PIN from your current one.', {
      'op-new': 'Must differ from current PIN.',
    });
  }

  const rotated = await rotateOwnerPin(currentPin, newPin, env);
  if (!rotated.ok) {
    await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.pin_failed', '', '', ip);
    throw badRequest('Current PIN is incorrect.', { 'op-current': 'Current PIN is incorrect.' });
  }

  const fp = await ownerFingerprint(env);
  const token = await issueSession(env, { k: 'owner', id: 'owner', name: 'Owner', fp });
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'auth.owner.pin_changed',
    '',
    'rotated owner PIN & invalidated prior sessions',
    ip,
  );
  return ok(
    { message: 'Owner PIN updated. Other signed-in devices have been signed out.' },
    {
      cacheSeconds: 0,
      headers: { 'set-cookie': sessionCookie('owner', token, cookieOptions(request, env)) },
    },
  );
};

const logout: Handler = async ({ env, request }) => {
  assertSameOrigin(request, env);
  const me = await requireOwner(env, request).catch(() => null);
  if (me) {
    await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.signout', '', '', clientIp(request));
  }
  return ok(
    { message: 'Signed out.' },
    { cacheSeconds: 0, headers: { 'set-cookie': clearCookie('owner', cookieOptions(request, env)) } },
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/admin/overview                                                    */
/* -------------------------------------------------------------------------- */
const overview: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const now = Date.now();
  const dayStart = startOfNairobiDay(now);
  const stuckCutoff = now - 45 * 60_000;

  const stats = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM orders WHERE created_at >= ? AND cancelled_at IS NULL) AS ordersToday,
       (SELECT COALESCE(SUM(total - COALESCE(refund_amount, 0)), 0) FROM orders WHERE paid_at >= ? AND cancelled_at IS NULL) AS revenueToday,
       (SELECT COUNT(*) FROM orders WHERE status < 5 AND cancelled_at IS NULL) AS openOrders,
       (SELECT COUNT(*) FROM orders WHERE status = 5 AND delivered_at >= ? AND cancelled_at IS NULL) AS deliveredToday,
       (SELECT COALESCE(AVG(ready_at - created_at), 0) FROM orders WHERE ready_at IS NOT NULL AND created_at >= ? AND cancelled_at IS NULL) AS avgToReady,
       (SELECT COUNT(*) FROM leads) AS leads,
       (SELECT COALESCE(SUM(total - COALESCE(refund_amount, 0)), 0) FROM orders WHERE paid_at >= ? AND cancelled_at IS NULL) AS revenueWeek`,
  )
    .bind(dayStart, dayStart, dayStart, dayStart, dayStart - 6 * 86400000)
    .first<{
      ordersToday: number;
      revenueToday: number;
      openOrders: number;
      deliveredToday: number;
      avgToReady: number;
      leads: number;
      revenueWeek: number;
    }>();

  const [estatesRes, flavoursRes, logRes, leadsRes, openRes, stuckRes, settings, productCount] =
    await Promise.all([
      env.DB.prepare(
        `SELECT area AS name, COUNT(*) AS count
           FROM orders WHERE cancelled_at IS NULL
          GROUP BY area ORDER BY count DESC LIMIT 5`,
      ).all<{ name: string; count: number }>(),
      env.DB.prepare(
        `SELECT oi.name, SUM(oi.qty) AS packs
           FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.cancelled_at IS NULL
          GROUP BY oi.name ORDER BY packs DESC LIMIT 5`,
      ).all<{ name: string; packs: number }>(),
      env.DB.prepare(
        'SELECT at, actor, action, subject, detail, ip FROM audit_log ORDER BY id DESC LIMIT 12',
      ).all<{ at: number; actor: string; action: string; subject: string; detail: string; ip: string }>(),
      env.DB.prepare(
        'SELECT id, phone, meat, created_at FROM leads ORDER BY id DESC LIMIT 25',
      ).all<{ id: number; phone: string; meat: string; created_at: number }>(),
      env.DB.prepare(
        `SELECT id, status, total, receipt, claimed_receipt AS claimedReceipt, customer_name AS customerName, area, created_at AS createdAt
           FROM orders WHERE status < 5 AND cancelled_at IS NULL
          ORDER BY created_at ASC LIMIT 12`,
      ).all(),
      env.DB.prepare(
        `SELECT id, status, total, area, customer_name AS customerName, created_at AS createdAt
           FROM orders
          WHERE status <= 2 AND cancelled_at IS NULL AND created_at <= ?
          ORDER BY created_at ASC LIMIT 20`,
      )
        .bind(stuckCutoff)
        .all(),
      getSettings(env),
      env.DB.prepare('SELECT COUNT(*) AS n FROM products').first<{ n: number }>(),
    ]);

  return ok(
    {
      stats: {
        ordersToday: stats?.ordersToday ?? 0,
        revenueToday: money(stats?.revenueToday ?? 0),
        revenueWeek: money(stats?.revenueWeek ?? 0),
        openOrders: stats?.openOrders ?? 0,
        deliveredToday: stats?.deliveredToday ?? 0,
        avgToReadyMin: Math.round((stats?.avgToReady ?? 0) / 60000),
        leads: stats?.leads ?? 0,
        products: productCount?.n ?? 0,
      },
      estates: estatesRes.results ?? [],
      flavours: flavoursRes.results ?? [],
      log: logRes.results ?? [],
      leads: leadsRes.results ?? [],
      openOrders: openRes.results ?? [],
      stuckOrders: stuckRes.results ?? [],
      campaign: isCampaign(settings.campaign) ? settings.campaign : 'standard',
      campaignHeadline: settings.campaign_headline ?? '',
      campaignRibbon: settings.campaign_ribbon ?? '',
      offline: settings.offline === '1',
      paystackLive: stkLive(env),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */
const productsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const [products, meats] = await Promise.all([listProducts(env), meatAvailability(env)]);
  return ok({ products, meats, meatOrder: Object.keys(meats) }, { cacheSeconds: 0 });
};

interface ProductInput {
  name?: string;
  short?: string;
  meat?: string;
  price?: number;
  description?: string;
  desc?: string;
  img?: string;
  stock?: boolean | number;
  tone?: string;
}

async function saveProduct(env: Env, id: string | null, input: ProductInput): Promise<ProductRow> {
  const existing = id
    ? await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>()
    : null;
  if (id && !existing) throw notFound('That product no longer exists.');

  const name = String(input.name ?? existing?.name ?? '').trim();
  const price = Number(input.price ?? existing?.price);
  if (!name) throw badRequest('Enter a name.', { ['pn-' + (id ?? 'new')]: 'Enter a name.' });
  if (!Number.isInteger(price) || price < 1 || price > 1_000_000) {
    throw badRequest('Enter a whole price above zero.', {
      ['pp-' + (id ?? 'new')]: 'Enter a whole price above zero.',
    });
  }
  const meats = await meatAvailability(env);
  const meat = String(input.meat ?? existing?.meat ?? 'Pork');
  if (!(meat in meats)) {
    throw badRequest('Unknown meat category.', { meat: 'Choose a meat category.' });
  }

  const shortLabel =
    input.short !== undefined && String(input.short).trim()
      ? String(input.short).trim().slice(0, 24)
      : existing?.short || (name.split(' ')[0] ?? name).slice(0, 24);
  const rawDesc = input.description !== undefined ? input.description : input.desc;
  const description =
    rawDesc !== undefined ? String(rawDesc).slice(0, 400) : existing?.description ?? '';
  const img =
    input.img !== undefined && String(input.img).trim()
      ? String(input.img).trim().slice(0, 200_000)
      : existing?.img || '/img/classic.jpg';
  const stock =
    input.stock !== undefined
      ? input.stock === false || input.stock === 0
        ? 0
        : 1
      : (existing?.stock ?? 1);
  const tone =
    input.tone !== undefined && /^#[0-9a-f]{3,8}$/i.test(String(input.tone).trim())
      ? String(input.tone).trim()
      : existing?.tone || '#5C1F1A';

  const now = Date.now();
  if (id && existing) {
    await env.DB.prepare(
      `UPDATE products
          SET name = ?, short = ?, meat = ?, price = ?, description = ?, img = ?, stock = ?, tone = ?, updated_at = ?
        WHERE id = ?`,
    )
      .bind(name.slice(0, 80), shortLabel, meat, price, description, img, stock, tone, now, id)
      .run();
  } else {
    const baseSlug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 24) || 'pack';
    let newId = baseSlug;
    const collision = await env.DB.prepare('SELECT id FROM products WHERE id = ?')
      .bind(newId)
      .first();
    if (collision) newId = `${baseSlug.slice(0, 18)}-${now.toString(36).slice(-4)}`;
    const pos = await env.DB.prepare(
      'SELECT COALESCE(MAX(position),0) + 1 AS next FROM products',
    ).first<{ next: number }>();
    await env.DB.prepare(
      `INSERT INTO products (id, name, short, meat, price, description, img, stock, tone, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        newId,
        name.slice(0, 80),
        shortLabel,
        meat,
        price,
        description,
        img,
        stock,
        tone,
        pos?.next ?? 1,
        now,
        now,
      )
      .run();
    id = newId;
  }
  const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?')
    .bind(id)
    .first<ProductRow>();
  if (!row) throw notFound('That product no longer exists.');
  return row;
}

const productSave: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const input = await readJson<ProductInput>(request);
  const id = params.id ?? null;
  const row = await saveProduct(env, id, input);
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    id ? 'product.updated' : 'product.created',
    row.id,
    row.name,
    clientIp(request),
  );
  void pingIndexNow(env, siteUrl(env, request), [
    '/',
    '/order',
    `/product/${row.id}`,
    ...landingsAsPaths(),
  ]);
  return ok({ product: row }, { cacheSeconds: 0 });
};

const productDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM products').first<{ n: number }>();
  if ((count?.n ?? 0) <= 1) throw badRequest('Keep at least one product on the menu.');
  const res = await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That product no longer exists.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'product.deleted', id, '', clientIp(request));
  void pingIndexNow(env, siteUrl(env, request), ['/', '/order', ...landingsAsPaths()]);
  return ok({ deleted: id }, { cacheSeconds: 0 });
};

const productStock: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '');
  const body = await readJson<{ stock?: boolean }>(request);
  const stock = body.stock === false ? 0 : 1;
  const res = await env.DB.prepare('UPDATE products SET stock = ?, updated_at = ? WHERE id = ?')
    .bind(stock, Date.now(), id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That product no longer exists.');
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'product.stock',
    id,
    stock ? 'in stock' : 'sold out today',
    clientIp(request),
  );
  void pingIndexNow(env, siteUrl(env, request), ['/', '/order', `/product/${id}`]);
  return ok({ id, stock: stock === 1 }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Media — owner photo upload stored in D1                                    */
/* -------------------------------------------------------------------------- */
const mediaUpload: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{ dataUrl?: string; productId?: string }>(request);
  const dataUrl = String(body.dataUrl ?? '');
  const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw badRequest('Upload a JPEG, PNG or WebP image.');
  const mime = m[1] as string;
  const b64 = m[2] as string;
  const binary = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (binary.length > 900_000) throw badRequest('That photo is too large. Keep it under 900 KB.');

  const id = randomToken(8);
  await env.DB.prepare('INSERT INTO media (id, mime, bytes, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, mime, binary, Date.now())
    .run();

  if (body.productId) {
    await env.DB.prepare('UPDATE products SET img = ?, media_id = ?, updated_at = ? WHERE id = ?')
      .bind(`/api/media/${id}`, id, Date.now(), String(body.productId))
      .run();
  }
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'media.upload',
    id,
    `${mime}, ${Math.round(binary.length / 1024)} KB`,
    clientIp(request),
  );
  return ok({ id, url: `/api/media/${id}` }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Meats / stock                                                              */
/* -------------------------------------------------------------------------- */
const meatToggle: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{ meat?: string; live?: boolean }>(request);
  const meat = String(body.meat ?? '');
  const live = body.live ? 1 : 0;
  const res = await env.DB.prepare('UPDATE meats SET live = ?, updated_at = ? WHERE name = ?')
    .bind(live, Date.now(), meat)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('Unknown meat category.');
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'meat.toggle',
    meat,
    live ? 'live' : 'coming soon',
    clientIp(request),
  );
  return ok({ meat, live: live === 1 }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Areas                                                                      */
/* -------------------------------------------------------------------------- */
const areasList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

const areaCreate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{ name?: string; fee?: number; kind?: string }>(request);
  const name = String(body.name ?? '').trim();
  const fee = Number(body.fee);
  if (!name) throw badRequest('Enter a new area name.', { 'na-name': 'Enter a new area name.' });
  if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
    throw badRequest('Enter a fee of zero or more.', { 'na-fee': 'Enter a fee of zero or more.' });
  }
  const exists = await env.DB.prepare('SELECT id FROM areas WHERE name = ? COLLATE NOCASE')
    .bind(name)
    .first();
  if (exists) {
    throw badRequest('That area already exists.', { 'na-name': 'That area already exists.' });
  }
  const pos = await env.DB.prepare(
    'SELECT COALESCE(MAX(position),0) + 1 AS next FROM areas',
  ).first<{ next: number }>();
  await env.DB.prepare(
    'INSERT INTO areas (name, fee, kind, position, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)',
  )
    .bind(
      name.slice(0, 60),
      fee,
      body.kind === 'pickup' ? 'pickup' : 'rider',
      pos?.next ?? 1,
      Date.now(),
    )
    .run();
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'area.created',
    name,
    `${fee} KSh`,
    clientIp(request),
  );
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

const areaUpdate: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  const existing = await env.DB.prepare('SELECT * FROM areas WHERE id = ?')
    .bind(id)
    .first<{ id: number; name: string; fee: number; kind: string; active: number }>();
  if (!existing) throw notFound('That area no longer exists.');

  const body = await readJson<{
    fee?: number;
    name?: string;
    kind?: string;
    active?: boolean;
  }>(request);

  const fee = body.fee !== undefined ? Number(body.fee) : existing.fee;
  if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
    throw badRequest('Enter a fee of zero or more.', {
      ['af-' + id]: 'Enter a fee of zero or more.',
    });
  }
  const name =
    body.name !== undefined ? String(body.name).trim().slice(0, 60) : existing.name;
  if (!name) throw badRequest('Area name cannot be empty.');
  const kind =
    body.kind !== undefined
      ? body.kind === 'pickup'
        ? 'pickup'
        : 'rider'
      : existing.kind;
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;

  await env.DB.prepare(
    'UPDATE areas SET name = ?, fee = ?, kind = ?, active = ?, updated_at = ? WHERE id = ?',
  )
    .bind(name, fee, kind, active, Date.now(), id)
    .run();
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'area.updated',
    name,
    `${fee} KSh, ${active ? 'active' : 'paused'}`,
    clientIp(request),
  );
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

const areaDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM areas').first<{ n: number }>();
  if ((count?.n ?? 0) <= 1) throw badRequest('Keep at least one delivery area.');
  const res = await env.DB.prepare('DELETE FROM areas WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That area no longer exists.');
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'area.deleted',
    String(id),
    '',
    clientIp(request),
  );
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Coupons                                                                    */
/* -------------------------------------------------------------------------- */
const couponsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    `SELECT id, code, kind, pct, amount, min_spend AS minSpend, expires_at AS expiresAt,
            active, max_uses AS maxUses, uses, created_at AS createdAt
       FROM coupons
      ORDER BY active DESC, code`,
  ).all();
  return ok({ coupons: results ?? [] }, { cacheSeconds: 0 });
};

function parseExpiresAt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  const s = String(raw).trim();
  if (!s) return null;
  // Date-only strings ('2026-12-31') expire at end of day in Nairobi (23:59:59 EAT)
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(s)
    ? Date.parse(`${s}T23:59:59+03:00`)
    : Date.parse(s);
  if (!Number.isFinite(parsed)) {
    throw badRequest('Invalid expiry date.', { 'nc-exp': 'Enter a valid date.' });
  }
  return parsed;
}

const couponCreate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{
    code?: string;
    kind?: 'pct' | 'fixed';
    pct?: number;
    amount?: number;
    minSpend?: number;
    expiresAt?: string | number | null;
    maxUses?: number | null;
  }>(request);

  const code = String(body.code ?? '')
    .trim()
    .toUpperCase();
  if (!/^[A-Z0-9_-]{3,20}$/.test(code)) {
    throw badRequest('Use 3 to 20 letters, numbers, or hyphens.', {
      'nc-code': 'Use 3 to 20 letters, numbers, or hyphens.',
    });
  }

  const kind: 'pct' | 'fixed' = body.kind === 'fixed' ? 'fixed' : 'pct';
  let pct = 0;
  let amount = 0;
  if (kind === 'fixed') {
    amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount < 10 || amount > 100_000) {
      throw badRequest('Enter a fixed KSh discount of at least 10.', {
        'nc-pct': 'Enter KSh 10 or more.',
      });
    }
  } else {
    pct = Number(body.pct);
    if (!Number.isInteger(pct) || pct < 1 || pct > 90) {
      throw badRequest('Enter a percentage from 1 to 90.', {
        'nc-pct': 'Enter 1 to 90%.',
      });
    }
  }

  const minSpend = body.minSpend !== undefined && body.minSpend !== null && String(body.minSpend) !== ''
    ? Number(body.minSpend)
    : 0;
  if (!Number.isInteger(minSpend) || minSpend < 0 || minSpend > 1_000_000) {
    throw badRequest('Minimum spend must be zero or a whole KSh amount.', {
      'nc-min': 'Enter 0 or a whole KSh amount.',
    });
  }

  const maxUses =
    body.maxUses !== undefined && body.maxUses !== null && String(body.maxUses) !== ''
      ? Number(body.maxUses)
      : null;
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
    throw badRequest('Max uses must be at least 1, or leave blank for unlimited.', {
      'nc-max': 'Enter a whole number ≥ 1.',
    });
  }

  const expiresAt = parseExpiresAt(body.expiresAt);

  const exists = await env.DB.prepare('SELECT id FROM coupons WHERE code = ? COLLATE NOCASE')
    .bind(code)
    .first();
  if (exists) {
    throw badRequest('That code already exists.', { 'nc-code': 'That code already exists.' });
  }

  await env.DB.prepare(
    `INSERT INTO coupons (code, kind, pct, amount, min_spend, expires_at, active, max_uses, uses, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?)`,
  )
    .bind(code, kind, pct, amount, minSpend, expiresAt, maxUses, Date.now())
    .run();

  const summary = kind === 'fixed' ? `KSh ${amount} off` : `${pct}% off`;
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'coupon.created',
    code,
    `${summary}${minSpend ? `, min KSh ${minSpend}` : ''}`,
    clientIp(request),
  );
  return ok({ message: 'Coupon created.' }, { cacheSeconds: 0 });
};

const couponUpdate: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  const existing = await env.DB.prepare('SELECT * FROM coupons WHERE id = ?')
    .bind(id)
    .first<CouponRow>();
  if (!existing) throw notFound('That coupon no longer exists.');

  const body = await readJson<{
    active?: boolean;
    pct?: number;
    amount?: number;
    minSpend?: number;
    maxUses?: number | null;
    expiresAt?: string | number | null;
  }>(request);

  const active = typeof body.active === 'boolean' ? (body.active ? 1 : 0) : existing.active;
  const pct = body.pct !== undefined ? Number(body.pct) : existing.pct;
  const amount = body.amount !== undefined ? Number(body.amount) : existing.amount;
  const minSpend = body.minSpend !== undefined ? Number(body.minSpend) : existing.min_spend;
  const maxUses =
    body.maxUses !== undefined
      ? body.maxUses === null || String(body.maxUses) === ''
        ? null
        : Number(body.maxUses)
      : existing.max_uses;
  const expiresAt =
    body.expiresAt !== undefined ? parseExpiresAt(body.expiresAt) : existing.expires_at;

  if (existing.kind === 'pct' && (pct < 1 || pct > 90 || !Number.isInteger(pct))) {
    throw badRequest('Enter a percentage from 1 to 90.');
  }
  if (existing.kind === 'fixed' && (amount < 10 || !Number.isInteger(amount))) {
    throw badRequest('Enter a fixed KSh discount of at least 10.');
  }
  if (!Number.isInteger(minSpend) || minSpend < 0) {
    throw badRequest('Invalid minimum spend.');
  }

  await env.DB.prepare(
    `UPDATE coupons
        SET active = ?, pct = ?, amount = ?, min_spend = ?, max_uses = ?, expires_at = ?
      WHERE id = ?`,
  )
    .bind(active, pct, amount, minSpend, maxUses, expiresAt, id)
    .run();

  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'coupon.updated',
    existing.code,
    active ? 'active' : 'paused',
    clientIp(request),
  );
  return ok({}, { cacheSeconds: 0 });
};

const couponDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  const res = await env.DB.prepare('DELETE FROM coupons WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That coupon no longer exists.');
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'coupon.deleted',
    String(id),
    '',
    clientIp(request),
  );
  return ok({}, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Owner & Staff accounts (migration 0007)                                    */
/* -------------------------------------------------------------------------- */
const ACCOUNT_COLS = `id, name, role, username, account_role AS accountRole, active, revoked,
  last_login AS lastLogin, created_at AS createdAt, session_epoch AS sessionEpoch`;

const staffList: Handler = async ({ env, request }) => {
  const me = await requireOwner(env, request);
  await ensureDefaultAdmin(env);
  const { results } = await env.DB.prepare(
    `SELECT ${ACCOUNT_COLS} FROM staff
      ORDER BY CASE WHEN account_role = 'admin' THEN 0 ELSE 1 END, created_at`,
  ).all<Record<string, unknown>>();
  const staff = (results ?? []).map((r) => ({
    ...r,
    accountRole: String(r.accountRole ?? 'staff') === 'admin' ? 'admin' : 'staff',
    isSelf: Boolean(me.accountId) && String(r.id) === me.accountId,
  }));
  return ok({ staff }, { cacheSeconds: 0 });
};

async function usernameTaken(env: Env, username: string, exceptId: string | null): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT id FROM staff WHERE username = ? COLLATE NOCASE LIMIT 1',
  )
    .bind(username)
    .first<{ id: string }>();
  if (!row) return false;
  return exceptId ? row.id !== exceptId : true;
}

async function activeAdminCount(env: Env, exceptId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM staff
      WHERE account_role = 'admin' AND active = 1 AND revoked = 0 AND id <> ?`,
  )
    .bind(exceptId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

const staffCreate: Handler = async ({ env, request }) => {
  const me = await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{
    name?: string;
    username?: string;
    password?: string;
    pin?: string;
    accountRole?: string;
    role?: string;
  }>(request);

  const name = String(body.name ?? '').trim().slice(0, 60);
  let username = String(body.username ?? '').trim().toLowerCase();
  const password = String(body.password ?? body.pin ?? '').trim();
  const accountRole = String(body.accountRole ?? 'staff').toLowerCase() === 'admin' ? 'admin' : 'staff';
  const legacyRoles = ['Kitchen', 'Packing', 'Dispatch', 'Staff', 'Admin'];
  const role =
    accountRole === 'admin'
      ? 'Admin'
      : legacyRoles.includes(String(body.role))
        ? String(body.role)
        : 'Staff';

  if (!name) throw badRequest('Enter the person’s name.', { 'ns-name': 'Enter a name.' });
  if (!username) {
    // Older clients only sent a name: derive a readable username from it.
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'staff';
    username = base.length >= 3 ? base : `${base}-staff`;
    let candidate = username;
    for (let n = 2; (await usernameTaken(env, candidate, null)) && n < 100; n += 1) {
      candidate = `${username}-${n}`.slice(0, 32);
    }
    username = candidate;
  }
  const uProb = usernameProblem(username);
  if (uProb) throw badRequest(uProb, { 'ns-username': uProb });
  const pProb = accountPasswordProblem(password);
  if (pProb) throw badRequest(pProb, { 'ns-password': pProb });
  if (await usernameTaken(env, username, null)) {
    throw badRequest('That username is already in use.', {
      'ns-username': 'That username is already in use.',
    });
  }

  const { hash, salt } = await makePin(password);
  const id = 's' + Date.now().toString(36) + randomToken(2);
  try {
    await env.DB.prepare(
      `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, 1)`,
    )
      .bind(id, name, role, username, accountRole, hash, salt, Date.now())
      .run();
  } catch {
    // Pre-0007 schema fallback: legacy CHECK on role only allows kitchen roles.
    await env.DB.prepare(
      `INSERT INTO staff (id, name, role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
       VALUES (?, ?, 'Kitchen', ?, ?, 1, 0, ?, 1)`,
    )
      .bind(id, name, hash, salt, Date.now())
      .run();
  }

  await audit(
    env,
    { type: 'owner', name: me.name },
    accountRole === 'admin' ? 'account.admin.created' : 'staff.created',
    id,
    `${name} (${username}, ${accountRole})`,
    clientIp(request),
  );
  return ok(
    { message: `${accountRole === 'admin' ? 'Administrator' : 'Staff'} account created.`, id, username },
    { cacheSeconds: 0 },
  );
};

const staffUpdate: Handler = async ({ env, request, params }) => {
  const me = await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '');
  const existing = await env.DB.prepare(
    'SELECT id, name, role, username, account_role AS accountRole, active, revoked FROM staff WHERE id = ?',
  )
    .bind(id)
    .first<{
      id: string;
      name: string;
      role: string;
      username: string | null;
      accountRole: string;
      active: number;
      revoked: number;
    }>();
  if (!existing) throw notFound('That account no longer exists.');

  const body = await readJson<{
    active?: boolean;
    password?: string;
    pin?: string;
    name?: string;
    role?: string;
    username?: string;
    accountRole?: string;
  }>(request);

  const isSelf = Boolean(me.accountId) && me.accountId === id;
  const targetWasAdmin = existing.accountRole === 'admin';
  const newAccountRole =
    body.accountRole === undefined
      ? existing.accountRole
      : String(body.accountRole).toLowerCase() === 'admin'
        ? 'admin'
        : 'staff';

  if (isSelf && (body.active === false || newAccountRole !== 'admin')) {
    throw badRequest('You cannot disable or demote the account you are signed in with.');
  }
  if (targetWasAdmin && newAccountRole !== 'admin' && (await activeAdminCount(env, id)) === 0) {
    throw badRequest('Keep at least one active administrator.');
  }

  const changed: string[] = [];

  if (body.active !== undefined) {
    await env.DB.prepare(
      'UPDATE staff SET active = ?, revoked = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    )
      .bind(body.active ? 1 : 0, body.active ? 0 : existing.revoked, id)
      .run();
    changed.push(body.active ? 'enabled' : 'disabled');
  }

  const passwordRaw = body.password ?? body.pin;
  if (passwordRaw !== undefined && String(passwordRaw).trim() !== '') {
    const password = String(passwordRaw).trim();
    const pProb = accountPasswordProblem(password);
    if (pProb) throw badRequest(pProb, { 'ns-password': pProb });
    const { hash, salt } = await makePin(password);
    await env.DB.prepare(
      'UPDATE staff SET pin_hash = ?, pin_salt = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    )
      .bind(hash, salt, id)
      .run();
    changed.push('password reset');
  }

  if (body.name !== undefined) {
    const name = String(body.name).trim().slice(0, 60);
    if (!name) throw badRequest('Enter a name.');
    await env.DB.prepare('UPDATE staff SET name = ?, session_epoch = session_epoch + 1 WHERE id = ?')
      .bind(name, id)
      .run();
    changed.push('name');
  }

  if (body.username !== undefined) {
    const username = String(body.username).trim().toLowerCase();
    const uProb = usernameProblem(username);
    if (uProb) throw badRequest(uProb, { 'ns-username': uProb });
    if (await usernameTaken(env, username, id)) {
      throw badRequest('That username is already in use.', {
        'ns-username': 'That username is already in use.',
      });
    }
    await env.DB.prepare(
      'UPDATE staff SET username = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    )
      .bind(username, id)
      .run();
    changed.push('username');
  }

  if (body.accountRole !== undefined && newAccountRole !== existing.accountRole) {
    const role = newAccountRole === 'admin' ? 'Admin' : 'Staff';
    await env.DB.prepare(
      'UPDATE staff SET account_role = ?, role = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    )
      .bind(newAccountRole, role, id)
      .run();
    changed.push(`role → ${newAccountRole}`);
  } else if (body.role !== undefined && newAccountRole === 'staff') {
    const role = ['Kitchen', 'Packing', 'Dispatch', 'Staff'].includes(String(body.role))
      ? String(body.role)
      : 'Staff';
    await env.DB.prepare(
      'UPDATE staff SET role = ?, session_epoch = session_epoch + 1 WHERE id = ?',
    )
      .bind(role, id)
      .run();
    changed.push(`role → ${role}`);
  }

  if (!changed.length) throw badRequest('Nothing to update.');

  await audit(
    env,
    { type: 'owner', name: me.name },
    'account.updated',
    id,
    `${existing.name}: ${changed.join(', ')}`,
    clientIp(request),
  );
  return ok({ message: 'Account saved.', changed }, { cacheSeconds: 0 });
};

const staffRevoke: Handler = async ({ env, request, params }) => {
  const me = await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '');
  if (me.accountId && me.accountId === id) {
    throw badRequest('You cannot delete the account you are signed in with.');
  }
  const existing = await env.DB.prepare(
    'SELECT name, account_role AS accountRole FROM staff WHERE id = ?',
  )
    .bind(id)
    .first<{ name: string; accountRole: string }>();
  if (!existing) throw notFound('That account no longer exists.');
  if (existing.accountRole === 'admin' && (await activeAdminCount(env, id)) === 0) {
    throw badRequest('Keep at least one active administrator.');
  }
  await env.DB.prepare(
    'UPDATE staff SET revoked = 1, active = 0, session_epoch = session_epoch + 1 WHERE id = ?',
  )
    .bind(id)
    .run();
  await audit(
    env,
    { type: 'owner', name: me.name },
    'account.revoked',
    id,
    existing.name,
    clientIp(request),
  );
  return ok({ message: 'Account deleted. Any open session ended immediately.' }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Settings: campaign, offline, contact, M-Pesa fallback, videos, pixels      */
/* -------------------------------------------------------------------------- */
const settingsGet: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const [settings, ownerCred, overdue] = await Promise.all([
    getSettings(env),
    getOwnerCredentialState(env),
    getOverdueSettings(env),
  ]);
  const base = siteUrl(env, request);
  const mpesa = mpesaStatus(env, settings);

  return ok(
    {
      campaign: isCampaign(settings.campaign) ? settings.campaign : 'standard',
      campaigns: CAMPAIGNS,
      campaignHeadline: settings.campaign_headline ?? '',
      campaignRibbon: settings.campaign_ribbon ?? '',
      offline: settings.offline === '1',
      whatsapp: settings.whatsapp ?? '',
      phone: settings.phone ?? '',
      supportPhone: settings.support_phone ?? '',
      deliveryNote: settings.delivery_note ?? 'Same-day across Nairobi · order before 5 pm',
      mpesaTill: settings.mpesa_till ?? '',
      mpesaPaybill: settings.mpesa_paybill ?? '',
      mpesaAccount: settings.mpesa_account ?? '',
      mpesa,
      mpesaInstructions: settings.mpesa_instructions ?? '',
      paystackPublicKey: settings.paystack_public_key ?? '',
      expectedMinutes: overdue.expectedMinutes,
      overdueMinutes: overdue.overdueMinutes,
      videos: {
        grill: settings['videos.grill'] ?? '',
        pan: settings['videos.pan'] ?? '',
        bake: settings['videos.bake'] ?? '',
      },
      ga4Id: settings.ga4_id ?? '',
      metaPixelId: settings.meta_pixel_id ?? '',
      tiktokPixelId: settings.tiktok_pixel_id ?? '',
      googleReviewUrl: settings.google_maps_review_url ?? '',
      shareText: settings.whatsapp_share_text ?? '',
      paystackLive: stkLive(env),
      demoMode: isDemo(env),
      setup: {
        environment: env.ENVIRONMENT || 'production',
        sessionSecretConfigured: hasSessionSecret(env),
        ownerPinSource: ownerCred.source,
        paystackConfigured: stkLive(env),
        paystackMode: paystackMode(env),
        webhookUrl: `${base}/api/webhooks/paystack`,
        siteUrl: base,
        siteUrlConfigured: Boolean((env.SITE_URL ?? '').trim()),
        indexNowConfigured: Boolean((env.INDEXNOW_KEY ?? '').trim()),
      },
    },
    { cacheSeconds: 0 },
  );
};

const settingsUpdate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<{
    campaign?: string;
    campaignHeadline?: string;
    campaignRibbon?: string;
    offline?: boolean;
    whatsapp?: string;
    phone?: string;
    supportPhone?: string;
    deliveryNote?: string;
    mpesaTill?: string;
    mpesaPaybill?: string;
    mpesaAccount?: string;
    mpesaInstructions?: string;
    paystackPublicKey?: string;
    expectedMinutes?: number;
    overdueMinutes?: number;
    videos?: Record<string, string>;
    ga4Id?: string;
    metaPixelId?: string;
    tiktokPixelId?: string;
    googleReviewUrl?: string;
    shareText?: string;
  }>(request);

  const changed: string[] = [];

  if (body.campaign !== undefined) {
    if (!isCampaign(body.campaign)) {
      throw badRequest('Unknown campaign.', {
        campaign: 'Choose standard, christmas or easter.',
      });
    }
    await setSetting(env, 'campaign', body.campaign, 1);
    changed.push('campaign=' + body.campaign);
  }
  if (body.campaignHeadline !== undefined) {
    await setSetting(env, 'campaign_headline', String(body.campaignHeadline).slice(0, 160), 1);
    changed.push('campaign_headline');
  }
  if (body.campaignRibbon !== undefined) {
    await setSetting(env, 'campaign_ribbon', String(body.campaignRibbon).slice(0, 160), 1);
    changed.push('campaign_ribbon');
  }
  if (body.offline !== undefined) {
    await setSetting(env, 'offline', body.offline ? '1' : '0', 0);
    changed.push('offline=' + (body.offline ? '1' : '0'));
  }
  if (body.deliveryNote !== undefined) {
    await setSetting(env, 'delivery_note', String(body.deliveryNote).trim().slice(0, 180), 1);
    changed.push('delivery_note');
  }
  if (body.shareText !== undefined) {
    await setSetting(env, 'whatsapp_share_text', String(body.shareText).trim().slice(0, 280), 1);
    changed.push('whatsapp_share_text');
  }
  if (body.mpesaTill !== undefined) {
    const v = String(body.mpesaTill).trim().slice(0, 24);
    if (v && !/^[0-9\s-]{4,20}$/.test(v)) {
      throw badRequest('Enter a numeric M-Pesa Till number, or leave blank.', {
        'k-till': 'Digits only (e.g. 5432100).',
      });
    }
    await setSetting(env, 'mpesa_till', v.replace(/\s+/g, ''), 1);
    changed.push('mpesa_till');
  }
  if (body.mpesaPaybill !== undefined) {
    const v = String(body.mpesaPaybill).trim().slice(0, 24);
    if (v && !/^[0-9\s-]{4,20}$/.test(v)) {
      throw badRequest('Enter a numeric Paybill number, or leave blank.', {
        'k-paybill': 'Digits only (e.g. 247247).',
      });
    }
    await setSetting(env, 'mpesa_paybill', v.replace(/\s+/g, ''), 1);
    changed.push('mpesa_paybill');
  }
  if (body.mpesaAccount !== undefined) {
    await setSetting(env, 'mpesa_account', String(body.mpesaAccount).trim().slice(0, 40), 1);
    changed.push('mpesa_account');
  }
  if (body.mpesaInstructions !== undefined) {
    await setSetting(
      env,
      'mpesa_instructions',
      String(body.mpesaInstructions).trim().slice(0, 400),
      1,
    );
    changed.push('mpesa_instructions');
  }
  if (body.paystackPublicKey !== undefined) {
    const v = String(body.paystackPublicKey).trim().slice(0, 120);
    if (v && !/^pk_(test|live)_[A-Za-z0-9]+$/.test(v)) {
      throw badRequest('A Paystack public key starts with pk_test_ or pk_live_.', {
        'k-pk': 'Looks like pk_live_… or pk_test_…',
      });
    }
    await setSetting(env, 'paystack_public_key', v, 1);
    changed.push('paystack_public_key');
  }
  for (const [field, key] of [
    ['expectedMinutes', 'expected_minutes'],
    ['overdueMinutes', 'overdue_minutes'],
  ] as const) {
    const raw = body[field];
    if (raw === undefined) continue;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 15 || n > 1440) {
      throw badRequest('Choose between 15 and 1440 minutes.', {
        ['k-' + field]: 'Between 15 and 1440 minutes.',
      });
    }
    await setSetting(env, key, String(n), 1);
    changed.push(key);
  }

  for (const key of ['whatsapp', 'phone'] as const) {
    if (body[key] === undefined) continue;
    const raw = String(body[key]).trim();
    if (raw && !normalizePhone(raw)) {
      throw badRequest('Enter a Kenyan number, or leave it empty.', {
        ['k-' + key]: 'Enter a Kenyan number.',
      });
    }
    await setSetting(env, key, raw ? (normalizePhone(raw) as string) : '', 1);
    changed.push(key);
  }
  if (body.supportPhone !== undefined) {
    const raw = String(body.supportPhone).trim();
    if (raw && !normalizePhone(raw)) {
      throw badRequest('Enter a Kenyan number for Get Help, or leave it empty.', {
        'k-support-phone': 'Enter a Kenyan number like 07XX XXX XXX.',
      });
    }
    await setSetting(env, 'support_phone', raw ? (normalizePhone(raw) as string) : '', 1);
    changed.push('support_phone');
  }
  if (body.videos) {
    for (const key of ['grill', 'pan', 'bake'] as const) {
      if (body.videos[key] === undefined) continue;
      const url = String(body.videos[key]).trim();
      if (url && !/^https:\/\/\S+$/i.test(url)) {
        throw badRequest('Paste a full link starting with https://', {
          ['v-' + key]: 'Paste a full link starting with https://',
        });
      }
      await setSetting(env, 'videos.' + key, url, 1);
      changed.push('videos.' + key);
    }
  }

  const pixelFields: [keyof typeof body, string, RegExp, string][] = [
    ['ga4Id', 'ga4_id', /^G-[A-Z0-9]{4,20}$/i, 'Looks like G-XXXXXXXXXX.'],
    [
      'metaPixelId',
      'meta_pixel_id',
      /^\d{6,20}$/,
      'That is the numeric ID from Meta Events Manager.',
    ],
    [
      'tiktokPixelId',
      'tiktok_pixel_id',
      /^[A-Z0-9]{8,32}$/i,
      'Paste the pixel ID from TikTok Events Manager.',
    ],
    [
      'googleReviewUrl',
      'google_maps_review_url',
      /^https:\/\/\S+$/i,
      'Paste the full https:// link to your Google review page.',
    ],
  ];
  for (const [field, setting, pattern, hint] of pixelFields) {
    const raw = body[field];
    if (raw === undefined) continue;
    let value = String(raw).trim();
    if (setting === 'tiktok_pixel_id') value = value.replace(/^ID[:\s]*/i, '');
    if (value && !pattern.test(value)) throw badRequest(hint, { ['m-' + setting]: hint });
    await setSetting(env, setting, value, 1);
    changed.push(setting);
  }

  if (!changed.length) throw badRequest('Nothing to update.');

  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'settings.updated',
    changed.join(', ').slice(0, 80),
    '',
    clientIp(request),
  );

  if (changed.some((c) => c.startsWith('campaign'))) {
    void pingIndexNow(env, siteUrl(env, request), ['/', ...landingsAsPaths()]);
  }

  return ok({ changed }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Orders: search, filter, sort, pagination, details, CSV, cancel, refund     */
/* -------------------------------------------------------------------------- */
function buildOrderFilter(url: URL): { where: string; binds: unknown[]; orderBy: string } {
  const clauses: string[] = [];
  const binds: unknown[] = [];

  const status = (url.searchParams.get('status') ?? '').trim();
  if (/^[0-5]$/.test(status)) {
    clauses.push('status = ? AND cancelled_at IS NULL');
    binds.push(Number(status));
  } else if (status === 'cancelled') {
    clauses.push('cancelled_at IS NOT NULL');
  } else if (status === 'refunded') {
    clauses.push('refunded_at IS NOT NULL');
  } else if (status === 'open') {
    clauses.push('status < 5 AND cancelled_at IS NULL');
  } else if (status === 'overdue') {
    clauses.push(
      'status < 5 AND cancelled_at IS NULL AND COALESCE(expected_at, created_at + 90 * 60000) < ?',
    );
    binds.push(Date.now());
  }

  const q = (url.searchParams.get('q') ?? '').trim();
  if (q) {
    const like = `%${q.slice(0, 60)}%`;
    clauses.push(
      '(id LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR area LIKE ? OR COALESCE(receipt, \'\') LIKE ? OR COALESCE(claimed_receipt, \'\') LIKE ?)',
    );
    binds.push(like, like, like, like, like, like);
  }

  const sort = url.searchParams.get('sort') ?? 'newest';
  const orderBy =
    sort === 'oldest'
      ? 'created_at ASC'
      : sort === 'total_desc'
        ? 'total DESC, created_at DESC'
        : sort === 'total_asc'
          ? 'total ASC, created_at DESC'
          : 'created_at DESC';

  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    binds,
    orderBy,
  };
}

const ordersList: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const offset = (page - 1) * limit;
  const { where, binds, orderBy } = buildOrderFilter(url);

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);

  const { results } = await env.DB.prepare(
    `SELECT * FROM orders ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all<OrderRow>();

  const orders = results ?? [];
  const summaryByOrder = new Map<string, string>();
  const grouped = new Map<string, string[]>();
  // D1 caps bound parameters per statement (100): chunk the page's order ids.
  for (let i = 0; i < orders.length; i += 80) {
    const chunk = orders.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(',');
    const { results: items } = await env.DB.prepare(
      `SELECT order_id, name, qty FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id`,
    )
      .bind(...chunk.map((o) => o.id))
      .all<{ order_id: string; name: string; qty: number }>();
    for (const it of items ?? []) {
      const list = grouped.get(it.order_id) ?? [];
      list.push(`${it.qty}× ${it.name}`);
      grouped.set(it.order_id, list);
    }
  }
  for (const [oid, parts] of grouped) summaryByOrder.set(oid, parts.join(', '));

  const overdueSettings = await getOverdueSettings(env);
  const now = Date.now();

  return ok(
    {
      orders: orders.map((o) => {
        const overdue = overdueInfo(o, overdueSettings, now);
        return {
          ...o,
          itemsSummary: summaryByOrder.get(o.id) ?? '',
          statusKey: o.cancelled_at ? 'cancelled' : (STAFF_STATUS_KEYS[o.status] ?? 'pending'),
          statusLabel: o.cancelled_at
            ? 'Cancelled'
            : (STAFF_STATUS_LABELS[o.status] ?? String(o.status)),
          overdue: overdue.overdue,
          expectedAt: overdue.expectedAt,
          ageMinutes: overdue.ageMinutes,
          minutesOverdue: overdue.minutesOverdue,
        };
      }),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
      limit,
      statusLabels: STATUS_LABELS,
      staffStatusLabels: STAFF_STATUS_LABELS,
      overdueMinutes: overdueSettings.overdueMinutes,
      expectedMinutes: overdueSettings.expectedMinutes,
    },
    { cacheSeconds: 0 },
  );
};

const ordersExport: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const { where, binds, orderBy } = buildOrderFilter(url);
  const { results } = await env.DB.prepare(
    `SELECT * FROM orders ${where} ORDER BY ${orderBy} LIMIT 5000`,
  )
    .bind(...binds)
    .all<OrderRow>();

  const header = [
    'order_id',
    'status',
    'customer_name',
    'customer_phone',
    'area',
    'street',
    'landmark',
    'subtotal_ksh',
    'discount_ksh',
    'delivery_fee_ksh',
    'total_ksh',
    'coupon',
    'payment_method',
    'receipt',
    'refund_amount_ksh',
    'utm_source',
    'utm_campaign',
    'created_at',
    'paid_at',
    'delivered_at',
  ];
  const rows = [header.join(',')];
  for (const o of results ?? []) {
    const statusText = o.cancelled_at ? 'Cancelled' : STATUS_LABELS[o.status] ?? String(o.status);
    rows.push(
      [
        o.id,
        statusText,
        o.customer_name,
        o.customer_phone,
        o.area,
        o.street,
        o.landmark,
        o.subtotal,
        o.discount,
        o.fee,
        o.total,
        o.coupon_code ?? '',
        o.payment_method ?? '',
        o.receipt ?? '',
        o.refund_amount ?? 0,
        o.utm_source ?? '',
        o.utm_campaign ?? '',
        new Date(o.created_at).toISOString(),
        o.paid_at ? new Date(o.paid_at).toISOString() : '',
        o.delivered_at ? new Date(o.delivered_at).toISOString() : '',
      ]
        .map(csvCell)
        .join(','),
    );
  }
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'orders.export',
    '',
    `${rows.length - 1} rows`,
    clientIp(request),
  );
  return new Response(rows.join('\n'), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="perfectbite-orders.csv"',
      'cache-control': 'no-store',
    },
  });
};

const orderDetail: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  const found = await loadOrder(env, String(params.id ?? '').toUpperCase());
  if (!found) throw notFound('That order does not exist.');
  const { results: events } = await env.DB.prepare(
    'SELECT at, actor, action, detail, ip FROM audit_log WHERE subject = ? ORDER BY id DESC LIMIT 30',
  )
    .bind(found.order.id)
    .all();
  return ok(
    {
      order: ticketOrder(found.order, found.items, nextAction(found.order)),
      raw: found.order,
      items: found.items,
      events: events ?? [],
    },
    { cacheSeconds: 0 },
  );
};

const orderAdvance: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ to?: number; riderName?: string; riderPhone?: string }>(request);
  const to = Number(body.to);
  const riderPhone = body.riderPhone ? normalizePhone(body.riderPhone) : '';
  const { order } = await advanceOrder(
    env,
    id,
    to,
    { type: 'owner', name: 'Owner' },
    {
      riderName: String(body.riderName ?? ''),
      riderPhone: riderPhone || '',
      ip: clientIp(request),
    },
  );
  const details = await loadOrder(env, id);
  return ok(
    { order: ticketOrder(order, details?.items ?? [], nextAction(order)) },
    { cacheSeconds: 0 },
  );
};

const orderStatus: Handler = async ({ env, request, params }) => {
  const me = await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{
    status?: string | number;
    to?: string | number;
    riderName?: string;
    riderPhone?: string;
    reason?: string;
  }>(request);

  const parsed = parseStaffStatus(body.status ?? body.to);
  if (parsed === null) throw badRequest('Choose a valid order status.');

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
    { type: 'owner', name: me.name },
    {
      riderName: String(body.riderName ?? '').trim(),
      riderPhone: riderPhone || '',
      ip: clientIp(request),
      reason: String(body.reason ?? '').trim().slice(0, 200),
    },
  );
  const details = await loadOrder(env, id);
  const settings = await getOverdueSettings(env);
  return ok(
    {
      order: {
        ...ticketOrder(order, details?.items ?? [], nextAction(order), overdueInfo(order, settings)),
        statusKey: order.cancelled_at
          ? 'cancelled'
          : (STAFF_STATUS_KEYS[order.status] ?? 'pending'),
      },
      message: order.cancelled_at
        ? `Order ${order.id} cancelled.`
        : `Order ${order.id} → ${STAFF_STATUS_LABELS[order.status] ?? order.status}`,
    },
    { cacheSeconds: 0 },
  );
};

const orderReceipt: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ receipt?: string }>(request);
  const receipt = String(body.receipt ?? '')
    .trim()
    .toUpperCase();
  const order = await markPaid(env, id, {
    receipt,
    source: 'offline',
    actor: { type: 'owner', name: 'Owner' },
    ip: clientIp(request),
  });
  return ok({ status: order.status, receipt: order.receipt }, { cacheSeconds: 0 });
};

const orderCancel: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ reason?: string }>(request);
  const updated = await cancelOrder(
    env,
    id,
    String(body.reason ?? ''),
    { type: 'owner', name: 'Owner' },
    clientIp(request),
  );
  return ok({ order: updated, message: `Order ${id} cancelled.` }, { cacheSeconds: 0 });
};

const orderRefund: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{
    amount?: number;
    ref?: string;
    reason?: string;
    initiateGateway?: boolean;
  }>(request);

  const found = await loadOrder(env, id);
  if (!found) throw notFound('That order does not exist.');

  const amount = Number(body.amount ?? found.order.total);
  const reason = String(body.reason ?? '').trim();
  let ref = String(body.ref ?? '').trim();
  let gatewayMessage = '';

  if (body.initiateGateway && found.order.payment_ref && stkLive(env)) {
    const gw = await initiatePaystackRefund(env, found.order.payment_ref, amount, reason || id);
    if (!gw.ok) throw conflict(gw.message);
    ref = gw.refundRef || ref;
    gatewayMessage = gw.message;
  }

  const updated = await recordOrderRefund(env, id, {
    amount,
    ref,
    reason,
    actor: { type: 'owner', name: 'Owner' },
    ip: clientIp(request),
  });
  return ok(
    {
      order: updated,
      message: gatewayMessage || `Refund of KSh ${amount.toLocaleString('en-KE')} recorded.`,
    },
    { cacheSeconds: 0 },
  );
};

const orderNote: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = String(params.id ?? '').toUpperCase();
  const found = await loadOrder(env, id);
  if (!found) throw notFound('That order does not exist.');
  const body = await readJson<{ note?: string }>(request);
  const note = String(body.note ?? '').trim().slice(0, 600);
  await env.DB.prepare('UPDATE orders SET support_note = ?, updated_at = ? WHERE id = ?')
    .bind(note, Date.now(), id)
    .run();
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'order.note',
    id,
    note.slice(0, 140) || 'cleared note',
    clientIp(request),
  );
  return ok({ supportNote: note, message: 'Support note saved.' }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Pricing — the single control surface for every monetary value              */
/* -------------------------------------------------------------------------- */
/**
 * Every price the business charges lives in D1:
 *   • products.price   — menu/pack prices (same rows checkout charges from)
 *   • areas.fee        — delivery + pickup fees (same rows priceCart charges)
 *   • coupons          — percentage/fixed discounts and minimum spend
 * There is no base fee, service charge or packaging charge in this shop, so
 * none is invented here. This endpoint reads and writes exactly those rows so
 * the admin edits one place and the storefront, checkout and new orders all use
 * the new numbers. Orders already placed keep order_items.price and orders.fee
 * (the recorded snapshot), which is why changing a price never rewrites history.
 */
async function pricingSnapshot(env: Env) {
  const [products, areaRows, couponRows, overdue] = await Promise.all([
    listProducts(env),
    listAreas(env),
    env.DB.prepare(
      'SELECT id, code, kind, pct, amount, min_spend AS minSpend, active, max_uses AS maxUses, uses, expires_at AS expiresAt FROM coupons ORDER BY created_at DESC',
    ).all<Record<string, unknown>>(),
    getOverdueSettings(env),
  ]);
  const tokens = pricingTokens(
    products.map((p) => ({ price: p.price })),
    areaRows.map((a) => ({ fee: a.fee, kind: a.kind })),
  );
  const livePrices = products.map((p) => p.price).filter((n) => Number.isFinite(n) && n > 0);
  return {
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      short: p.short,
      price: p.price,
      stock: p.stock,
      meat: p.meat,
      position: p.position,
    })),
    areas: areaRows.map((a) => ({ id: a.id, name: a.name, fee: a.fee, kind: a.kind })),
    coupons: couponRows.results ?? [],
    tokens,
    priceRange: livePrices.length
      ? {
          min: Math.min(...livePrices),
          max: Math.max(...livePrices),
        }
      : { min: 0, max: 0 },
    expectedMinutes: overdue.expectedMinutes,
    source: 'D1 · products.price, areas.fee, coupons',
  };
}

const pricingGet: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  return ok(await pricingSnapshot(env), { cacheSeconds: 0 });
};

interface PricingInput {
  prices?: { id?: string; price?: number }[];
  /**
   * One row per delivery/pickup zone, including its name and kind. When a zone
   * appears here, a matching `fees` row is ignored so the same setting can
   * never be written twice in one save.
   */
  zones?: { id?: number; name?: string; kind?: string; fee?: number }[];
  fees?: { id?: number; fee?: number }[];
  coupons?: {
    id?: number;
    kind?: string;
    pct?: number;
    amount?: number;
    minSpend?: number;
    active?: boolean;
  }[];
}

const pricingUpdate: Handler = async ({ env, request }) => {
  const me = await requireOwner(env, request);
  assertSameOrigin(request, env);
  const body = await readJson<PricingInput>(request);
  const statements: { sql: string; binds: unknown[] }[] = [];
  const changed: string[] = [];

  const prices = Array.isArray(body.prices) ? body.prices : [];
  if (prices.length > 200) throw badRequest('Too many price rows in one save.');
  const productRows = await env.DB.prepare('SELECT id, name, price FROM products').all<{
    id: string;
    name: string;
    price: number;
  }>();
  const productMap = new Map((productRows.results ?? []).map((p) => [p.id, p]));
  const seenProducts = new Set<string>();
  for (const row of prices) {
    const id = String(row?.id ?? '');
    const product = productMap.get(id);
    if (!product) throw badRequest('A product in this save no longer exists.', { [`pp-${id}`]: 'Unknown item.' });
    if (seenProducts.has(id)) continue;
    seenProducts.add(id);
    const price = Number(row.price);
    if (!Number.isInteger(price) || price < 1 || price > 1_000_000) {
      throw badRequest('Enter a whole price between 1 and 1,000,000.', {
        [`pp-${id}`]: 'Whole number above zero.',
      });
    }
    if (price === product.price) continue;
    statements.push({
      sql: 'UPDATE products SET price = ?, updated_at = ? WHERE id = ?',
      binds: [price, Date.now(), id],
    });
    changed.push(`${product.name}: ${product.price} → ${price}`);
  }

  const zones = Array.isArray(body.zones) ? body.zones : [];
  const fees = Array.isArray(body.fees) ? body.fees : [];
  if (zones.length > 200 || fees.length > 200) throw badRequest('Too many fee rows in one save.');
  const areaRows = await env.DB.prepare('SELECT id, name, kind, fee FROM areas').all<{
    id: number;
    name: string;
    kind: string;
    fee: number;
  }>();
  const areaMap = new Map((areaRows.results ?? []).map((a) => [Number(a.id), a]));
  const seenAreas = new Set<number>();

  for (const row of zones) {
    const id = Number(row?.id);
    const area = areaMap.get(id);
    if (!area) {
      throw badRequest('A delivery zone in this save no longer exists.', { [`af-${id}`]: 'Unknown zone.' });
    }
    if (seenAreas.has(id)) continue;
    seenAreas.add(id);
    const name = String(row.name ?? area.name).trim();
    const kind = row.kind === 'pickup' ? 'pickup' : row.kind === 'rider' ? 'rider' : area.kind;
    const fee = Number(row.fee ?? area.fee);
    if (name.length < 2 || name.length > 60) {
      throw badRequest('Zone names are 2–60 characters.', {
        [`an-${id}`]: 'Enter a zone name (2–60 characters).',
      });
    }
    if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
      throw badRequest('Enter a whole fee between 0 and 100,000.', {
        [`af-${id}`]: 'Whole number, 0 or more.',
      });
    }
    const clash = (areaRows.results ?? []).some(
      (a) => a.id !== id && a.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (clash) {
      throw badRequest('Two zones cannot share a name.', {
        [`an-${id}`]: 'Another zone already uses that name.',
      });
    }
    if (name === area.name && kind === area.kind && fee === area.fee) continue;
    statements.push({
      sql: 'UPDATE areas SET name = ?, kind = ?, fee = ? WHERE id = ?',
      binds: [name, kind, fee, id],
    });
    changed.push(
      `${area.name} → ${name} (${kind === 'pickup' ? 'pickup' : 'delivery'} ${area.fee} → ${fee})`,
    );
  }

  for (const row of fees) {
    const id = Number(row?.id);
    if (seenAreas.has(id)) continue;
    const area = areaMap.get(id);
    if (!area) throw badRequest('A delivery zone in this save no longer exists.', { [`af-${id}`]: 'Unknown zone.' });
    seenAreas.add(id);
    const fee = Number(row.fee);
    if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
      throw badRequest('Enter a whole fee between 0 and 100,000.', {
        [`af-${id}`]: 'Whole number, 0 or more.',
      });
    }
    if (fee === area.fee) continue;
    statements.push({
      sql: 'UPDATE areas SET fee = ? WHERE id = ?',
      binds: [fee, id],
    });
    changed.push(`${area.name} delivery: ${area.fee} → ${fee}`);
  }

  const coupons = Array.isArray(body.coupons) ? body.coupons : [];
  if (coupons.length > 100) throw badRequest('Too many coupons in one save.');
  const couponRows = await env.DB.prepare(
    'SELECT id, code, kind, pct, amount, min_spend FROM coupons',
  ).all<{ id: number; code: string; kind: string; pct: number; amount: number; min_spend: number }>();
  const couponMap = new Map((couponRows.results ?? []).map((c) => [Number(c.id), c]));
  const seenCoupons = new Set<number>();
  for (const row of coupons) {
    const id = Number(row?.id);
    const coupon = couponMap.get(id);
    if (!coupon) throw badRequest('A discount in this save no longer exists.');
    if (seenCoupons.has(id)) continue;
    seenCoupons.add(id);
    const kind = row.kind === 'fixed' || row.kind === 'pct' ? row.kind : coupon.kind;
    const pct = row.pct === undefined ? coupon.pct : Number(row.pct);
    const amount = row.amount === undefined ? coupon.amount : Number(row.amount);
    const minSpend = row.minSpend === undefined ? coupon.min_spend : Number(row.minSpend);
    if (kind === 'pct' && (!Number.isInteger(pct) || pct < 1 || pct > 90)) {
      throw badRequest('Percentage discounts are 1–90%.', { [`nc-${id}`]: '1–90%.' });
    }
    if (kind === 'fixed' && (!Number.isInteger(amount) || amount < 10 || amount > 1_000_000)) {
      throw badRequest('Fixed discounts must be at least KSh 10.', { [`nc-${id}`]: 'KSh 10 or more.' });
    }
    if (!Number.isInteger(minSpend) || minSpend < 0 || minSpend > 1_000_000) {
      throw badRequest('Minimum spend must be zero or a whole amount.', { [`nc-${id}`]: '0 or more.' });
    }
    const active = row.active === undefined ? undefined : row.active ? 1 : 0;
    if (
      kind === coupon.kind &&
      pct === coupon.pct &&
      amount === coupon.amount &&
      minSpend === coupon.min_spend &&
      active === undefined
    ) {
      continue;
    }
    statements.push({
      sql: active === undefined
        ? 'UPDATE coupons SET kind = ?, pct = ?, amount = ?, min_spend = ? WHERE id = ?'
        : 'UPDATE coupons SET kind = ?, pct = ?, amount = ?, min_spend = ?, active = ? WHERE id = ?',
      binds:
        active === undefined
          ? [kind, pct, amount, minSpend, id]
          : [kind, pct, amount, minSpend, active, id],
    });
    changed.push(
      `Coupon ${coupon.code}: ${kind === 'pct' ? `${pct}%` : `KSh ${amount}`} (min ${minSpend})`,
    );
  }

  if (!statements.length) {
    return ok({ changed: [], message: 'No pricing changes to save.', ...(await pricingSnapshot(env)) }, { cacheSeconds: 0 });
  }

  await env.DB.batch(statements.map((s) => env.DB.prepare(s.sql).bind(...s.binds)));
  await audit(
    env,
    { type: 'owner', name: me.name },
    'pricing.updated',
    `${statements.length} row(s)`,
    changed.join('; ').slice(0, 400),
    clientIp(request),
  );
  return ok(
    {
      changed,
      message: 'Pricing saved. The storefront, checkout and new orders use these numbers immediately.',
      ...(await pricingSnapshot(env)),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* M-Pesa configuration                                                       */
/* -------------------------------------------------------------------------- */
/**
 * The Paystack secret key is a Cloudflare Pages secret (PAYSTACK_SECRET_KEY).
 * It is never stored in D1 and never returned by an API — this endpoint only
 * reports whether it is present, its mode, and the exact webhook URL to paste
 * into the Paystack dashboard. Till/Paybill/account/instructions ARE owner
 * settings and persist in D1; they are readable only behind requireOwner.
 * Staff and customers can never reach this handler (role check, not UI).
 */
const mpesaGet: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const settings = await getSettings(env);
  const status = mpesaStatus(env, settings);
  const base = siteUrl(env, request);
  return ok(
    {
      status,
      till: settings.mpesa_till ?? '',
      paybill: settings.mpesa_paybill ?? '',
      account: settings.mpesa_account ?? '',
      instructions: settings.mpesa_instructions ?? '',
      publicKey: settings.paystack_public_key ?? '',
      offline: settings.offline === '1',
      paystack: {
        configured: status.stkLive,
        mode: status.mode,
        secretEnvVar: 'PAYSTACK_SECRET_KEY',
        secretInEnv: status.stkLive,
        webhookUrl: `${base}/api/webhooks/paystack`,
        publicKeyConfigured: Boolean((settings.paystack_public_key ?? '').trim()),
      },
      nextStep:
        status.state === 'active'
          ? 'Automated M-Pesa STK push is live. Customers pay from the order tracker.'
          : status.state === 'manual'
            ? 'Manual M-Pesa works. To switch on automated STK push, add PAYSTACK_SECRET_KEY as a Cloudflare Pages secret (and to .dev.vars locally), then redeploy.'
            : 'Add your Till or Paybill below to accept manual M-Pesa, then add PAYSTACK_SECRET_KEY as a Cloudflare Pages secret for automated STK push.',
    },
    { cacheSeconds: 0 },
  );
};

const mpesaTest: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const settings = await getSettings(env);
  const status = mpesaStatus(env, settings);
  return ok(
    {
      status,
      message:
        status.state === 'active'
          ? `Paystack key detected (${status.mode}). Test a KSh 1 order from the tracker to confirm the STK prompt reaches a phone.`
          : 'No Paystack secret detected on this deployment. Manual M-Pesa details are saved; automated STK push needs PAYSTACK_SECRET_KEY.',
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* Leads                                                                      */
/* -------------------------------------------------------------------------- */
const leadsExport: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    'SELECT phone, meat, created_at, source FROM leads ORDER BY id',
  ).all<{
    phone: string;
    meat: string;
    created_at: number;
    source: string;
  }>();
  const rows = ['phone,meat,signed_up,source'];
  for (const l of results ?? []) {
    rows.push(
      [l.phone, l.meat, new Date(l.created_at).toISOString(), l.source].map(csvCell).join(','),
    );
  }
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'leads.export',
    '',
    `${rows.length - 1} rows`,
    clientIp(request),
  );
  return new Response(rows.join('\n'), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="perfectbite-leads.csv"',
      'cache-control': 'no-store',
    },
  });
};

const leadsList: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const meat = (url.searchParams.get('meat') ?? '').trim();
  const q = (url.searchParams.get('q') ?? '').trim();
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (meat) {
    clauses.push('meat = ?');
    binds.push(meat);
  }
  if (q) {
    clauses.push('(phone LIKE ? OR meat LIKE ?)');
    binds.push(`%${q.slice(0, 30)}%`, `%${q.slice(0, 30)}%`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await env.DB.prepare(
    `SELECT id, phone, meat, created_at, source FROM leads ${where} ORDER BY id DESC LIMIT 300`,
  )
    .bind(...binds)
    .all();
  return ok({ leads: results ?? [] }, { cacheSeconds: 0 });
};

const leadDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  const res = await env.DB.prepare('DELETE FROM leads WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('Lead not found.');
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'lead.deleted',
    String(id),
    '',
    clientIp(request),
  );
  return ok({ deleted: id }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Audit log                                                                  */
/* -------------------------------------------------------------------------- */
const auditList: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50) || 50));
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const offset = (page - 1) * limit;
  const q = (url.searchParams.get('q') ?? '').trim();

  const where = q
    ? 'WHERE actor LIKE ? OR action LIKE ? OR subject LIKE ? OR detail LIKE ? OR ip LIKE ?'
    : '';
  const like = `%${q.slice(0, 60)}%`;
  const binds = q ? [like, like, like, like, like] : [];

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = Number(countRow?.n ?? 0);

  const { results } = await env.DB.prepare(
    `SELECT id, at, actor, action, subject, detail, ip
       FROM audit_log ${where}
      ORDER BY id DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();

  return ok(
    {
      log: results ?? [],
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
    { cacheSeconds: 0 },
  );
};

/* -------------------------------------------------------------------------- */
/* Operational Backup Snapshot                                                */
/* -------------------------------------------------------------------------- */
const backupExport: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const [products, meats, areas, coupons, staffRows, settings, orders, items, reviews, leads, auditRows] =
    await env.DB.batch([
      env.DB.prepare('SELECT * FROM products ORDER BY position'),
      env.DB.prepare('SELECT * FROM meats ORDER BY position'),
      env.DB.prepare('SELECT * FROM areas ORDER BY position'),
      env.DB.prepare('SELECT * FROM coupons ORDER BY id'),
      env.DB.prepare('SELECT id, name, role, active, created_at FROM staff ORDER BY id'),
      env.DB.prepare('SELECT * FROM settings ORDER BY key'),
      env.DB.prepare(
        `SELECT id, seq, status, customer_name, customer_phone, county, constituency, area, street,
                landmark, rider_note, subtotal, discount, fee, total, coupon_code, receipt,
                claimed_receipt, payment_method, payment_ref, paid_at, prompts_sent, rider_name,
                rider_phone, utm_source, utm_medium, utm_campaign, referrer, created_at, updated_at,
                ready_at, dispatched_at, delivered_at, cancelled_at, cancel_reason, refunded_at,
                refund_amount, refund_ref, refund_reason, support_note
           FROM orders ORDER BY seq ASC`,
      ),
      env.DB.prepare('SELECT * FROM order_items ORDER BY id'),
      env.DB.prepare('SELECT * FROM reviews ORDER BY id'),
      env.DB.prepare('SELECT * FROM leads ORDER BY id'),
      env.DB.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1000'),
    ]);

  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    'backup.export',
    '',
    `${(orders?.results ?? []).length} orders`,
    clientIp(request),
  );

  const payload = {
    schemaVersion: 6,
    exportedAt: new Date().toISOString(),
    tables: {
      products: products?.results ?? [],
      meats: meats?.results ?? [],
      areas: areas?.results ?? [],
      coupons: coupons?.results ?? [],
      staff: staffRows?.results ?? [],
      settings: settings?.results ?? [],
      orders: orders?.results ?? [],
      order_items: items?.results ?? [],
      reviews: reviews?.results ?? [],
      leads: leads?.results ?? [],
      audit_log: auditRows?.results ?? [],
    },
  };

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="perfectbite-backup-${stamp}.json"`,
      'cache-control': 'no-store',
    },
  });
};

function largestRemainder(values: number[], total: number): number[] {
  if (!total) return values.map(() => 0);
  const exact = values.map((v) => (v / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, rem: v - Math.floor(v) }))
    .sort((a, b) => b.rem - a.rem);
  const out = [...floors];
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left--;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Reviews: moderation                                                        */
/* -------------------------------------------------------------------------- */
const reviewsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    `SELECT r.*, o.customer_name, o.area, o.total
       FROM reviews r JOIN orders o ON o.id = r.order_id
      ORDER BY r.approved ASC, r.created_at DESC
      LIMIT 200`,
  ).all<{ approved: number }>();
  const pending = (results ?? []).filter((r) => r.approved === 0).length;
  return ok({ reviews: results ?? [], pending }, { cacheSeconds: 0 });
};

const reviewModerate: Handler = async ({ env, request, params, url }) => {
  await requireOwner(env, request);
  assertSameOrigin(request, env);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('Unknown review.');

  const action = url.searchParams.get('action') ?? 'approve';
  if (!['approve', 'hide', 'delete'].includes(action)) throw badRequest('Unknown action.');

  const row = await env.DB.prepare('SELECT id, order_id, approved FROM reviews WHERE id = ?')
    .bind(id)
    .first();
  if (!row) throw notFound('That review no longer exists.');

  if (action === 'delete') {
    await env.DB.prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
    await audit(
      env,
      { type: 'owner', name: 'Owner' },
      'review.deleted',
      String(id),
      '',
      clientIp(request),
    );
    return ok({ deleted: true }, { cacheSeconds: 0 });
  }

  const approved = action === 'approve' ? 1 : 0;
  await env.DB.prepare('UPDATE reviews SET approved = ?, approved_at = ? WHERE id = ?')
    .bind(approved, approved ? Date.now() : null, id)
    .run();
  await audit(
    env,
    { type: 'owner', name: 'Owner' },
    approved ? 'review.approved' : 'review.hidden',
    String(id),
    '',
    clientIp(request),
  );

  if (approved) void pingIndexNow(env, siteUrl(env, request), ['/', ...landingsAsPaths()]);
  return ok({ approved: Boolean(approved) }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Traction: where orders & verified revenue come from                        */
/* -------------------------------------------------------------------------- */
const traction: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 30) || 30, 1), 365);
  const since = Date.now() - days * 864e5;

  const { results: channels } = await env.DB.prepare(
    `SELECT COALESCE(NULLIF(trim(utm_source), ''), 'direct') AS source,
            COUNT(*) AS orders,
            SUM(CASE WHEN paid_at IS NOT NULL THEN 1 ELSE 0 END) AS paidOrders,
            COALESCE(SUM(MAX(0, total - COALESCE(refund_amount, 0))), 0) AS revenue,
            COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN MAX(0, total - COALESCE(refund_amount, 0)) ELSE 0 END), 0) AS paidRevenue
       FROM orders
      WHERE created_at >= ? AND cancelled_at IS NULL
      GROUP BY source
      ORDER BY orders DESC`,
  )
    .bind(since)
    .all<{
      source: string;
      orders: number;
      paidOrders: number;
      revenue: number;
      paidRevenue: number;
    }>();

  const { results: campaigns } = await env.DB.prepare(
    `SELECT utm_campaign AS campaign,
            COUNT(*) AS orders,
            COALESCE(SUM(MAX(0, total - COALESCE(refund_amount, 0))), 0) AS revenue,
            COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN MAX(0, total - COALESCE(refund_amount, 0)) ELSE 0 END), 0) AS paidRevenue
       FROM orders
      WHERE created_at >= ? AND cancelled_at IS NULL AND utm_campaign IS NOT NULL AND trim(utm_campaign) <> ''
      GROUP BY utm_campaign
      ORDER BY orders DESC
      LIMIT 20`,
  )
    .bind(since)
    .all<{ campaign: string; orders: number; revenue: number; paidRevenue: number }>();

  const { results: daily } = await env.DB.prepare(
    `SELECT date((created_at + 10800000) / 1000, 'unixepoch') AS day,
            COUNT(*) AS orders,
            COALESCE(SUM(MAX(0, total - COALESCE(refund_amount, 0))), 0) AS revenue,
            COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN MAX(0, total - COALESCE(refund_amount, 0)) ELSE 0 END), 0) AS paidRevenue
       FROM orders
      WHERE created_at >= ? AND cancelled_at IS NULL
      GROUP BY day
      ORDER BY day DESC
      LIMIT 90`,
  )
    .bind(since)
    .all<{ day: string; orders: number; revenue: number; paidRevenue: number }>();

  const total = (channels ?? []).reduce((n, c) => n + Number(c.orders ?? 0), 0);
  const paidOrders = (channels ?? []).reduce((n, c) => n + Number(c.paidOrders ?? 0), 0);
  const paidRevenue = (channels ?? []).reduce((n, c) => n + Number(c.paidRevenue ?? 0), 0);
  const shares = largestRemainder(
    (channels ?? []).map((c) => Number(c.orders ?? 0)),
    total,
  );
  return ok(
    {
      days,
      totalOrders: total,
      paidOrders,
      paidRevenue,
      totalPaidRevenue: paidRevenue,
      channels: (channels ?? []).map((c, i) => ({
        source: c.source,
        orders: Number(c.orders ?? 0),
        paidOrders: Number(c.paidOrders ?? 0),
        revenue: Number(c.revenue ?? 0),
        paidRevenue: Number(c.paidRevenue ?? 0),
        share: shares[i] ?? 0,
      })),
      campaigns: campaigns ?? [],
      daily: daily ?? [],
    },
    { cacheSeconds: 0 },
  );
};

group('/api/admin', [
  ['GET', '/session', session],
  ['POST', '/setup', setup],
  ['POST', '/login', login],
  ['POST', '/pin', changePin],
  ['POST', '/logout', logout],
  ['GET', '/overview', overview],
  ['GET', '/products', productsList],
  ['POST', '/products', productSave],
  ['PUT', '/products/:id', productSave],
  ['DELETE', '/products/:id', productDelete],
  ['POST', '/products/:id/stock', productStock],
  ['POST', '/media', mediaUpload],
  ['POST', '/meats', meatToggle],
  ['GET', '/areas', areasList],
  ['POST', '/areas', areaCreate],
  ['PUT', '/areas/:id', areaUpdate],
  ['DELETE', '/areas/:id', areaDelete],
  ['GET', '/coupons', couponsList],
  ['POST', '/coupons', couponCreate],
  ['PUT', '/coupons/:id', couponUpdate],
  ['DELETE', '/coupons/:id', couponDelete],
  ['GET', '/staff', staffList],
  ['POST', '/staff', staffCreate],
  ['PUT', '/staff/:id', staffUpdate],
  ['DELETE', '/staff/:id', staffRevoke],
  ['GET', '/settings', settingsGet],
  ['PUT', '/settings', settingsUpdate],
  ['GET', '/pricing', pricingGet],
  ['PUT', '/pricing', pricingUpdate],
  ['GET', '/mpesa', mpesaGet],
  ['POST', '/mpesa/test', mpesaTest],
  ['GET', '/orders', ordersList],
  ['GET', '/orders.csv', ordersExport],
  ['GET', '/orders/:id', orderDetail],
  ['POST', '/orders/:id/advance', orderAdvance],
  ['POST', '/orders/:id/status', orderStatus],
  ['POST', '/orders/:id/receipt', orderReceipt],
  ['POST', '/orders/:id/cancel', orderCancel],
  ['POST', '/orders/:id/refund', orderRefund],
  ['POST', '/orders/:id/note', orderNote],
  ['GET', '/leads', leadsList],
  ['DELETE', '/leads/:id', leadDelete],
  ['GET', '/leads.csv', leadsExport],
  ['GET', '/audit', auditList],
  ['GET', '/backup', backupExport],
  ['GET', '/backup.json', backupExport],
  ['GET', '/reviews', reviewsList],
  ['POST', '/reviews/:id', reviewModerate],
  ['PUT', '/reviews/:id', reviewModerate],
  ['DELETE', '/reviews/:id', reviewModerate],
  ['GET', '/traction', traction],
]);
