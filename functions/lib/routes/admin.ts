/**
 * /api/admin/* — owner only. Every handler opens with requireOwner().
 *
 * Stats, popular flavours, audit log, product CRUD + photo upload, stock and
 * meat toggles, area fee CRUD, coupon CRUD, staff PIN CRUD/pause/revoke,
 * seasonal campaign switcher, offline fallback toggle and CSV lead export.
 */
import { ok, readJson, badRequest, notFound, clientIp, assertSameOrigin } from '../http';
import { group, type Handler } from '../route';
import { advanceOrder, audit, loadOrder, markPaid, nextAction, ticketOrder, STATUS_LABELS } from '../orders';
import { enforce, clear, hit, LIMITS } from '../ratelimit';
import {
  COOKIE_OWNER,
  clearCookie,
  isDemo,
  issueSession,
  makePin,
  randomToken,
  readSession,
  requireOwner,
  sessionCookie,
  verifyOwnerPin
} from '../crypto';
import {
  listAreas,
  listProducts,
  meatAvailability,
  normalizePhone,
  setSetting,
  getSettings
} from '../catalog';
import { isCampaign, CAMPAIGNS } from '../bootstrap';
import { landingsAsPaths, pingIndexNow } from '../render';
import { siteUrl } from '../seo';
import type { Env, ProductRow } from '../types';

const secureCookie = (request: Request): boolean => new URL(request.url).protocol === 'https:';
const money = (n: number) => n;

/* -------------------------------------------------------------------------- */
/* Session                                                                    */
/* -------------------------------------------------------------------------- */
const session: Handler = async ({ env, request }) => {
  const s = await readSession(env, COOKIE_OWNER, request);
  return ok({ signedIn: Boolean(s && s.k === 'owner'), demoMode: isDemo(env) }, { cacheSeconds: 0 });
};

const login: Handler = async ({ env, request }) => {
  assertSameOrigin(request);
  const ip = clientIp(request);
  await enforce(env, `owner-pin:${ip}`, LIMITS.ownerPin.limit, LIMITS.ownerPin.window, 'Too many wrong PINs.');

  const body = await readJson<{ pin?: string }>(request);
  const pin = String(body.pin ?? '').trim();
  if (!pin) throw badRequest('Enter your PIN.', { 'o-pin': 'Enter your PIN.' });

  if (!(await verifyOwnerPin(pin, env))) {
    await audit(env, { type: 'system', name: 'system' }, 'auth.owner.failed', '', '', ip);
    throw badRequest('Wrong PIN.', { 'o-pin': 'Wrong PIN.' });
  }
  /* Only a clean device gets its budget back (see the staff login comment). */
  const prior = await hit(env, `owner-pin:${ip}`, LIMITS.ownerPin.limit, LIMITS.ownerPin.window);
  if (prior.ok && prior.remaining >= LIMITS.ownerPin.limit - 1) await clear(env, `owner-pin:${ip}`);
  const token = await issueSession(env, { k: 'owner', id: 'owner', name: 'Owner' });
  await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.signin', '', '', ip);
  return ok(
    { demoMode: isDemo(env) },
    { cacheSeconds: 0, headers: { 'set-cookie': sessionCookie('owner', token, secureCookie(request)) } }
  );
};

const logout: Handler = async ({ env, request }) => {
  assertSameOrigin(request);
  await audit(env, { type: 'owner', name: 'Owner' }, 'auth.owner.signout', '', '', clientIp(request));
  return ok(
    { message: 'Signed out.' },
    { cacheSeconds: 0, headers: { 'set-cookie': clearCookie('owner', secureCookie(request)) } }
  );
};

