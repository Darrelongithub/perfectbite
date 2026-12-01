/**
 * Catalogue, delivery areas, and settings — the reads the storefront and the
 * owner screens share. Everything money-related is recomputed here from D1;
 * the browser's numbers are never trusted.
 */
import type { AreaRow, Env, ProductRow, PublicProduct } from './types';
import { badRequest } from './http';

export interface SettingsMap {
  [key: string]: string;
}

export async function getSettings(env: Env): Promise<SettingsMap> {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all<{
    key: string;
    value: string;
  }>();
  const out: SettingsMap = {};
  for (const row of results ?? []) out[row.key] = row.value;
  return out;
}

export async function setSetting(
  env: Env,
  key: string,
  value: string,
  isPublic = 0,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, is_public, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, is_public = excluded.is_public, updated_at = excluded.updated_at`,
  )
    .bind(key, value, isPublic, Date.now())
    .run();
}

/**
 * The number the customer is told to call while waiting for the M-Pesa
 * confirmation SMS: the dedicated help line the owner set in /admin/mpesa,
 * otherwise the storefront phone, otherwise WhatsApp. Empty when nothing
 * is configured (callers then hide the line).
 *
 * Kept as a convenience alias: the API publishes this through
 * `contactActions().helpPhone` (functions/lib/readiness.ts), which applies the
 * same chain plus link generation.
 */
export function resolveHelpPhone(settings: Record<string, string>): string {
  return (
    (settings.help_phone ?? '').trim() ||
    (settings.phone ?? '').trim() ||
    (settings.whatsapp ?? '').trim()
  );
}

export async function listProducts(env: Env): Promise<ProductRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM products ORDER BY position, name',
  ).all<ProductRow>();
  return results ?? [];
}

export function toPublicProduct(p: ProductRow): PublicProduct {
  return {
    id: p.id,
    name: p.name,
    short: p.short,
    meat: p.meat,
    price: p.price,
    description: p.description,
    img: p.img,
    tone: p.tone,
    available: p.stock === 1,
    soldOut: p.stock !== 1,
  };
}

export async function listAreas(env: Env, includeInactive = false): Promise<AreaRow[]> {
  const sql = includeInactive
    ? 'SELECT id, name, fee, kind, position, active FROM areas ORDER BY position, name'
    : 'SELECT id, name, fee, kind, position, active FROM areas WHERE active = 1 ORDER BY position, name';
  const { results } = await env.DB.prepare(sql).all<AreaRow>();
  return results ?? [];
}

/* ------------------------------------------------------------------------- */
/* Phone + id normalisation                                                  */
/* ------------------------------------------------------------------------- */

/** Accepts +2547…, 2547…, 07…, 01…, 7… and returns 07XXXXXXXX / 01XXXXXXXX. */
export function normalizePhone(value: unknown): string | null {
  const s = String(value ?? '').replace(/[\s\-().]/g, '');
  if (!s) return null;
  const m = s.match(/^(?:\+?254|0)?([17]\d{8})$/);
  return m && m[1] ? '0' + m[1] : null;
}

/** "1042", "pb-1042", "#PB-1042" → "PB-1042" */
export function normalizeOrderId(value: unknown): string {
  const s = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/^#/, '');
  if (/^\d+$/.test(s)) return 'PB-' + s;
  return s;
}

/* ------------------------------------------------------------------------- */
/* Server-side pricing — the single place money is decided                    */
/* ------------------------------------------------------------------------- */

export interface CartLineInput {
  id: string;
  qty: number;
  note?: string;
}

export interface PricedLine {
  product_id: string;
  name: string;
  price: number;
  qty: number;
  note: string;
}

export interface PricedCart {
  items: PricedLine[];
  subtotal: number;
  settings: SettingsMap;
  /** area is null when the name does not exist (or was deleted mid-checkout) */
  area: AreaRow | null;
}

/**
 * Re-prices a cart strictly from D1. Throws a 400 with a field message if a line
 * is unknown or sold out — so a stale browser can never buy something the owner
 * has marked sold out.
 */
export async function priceCart(
  env: Env,
  lines: CartLineInput[],
  areaName: string,
): Promise<PricedCart> {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw badRequest('Your bag is empty.', { bag: 'Your bag is empty.' });
  }
  if (lines.length > 20) {
    throw badRequest('Too many lines in one bag.', { bag: 'Too many items.' });
  }

  for (const line of lines) {
    if (!line || typeof line.id !== 'string' || !line.id) {
      throw badRequest('Bag item missing.', { bag: 'Bag item missing.' });
    }
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > 20) {
      throw badRequest('Quantity must be between 1 and 20.', {
        bag: 'Quantity must be between 1 and 20.',
      });
    }
  }

  const { results: products } = await env.DB.prepare('SELECT * FROM products').all<ProductRow>();
  const byId = new Map((products ?? []).map((p) => [p.id, p]));

  const items: PricedLine[] = [];
  let subtotal = 0;
  for (const line of lines) {
    const p = byId.get(line.id);
    if (!p) {
      throw badRequest('We no longer sell that item.', {
        bag: 'An item in your bag is no longer sold. Remove it.',
      });
    }
    if (p.stock !== 1) {
      throw badRequest('Sold out.', { bag: `${p.name} is sold out today. Remove it to order.` });
    }
    const note = String(line.note ?? '').slice(0, 120);
    items.push({ product_id: p.id, name: p.name, price: p.price, qty: line.qty, note });
    subtotal += p.price * line.qty;
  }

  const area =
    (await listAreas(env)).find(
      (a) => a.name.toLowerCase() === String(areaName ?? '').trim().toLowerCase(),
    ) ?? null;

  return { items, subtotal, settings: await getSettings(env), area };
}