/* -------------------------------------------------------------------------- */
/* GET /api/admin/overview                                                    */
/* -------------------------------------------------------------------------- */
const overview: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const dayStart = startOfDay.getTime();

  const stats = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM orders WHERE created_at >= ?) AS ordersToday,
       (SELECT COALESCE(SUM(total),0) FROM orders WHERE paid_at >= ?) AS revenueToday,
       (SELECT COUNT(*) FROM orders WHERE status < 5) AS openOrders,
       (SELECT COUNT(*) FROM orders WHERE status = 5 AND delivered_at >= ?) AS deliveredToday,
       (SELECT COALESCE(AVG(ready_at - created_at),0) FROM orders WHERE ready_at IS NOT NULL AND created_at >= ?) AS avgToReady,
       (SELECT COUNT(*) FROM leads) AS leads,
       (SELECT COALESCE(SUM(total),0) FROM orders WHERE paid_at >= ?) AS revenueWeek`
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

  const { results: estates } = await env.DB.prepare(
    `SELECT area AS name, COUNT(*) AS count FROM orders GROUP BY area ORDER BY count DESC LIMIT 5`
  ).all<{ name: string; count: number }>();

  const { results: flavours } = await env.DB.prepare(
    `SELECT oi.name, SUM(oi.qty) AS packs FROM order_items oi GROUP BY oi.name ORDER BY packs DESC LIMIT 5`
  ).all<{ name: string; packs: number }>();

  const { results: log } = await env.DB.prepare(
    'SELECT at, actor, action, subject, detail FROM audit_log ORDER BY id DESC LIMIT 12'
  ).all<{ at: number; actor: string; action: string; subject: string; detail: string }>();

  const { results: leads } = await env.DB.prepare('SELECT phone, meat, created_at FROM leads ORDER BY id DESC LIMIT 25')
    .all<{ phone: string; meat: string; created_at: number }>();

  const { results: open } = await env.DB.prepare(
    'SELECT id, status, total, receipt FROM orders WHERE status < 5 ORDER BY created_at ASC LIMIT 12'
  ).all<{ id: string; status: number; total: number; receipt: string | null }>();

  const settings = await getSettings(env);
  const productCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM products').first<{ n: number }>();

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
        products: productCount?.n ?? 0
      },
      estates: estates ?? [],
      flavours: flavours ?? [],
      log: log ?? [],
      leads: leads ?? [],
      openOrders: open ?? [],
      campaign: isCampaign(settings.campaign) ? settings.campaign : 'standard',
      campaignHeadline: settings.campaign_headline ?? '',
      offline: settings.offline === '1',
      demoMode: isDemo(env),
      paystackLive: Boolean(env.PAYSTACK_SECRET_KEY)
    },
    { cacheSeconds: 0 }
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
  img?: string;
  stock?: boolean;
  tone?: string;
}

async function saveProduct(env: Env, id: string | null, input: ProductInput): Promise<ProductRow> {
  const name = String(input.name ?? '').trim();
  const price = Number(input.price);
  if (!name) throw badRequest('Enter a name.', { ['pn-' + (id ?? 'new')]: 'Enter a name.' });
  if (!Number.isInteger(price) || price < 1 || price > 1_000_000) {
    throw badRequest('Enter a whole price above zero.', { ['pp-' + (id ?? 'new')]: 'Enter a whole price above zero.' });
  }
  const meats = await meatAvailability(env);
  const meat = String(input.meat ?? 'Pork');
  if (!(meat in meats)) throw badRequest('Unknown meat category.', { meat: 'Choose a meat category.' });

  const now = Date.now();
  if (id) {
    const res = await env.DB.prepare(
      `UPDATE products SET name = ?, short = ?, meat = ?, price = ?, description = ?, img = ?, stock = ?, tone = ?,
                          updated_at = ? WHERE id = ?`
    )
      .bind(
        name.slice(0, 80),
        String(input.short ?? name.split(' ')[0]).slice(0, 24),
        meat,
        price,
        String(input.description ?? '').slice(0, 400),
        String(input.img ?? '').slice(0, 200_000),
        input.stock === false ? 0 : 1,
        String(input.tone ?? '#5C1F1A').slice(0, 20),
        now,
        id
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) throw notFound('That product no longer exists.');
  } else {
    const newId =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 24) || 'p' + now;
    const pos = await env.DB.prepare('SELECT COALESCE(MAX(position),0) + 1 AS next FROM products').first<{ next: number }>();
    await env.DB.prepare(
      `INSERT INTO products (id, name, short, meat, price, description, img, stock, tone, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        newId,
        name.slice(0, 80),
        String(input.short ?? name.split(' ')[0]).slice(0, 24),
        meat,
        price,
        String(input.description ?? '').slice(0, 400),
        String(input.img ?? '/img/classic.jpg').slice(0, 200_000),
        input.stock === false ? 0 : 1,
        String(input.tone ?? '#5C1F1A').slice(0, 20),
        pos?.next ?? 1,
        now,
        now
      )
      .run();
    id = newId;
  }
  const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<ProductRow>();
  if (!row) throw notFound('That product no longer exists.');
  return row;
}

const productSave: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const input = await readJson<ProductInput>(request);
  const id = params.id ?? null;
  const row = await saveProduct(env, id, input);
  await audit(env, { type: 'owner', name: 'Owner' }, id ? 'product.updated' : 'product.created', row.id, row.name, clientIp(request));
  return ok({ product: row }, { cacheSeconds: 0 });
};

const productDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = String(params.id ?? '');
  const res = await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That product no longer exists.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'product.deleted', id, '', clientIp(request));
  return ok({ deleted: id }, { cacheSeconds: 0 });
};

const productStock: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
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
    clientIp(request)
  );
  return ok({ id, stock: stock === 1 }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Media — owner photo upload stored in D1 (no paid R2 bucket needed)          */
/* -------------------------------------------------------------------------- */
const mediaUpload: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const body = await readJson<{ dataUrl?: string; productId?: string }>(request);
  const dataUrl = String(body.dataUrl ?? '');
  const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw badRequest('Upload a JPEG, PNG or WebP image.');
  const mime = m[1] as string;
  const b64 = m[2] as string;
  const binary = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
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
  await audit(env, { type: 'owner', name: 'Owner' }, 'media.upload', id, `${mime}, ${Math.round(binary.length / 1024)} KB`, clientIp(request));
  return ok({ id, url: `/api/media/${id}` }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Meats / stock                                                              */
/* -------------------------------------------------------------------------- */
const meatToggle: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const body = await readJson<{ meat?: string; live?: boolean }>(request);
  const meat = String(body.meat ?? '');
  const live = body.live ? 1 : 0;
  const res = await env.DB.prepare('UPDATE meats SET live = ?, updated_at = ? WHERE name = ?')
    .bind(live, Date.now(), meat)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('Unknown meat category.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'meat.toggle', meat, live ? 'live' : 'coming soon', clientIp(request));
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
  assertSameOrigin(request);
  const body = await readJson<{ name?: string; fee?: number; kind?: string }>(request);
  const name = String(body.name ?? '').trim();
  const fee = Number(body.fee);
  if (!name) throw badRequest('Enter a new area name.', { 'na-name': 'Enter a new area name.' });
  if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
    throw badRequest('Enter a fee of zero or more.', { 'na-fee': 'Enter a fee of zero or more.' });
  }
  const exists = await env.DB.prepare('SELECT id FROM areas WHERE name = ?').bind(name).first();
  if (exists) throw badRequest('That area already exists.', { 'na-name': 'That area already exists.' });
  const pos = await env.DB.prepare('SELECT COALESCE(MAX(position),0) + 1 AS next FROM areas').first<{ next: number }>();
  await env.DB.prepare('INSERT INTO areas (name, fee, kind, position, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(name.slice(0, 60), fee, body.kind === 'pickup' ? 'pickup' : 'rider', pos?.next ?? 1, Date.now())
    .run();
  await audit(env, { type: 'owner', name: 'Owner' }, 'area.created', name, `${fee} KSh`, clientIp(request));
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

const areaUpdate: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = Number(params.id);
  const body = await readJson<{ fee?: number }>(request);
  const fee = Number(body.fee);
  if (!Number.isInteger(fee) || fee < 0 || fee > 100_000) {
    throw badRequest('Enter a fee of zero or more.', { ['af-' + id]: 'Enter a fee of zero or more.' });
  }
  const res = await env.DB.prepare('UPDATE areas SET fee = ?, updated_at = ? WHERE id = ?')
    .bind(fee, Date.now(), id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That area no longer exists.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'area.fee', String(id), `${fee} KSh`, clientIp(request));
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

const areaDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = Number(params.id);
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM areas').first<{ n: number }>();
  if ((count?.n ?? 0) <= 1) throw badRequest('Keep at least one delivery area.');
  const res = await env.DB.prepare('DELETE FROM areas WHERE id = ?').bind(id).run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That area no longer exists.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'area.deleted', String(id), '', clientIp(request));
  return ok({ areas: await listAreas(env, true) }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Coupons                                                                    */
/* -------------------------------------------------------------------------- */
const couponsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    'SELECT id, code, pct, active, max_uses AS maxUses, uses FROM coupons ORDER BY active DESC, code'
  ).all();
  return ok({ coupons: results ?? [] }, { cacheSeconds: 0 });
};

const couponCreate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const body = await readJson<{ code?: string; pct?: number; maxUses?: number }>(request);
  const code = String(body.code ?? '').trim().toUpperCase();
  const pct = Number(body.pct);
  if (!/^[A-Z0-9]{3,16}$/.test(code)) throw badRequest('Use 3 to 16 letters or numbers.', { 'nc-code': 'Use 3 to 16 letters or numbers.' });
  if (!Number.isInteger(pct) || pct < 1 || pct > 90) throw badRequest('Enter a number from 1 to 90.', { 'nc-pct': 'Enter a number from 1 to 90.' });
  const exists = await env.DB.prepare('SELECT id FROM coupons WHERE code = ?').bind(code).first();
  if (exists) throw badRequest('That code already exists.', { 'nc-code': 'That code already exists.' });
  await env.DB.prepare('INSERT INTO coupons (code, pct, active, max_uses, uses, created_at) VALUES (?, ?, 1, ?, 0, ?)')
    .bind(code, pct, Number.isInteger(body.maxUses) ? body.maxUses : null, Date.now())
    .run();
  await audit(env, { type: 'owner', name: 'Owner' }, 'coupon.created', code, `${pct}%`, clientIp(request));
  return ok({ message: 'Coupon created.' }, { cacheSeconds: 0 });
};

const couponUpdate: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = Number(params.id);
  const body = await readJson<{ active?: boolean; pct?: number }>(request);
  if (typeof body.active === 'boolean') {
    const res = await env.DB.prepare('UPDATE coupons SET active = ? WHERE id = ?').bind(body.active ? 1 : 0, id).run();
    if ((res.meta?.changes ?? 0) === 0) throw notFound('That coupon no longer exists.');
    await audit(env, { type: 'owner', name: 'Owner' }, 'coupon.toggle', String(id), body.active ? 'active' : 'paused', clientIp(request));
  } else if (body.pct !== undefined) {
    const pct = Number(body.pct);
    if (!Number.isInteger(pct) || pct < 1 || pct > 90) throw badRequest('Enter a number from 1 to 90.');
    await env.DB.prepare('UPDATE coupons SET pct = ? WHERE id = ?').bind(pct, id).run();
    await audit(env, { type: 'owner', name: 'Owner' }, 'coupon.pct', String(id), `${pct}%`, clientIp(request));
  } else {
    throw badRequest('Nothing to update.');
  }
  return ok({}, { cacheSeconds: 0 });
};

const couponDelete: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = Number(params.id);
  await env.DB.prepare('DELETE FROM coupons WHERE id = ?').bind(id).run();
  await audit(env, { type: 'owner', name: 'Owner' }, 'coupon.deleted', String(id), '', clientIp(request));
  return ok({}, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Staff management                                                           */
/* -------------------------------------------------------------------------- */
const staffList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    'SELECT id, name, role, active, revoked, last_login AS lastLogin FROM staff ORDER BY created_at'
  ).all();
  return ok({ staff: results ?? [] }, { cacheSeconds: 0 });
};

const staffCreate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const body = await readJson<{ name?: string; role?: string; pin?: string }>(request);
  const name = String(body.name ?? '').trim();
  const pin = String(body.pin ?? '').trim();
  const role = ['Kitchen', 'Packing', 'Dispatch'].includes(String(body.role)) ? String(body.role) : 'Kitchen';
  if (!name) throw badRequest('Enter a name.', { 'ns-name': 'Enter a name.' });
  if (!/^\d{4}$/.test(pin)) throw badRequest('Use exactly 4 digits.', { 'ns-pin': 'Use exactly 4 digits.' });
  const { hash, salt } = await makePin(pin);
  const id = 's' + Date.now().toString(36);
  await env.DB.prepare(
    'INSERT INTO staff (id, name, role, pin_hash, pin_salt, active, revoked, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?)'
  )
    .bind(id, name.slice(0, 60), role, hash, salt, Date.now())
    .run();
  await audit(env, { type: 'owner', name: 'Owner' }, 'staff.created', id, name, clientIp(request));
  return ok({ message: 'Login created.', id }, { cacheSeconds: 0 });
};

const staffUpdate: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = String(params.id ?? '');
  const body = await readJson<{ active?: boolean; pin?: string; name?: string }>(request);

  /*
   * Every change to a login bumps `session_epoch`, which invalidates any
   * session minted before it. Pausing is the case that matters: the row goes
   * inactive, but without the epoch a resume would put it back exactly as it
   * was and the old cookie would start working again.
   */
  if (typeof body.active === 'boolean') {
    await env.DB.prepare('UPDATE staff SET active = ?, session_epoch = session_epoch + 1 WHERE id = ?')
      .bind(body.active ? 1 : 0, id)
      .run();
    await audit(env, { type: 'owner', name: 'Owner' }, body.active ? 'staff.resumed' : 'staff.paused', id, '', clientIp(request));
  }
  if (body.pin !== undefined) {
    const pin = String(body.pin);
    if (!/^\d{4}$/.test(pin)) throw badRequest('Use exactly 4 digits.', { 'ns-pin': 'Use exactly 4 digits.' });
    const { hash, salt } = await makePin(pin);
    await env.DB.prepare('UPDATE staff SET pin_hash = ?, pin_salt = ?, session_epoch = session_epoch + 1 WHERE id = ?')
      .bind(hash, salt, id)
      .run();
    await audit(env, { type: 'owner', name: 'Owner' }, 'staff.pin.changed', id, '', clientIp(request));
  }
  if (body.name !== undefined) {
    const name = String(body.name).trim().slice(0, 60);
    if (!name) throw badRequest('Enter a name.');
    await env.DB.prepare('UPDATE staff SET name = ?, session_epoch = session_epoch + 1 WHERE id = ?').bind(name, id).run();
  }
  return ok({ message: 'Saved.' }, { cacheSeconds: 0 });
};

const staffRevoke: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = String(params.id ?? '');
  const res = await env.DB.prepare('UPDATE staff SET revoked = 1, active = 0, session_epoch = session_epoch + 1 WHERE id = ?')
    .bind(id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) throw notFound('That login no longer exists.');
  await audit(env, { type: 'owner', name: 'Owner' }, 'staff.revoked', id, '', clientIp(request));
  return ok({ message: 'Login revoked.' }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Settings: campaign, offline, contact, videos                               */
/* -------------------------------------------------------------------------- */
const settingsGet: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const settings = await getSettings(env);
  return ok(
    {
      campaign: isCampaign(settings.campaign) ? settings.campaign : 'standard',
      campaigns: CAMPAIGNS,
      campaignHeadline: settings.campaign_headline ?? '',
      offline: settings.offline === '1',
      whatsapp: settings.whatsapp ?? '',
      phone: settings.phone ?? '',
      videos: {
        grill: settings['videos.grill'] ?? '',
        pan: settings['videos.pan'] ?? '',
        bake: settings['videos.bake'] ?? ''
      },
      demoMode: isDemo(env),
      paystackLive: Boolean(env.PAYSTACK_SECRET_KEY)
    },
    { cacheSeconds: 0 }
  );
};

const settingsUpdate: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const body = await readJson<{
    campaign?: string;
    campaignHeadline?: string;
    offline?: boolean;
    whatsapp?: string;
    phone?: string;
    videos?: Record<string, string>;
    ga4Id?: string;
    metaPixelId?: string;
    tiktokPixelId?: string;
    googleReviewUrl?: string;
    campaignRibbon?: string;
  }>(request);

  const changed: string[] = [];

  if (body.campaign !== undefined) {
    if (!isCampaign(body.campaign)) throw badRequest('Unknown campaign.', { campaign: 'Choose standard, christmas or easter.' });
    await setSetting(env, 'campaign', body.campaign, 1);
    changed.push('campaign=' + body.campaign);
  }
  if (body.campaignHeadline !== undefined) {
    await setSetting(env, 'campaign_headline', String(body.campaignHeadline).slice(0, 160), 1);
    changed.push('campaign_headline');
  }
  if (body.offline !== undefined) {
    await setSetting(env, 'offline', body.offline ? '1' : '0', 0);
    changed.push('offline=' + (body.offline ? '1' : '0'));
  }
  for (const key of ['whatsapp', 'phone'] as const) {
    if (body[key] === undefined) continue;
    const raw = String(body[key]).trim();
    if (raw && !normalizePhone(raw)) throw badRequest('Enter a Kenyan number, or leave it empty.', { ['k-' + key]: 'Enter a Kenyan number.' });
    await setSetting(env, key, raw ? (normalizePhone(raw) as string) : '', 1);
    changed.push(key);
  }
  if (body.videos) {
    for (const key of ['grill', 'pan', 'bake'] as const) {
      if (body.videos[key] === undefined) continue;
      const url = String(body.videos[key]).trim();
      if (url && !/^https:\/\/\S+$/i.test(url)) {
        throw badRequest('Paste a full link starting with https://', { ['v-' + key]: 'Paste a full link starting with https://' });
      }
      await setSetting(env, 'videos.' + key, url, 1);
      changed.push('videos.' + key);
    }
  }
  if (body.campaignRibbon !== undefined) {
    await setSetting(env, 'campaign_ribbon', String(body.campaignRibbon).slice(0, 160), 1);
    changed.push('campaign_ribbon');
  }

  /**
   * Marketing IDs. Validated rather than trusted: a pixel ID is injected into
   * a script URL, so a value containing quotes or slashes would be an injection
   * point on every page of the storefront. Each pattern is deliberately strict
   * about the shape the platform actually issues.
   */
  const pixelFields: [keyof typeof body, string, RegExp, string][] = [
    ['ga4Id', 'ga4_id', /^G-[A-Z0-9]{4,20}$/i, 'Looks like G-XXXXXXXXXX.'],
    ['metaPixelId', 'meta_pixel_id', /^\d{6,20}$/, 'That is the numeric ID from Meta Events Manager.'],
    /**
     * TikTok's base code is served from events.js?id=CCXXXXXXXXXXXXXXX, so a
     * copy-pasted "ID" suffix (which their dashboard shows) must be stripped
     * before the value reaches that URL.
     */
    ['tiktokPixelId', 'tiktok_pixel_id', /^[A-Z0-9]{8,32}$/i, 'Paste the pixel ID from TikTok Events Manager.'],
    ['googleReviewUrl', 'google_maps_review_url', /^https:\/\/\S+$/i, 'Paste the full https:// link to your Google review page.']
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

  await audit(env, { type: 'owner', name: 'Owner' }, 'settings.updated', changed.join(', ').slice(0, 80), '', clientIp(request));

  /* Menu or campaign changed → tell the search engines, without blocking the save. */
  if (changed.some(c => c.startsWith('campaign'))) {
    void pingIndexNow(env, siteUrl(env), ['/', ...landingsAsPaths()]);
  }

  return ok({ changed }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Orders: full list, dispatch, refund-free corrections, CSV                  */
/* -------------------------------------------------------------------------- */
const ordersList: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const status = url.searchParams.get('status');
  const sql =
    status && /^[0-5]$/.test(status)
      ? 'SELECT * FROM orders WHERE status = ? ORDER BY created_at DESC LIMIT 200'
      : 'SELECT * FROM orders ORDER BY created_at DESC LIMIT 200';
  const stmt = env.DB.prepare(sql);
  const { results } = status && /^[0-5]$/.test(status) ? await stmt.bind(Number(status)).all() : await stmt.all();
  return ok({ orders: results ?? [], statusLabels: STATUS_LABELS }, { cacheSeconds: 0 });
};

const orderDetail: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  const found = await loadOrder(env, String(params.id ?? '').toUpperCase());
  if (!found) throw notFound('That order does not exist.');
  return ok({ order: ticketOrder(found.order, found.items, nextAction(found.order)), raw: found.order }, { cacheSeconds: 0 });
};

const orderAdvance: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ to?: number; riderName?: string; riderPhone?: string }>(request);
  const to = Number(body.to);
  const riderPhone = body.riderPhone ? normalizePhone(body.riderPhone) : '';
  const { order } = await advanceOrder(env, id, to, { type: 'owner', name: 'Owner' }, {
    riderName: String(body.riderName ?? ''),
    riderPhone: riderPhone || '',
    ip: clientIp(request)
  });
  const details = await loadOrder(env, id);
  return ok({ order: ticketOrder(order, details?.items ?? [], nextAction(order)) }, { cacheSeconds: 0 });
};

/** Owner-recorded M-Pesa receipt. Allowed regardless of `offline`, but always uniqueness-guarded. */
const orderReceipt: Handler = async ({ env, request, params }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = String(params.id ?? '').toUpperCase();
  const body = await readJson<{ receipt?: string }>(request);
  const receipt = String(body.receipt ?? '').trim().toUpperCase();
  const order = await markPaid(env, id, {
    receipt,
    source: 'offline',
    actor: { type: 'owner', name: 'Owner' },
    ip: clientIp(request)
  });
  return ok({ status: order.status, receipt: order.receipt }, { cacheSeconds: 0 });
};

const leadsExport: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare('SELECT phone, meat, created_at, source FROM leads ORDER BY id').all<{
    phone: string;
    meat: string;
    created_at: number;
    source: string;
  }>();
  const rows = ['phone,meat,signed_up,source'];
  for (const l of results ?? []) rows.push(`${l.phone},${l.meat},${new Date(l.created_at).toISOString()},${l.source}`);
  await audit(env, { type: 'owner', name: 'Owner' }, 'leads.export', '', `${rows.length - 1} rows`, clientIp(request));
  return new Response(rows.join('\n'), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="perfectbite-leads.csv"',
      'cache-control': 'no-store'
    }
  });
};

const leadsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare('SELECT phone, meat, created_at FROM leads ORDER BY id DESC LIMIT 200').all();
  return ok({ leads: results ?? [] }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Audit log                                                                  */
/* -------------------------------------------------------------------------- */
const auditList: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)));
  const { results } = await env.DB.prepare(
    'SELECT at, actor, action, subject, detail, ip FROM audit_log ORDER BY id DESC LIMIT ?'
  )
    .bind(limit)
    .all();
  return ok({ log: results ?? [] }, { cacheSeconds: 0 });
};

/**
 * Split 100 percentage points across `values` proportionally, with no rounding
 * drift, using the largest-remainder method.
 */
function largestRemainder(values: number[], total: number): number[] {
  if (!total) return values.map(() => 0);
  const exact = values.map(v => (v / total) * 100);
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
/* Reviews: moderation                                                         */
/* -------------------------------------------------------------------------- */
const reviewsList: Handler = async ({ env, request }) => {
  await requireOwner(env, request);
  const { results } = await env.DB.prepare(
    `SELECT r.*, o.customer_name, o.area, o.total
       FROM reviews r JOIN orders o ON o.id = r.order_id
      ORDER BY r.approved ASC, r.created_at DESC
      LIMIT 200`
  ).all<{ approved: number }>();
  const pending = (results ?? []).filter(r => r.approved === 0).length;
  return ok({ reviews: results ?? [], pending }, { cacheSeconds: 0 });
};

/**
 * Approve or hide a review. Un-approving is supported on purpose: the owner
 * should be able to take something down without deleting the record, so the
 * audit trail keeps showing it existed.
 */
const reviewModerate: Handler = async ({ env, request, params, url }) => {
  await requireOwner(env, request);
  assertSameOrigin(request);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('Unknown review.');

  const action = url.searchParams.get('action') ?? 'approve';
  if (!['approve', 'hide', 'delete'].includes(action)) throw badRequest('Unknown action.');

  const row = await env.DB.prepare('SELECT id, order_id, approved FROM reviews WHERE id = ?').bind(id).first();
  if (!row) throw notFound('That review no longer exists.');

  if (action === 'delete') {
    await env.DB.prepare('DELETE FROM reviews WHERE id = ?').bind(id).run();
    await audit(env, { type: 'owner', name: 'Owner' }, 'review.deleted', String(id), '', clientIp(request));
    return ok({ deleted: true }, { cacheSeconds: 0 });
  }

  const approved = action === 'approve' ? 1 : 0;
  await env.DB.prepare('UPDATE reviews SET approved = ?, approved_at = ? WHERE id = ?')
    .bind(approved, approved ? Date.now() : null, id)
    .run();
  await audit(env, { type: 'owner', name: 'Owner' }, approved ? 'review.approved' : 'review.hidden', String(id), '', clientIp(request));

  if (approved) void pingIndexNow(env, siteUrl(env), ['/', ...landingsAsPaths()]);
  return ok({ approved: Boolean(approved) }, { cacheSeconds: 0 });
};

/* -------------------------------------------------------------------------- */
/* Traction: where orders come from                                            */
/* -------------------------------------------------------------------------- */
/**
 * The channel breakdown. `orders.source` is captured from the UTM parameters on
 * the visitor's first page view, so this is the honest answer to "is TikTok
 * worth the effort?" rather than a guess.
 *
 * Orders with no source are reported as "direct / unknown" instead of being
 * dropped: a shop where half the orders have no attribution is telling the
 * owner something important about the WhatsApp word-of-mouth channel.
 */
const traction: Handler = async ({ env, request, url }) => {
  await requireOwner(env, request);
  const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 30) || 30, 1), 365);
  const since = Date.now() - days * 864e5;

  const { results: channels } = await env.DB.prepare(
    `SELECT COALESCE(NULLIF(trim(utm_source), ''), 'direct') AS source,
            COUNT(*) AS orders,
            SUM(total) AS revenue
       FROM orders
      WHERE created_at >= ?
      GROUP BY source
      ORDER BY orders DESC`
  )
    .bind(since)
    .all<{ source: string; orders: number; revenue: number }>();

  const { results: campaigns } = await env.DB.prepare(
    `SELECT utm_campaign AS campaign, COUNT(*) AS orders, SUM(total) AS revenue
       FROM orders
      WHERE created_at >= ? AND utm_campaign IS NOT NULL AND trim(utm_campaign) <> ''
      GROUP BY utm_campaign
      ORDER BY orders DESC
      LIMIT 20`
  )
    .bind(since)
    .all<{ campaign: string; orders: number; revenue: number }>();

  const { results: daily } = await env.DB.prepare(
    `SELECT date(created_at / 1000, 'unixepoch') AS day, COUNT(*) AS orders
       FROM orders
      WHERE created_at >= ?
      GROUP BY day
      ORDER BY day DESC
      LIMIT 90`
  )
    .bind(since)
    .all<{ day: string; orders: number }>();

  const total = (channels ?? []).reduce((n, c) => n + Number(c.orders ?? 0), 0);
  /**
   * Largest-remainder rounding. Rounding each share independently makes the
   * bars add up to 98% or 102%, which looks like a bug to the person reading it.
   * This hands out the leftover points to the channels with the biggest
   * fractional parts, so the breakdown always totals exactly 100.
   */
  const shares = largestRemainder(
    (channels ?? []).map(c => Number(c.orders ?? 0)),
    total
  );
  return ok(
    {
      days,
      totalOrders: total,
      channels: (channels ?? []).map((c, i) => ({
        source: c.source,
        orders: Number(c.orders ?? 0),
        revenue: Number(c.revenue ?? 0),
        share: shares[i] ?? 0
      })),
      campaigns: campaigns ?? [],
      daily: daily ?? []
    },
    { cacheSeconds: 0 }
  );
};

group('/api/admin', [
  ['GET', '/session', session],
  ['POST', '/login', login],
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
  ['GET', '/orders', ordersList],
  ['GET', '/orders/:id', orderDetail],
  ['POST', '/orders/:id/advance', orderAdvance],
  ['POST', '/orders/:id/receipt', orderReceipt],
  ['GET', '/leads', leadsList],
  ['GET', '/leads.csv', leadsExport],
  ['GET', '/audit', auditList],
  ['GET', '/reviews', reviewsList],
  ['POST', '/reviews/:id', reviewModerate],
  ['PUT', '/reviews/:id', reviewModerate],
  ['DELETE', '/reviews/:id', reviewModerate],
  ['GET', '/traction', traction]
]);
