/**
 * Web Crypto only: no dependencies, no Node built-ins, works in the Workers
 * runtime and in `node --test` (globalThis.crypto is the same Web Crypto API).
 */
import type { Env, OwnerCredentialRow, Role, SessionPayload } from './types';
import { ApiError, conflict, unauthorized } from './http';

const enc = new TextEncoder();
const dec = new TextDecoder();

export const toHex = (buf: ArrayBuffer | Uint8Array): string => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
};

export function fromHex(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 || /[^0-9a-f]/.test(clean)) throw new Error('bad hex');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const sha256Hex = async (input: string | Uint8Array): Promise<string> => {
  const data: BufferSource =
    typeof input === 'string' ? enc.encode(input) : (input as unknown as BufferSource);
  return toHex(await crypto.subtle.digest('SHA-256', data));
};

const HMAC_ALGO = { name: 'HMAC', hash: 'SHA-256' } as const;
const HMAC_ALGO_512 = { name: 'HMAC', hash: 'SHA-512' } as const;

async function hmacKey(
  secret: string,
  hash: 'SHA-256' | 'SHA-512' = 'SHA-256',
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    hash === 'SHA-512' ? HMAC_ALGO_512 : HMAC_ALGO,
    false,
    ['sign', 'verify'],
  );
}

/** Lowercase hex HMAC — used for session cookies and Paystack signatures. */
export async function hmacHex(
  secret: string,
  message: string,
  hash: 'SHA-256' | 'SHA-512' = 'SHA-256',
): Promise<string> {
  const key = await hmacKey(secret, hash);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

/** Timing-safe string compare without early exit. */
export function safeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  return diff === 0;
}

export async function verifyHmacHex(
  secret: string,
  message: string,
  signatureHex: string,
  hash: 'SHA-256' | 'SHA-512' = 'SHA-256',
): Promise<boolean> {
  let expected: string;
  try {
    expected = await hmacHex(secret, message, hash);
  } catch {
    return false;
  }
  return safeEqual(expected, signatureHex.trim().toLowerCase());
}

/* ------------------------------------------------------------------------- */
/* PIN hashing & Owner credentials                                            */
/* ------------------------------------------------------------------------- */

export function randomToken(bytes = 24): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Salted SHA-256 of "<salt>:<pin>" — matches `tools/pin-hash.mjs`. */
export const hashPin = (salt: string, pin: string): Promise<string> =>
  sha256Hex(`${salt}:${pin}`);

export async function makePin(pin: string): Promise<{ hash: string; salt: string }> {
  const salt = randomToken(8);
  return { hash: await hashPin(salt, pin), salt };
}

/**
 * Pitch/demo mode is strictly opt-in (`DEMO_MODE === "true"`) and hard-blocked
 * whenever `ENVIRONMENT === "production"`, so production can never expose demo
 * PINs or demo reset/approval endpoints.
 */
export function isDemo(env: Env): boolean {
  if (String(env.ENVIRONMENT ?? '').trim().toLowerCase() === 'production') return false;
  return String(env.DEMO_MODE ?? '').trim().toLowerCase() === 'true';
}

export interface OwnerCredentialState {
  configured: boolean;
  source: 'database' | 'env' | 'demo' | 'none';
  salt: string;
  hash: string;
  epoch: number;
}

export async function getOwnerCredentialState(env: Env): Promise<OwnerCredentialState> {
  try {
    const row = await env.DB.prepare(
      'SELECT id, pin_hash, pin_salt, session_epoch, updated_at FROM owner_credentials WHERE id = 1',
    ).first<OwnerCredentialRow>();
    if (row && row.pin_hash && row.pin_salt) {
      return {
        configured: true,
        source: 'database',
        salt: row.pin_salt,
        hash: row.pin_hash.toLowerCase(),
        epoch: row.session_epoch ?? 1,
      };
    }
  } catch {
    /* table absent before migration 0006 — fall through to env */
  }

  const configured = (env.OWNER_PIN_HASH ?? '').trim();
  if (configured) {
    if (configured.includes(':') && !/^sha256:/i.test(configured)) {
      const [salt, hash] = configured.split(':');
      if (salt && hash && /^[0-9a-f]{64}$/i.test(hash)) {
        return { configured: true, source: 'env', salt, hash: hash.toLowerCase(), epoch: 1 };
      }
    }
    const bare = configured.replace(/^sha256:/i, '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(bare)) {
      return { configured: true, source: 'env', salt: '', hash: bare, epoch: 1 };
    }
  }

  if (isDemo(env)) {
    return {
      configured: true,
      source: 'demo',
      salt: '',
      hash: await sha256Hex('2540'),
      epoch: 1,
    };
  }

  return { configured: false, source: 'none', salt: '', hash: '', epoch: 0 };
}

export function ownerPinProblem(pin: unknown): string | null {
  const s = typeof pin === 'string' ? pin : '';
  if (!s) return 'Enter a PIN.';
  if (!/^\S{4,32}$/.test(s)) return 'PIN must be 4 to 32 characters with no spaces.';
  return null;
}

/**
 * Verifies the owner PIN against `owner_credentials` in D1 first, then
 * `OWNER_PIN_HASH` in env (`<salt>:<hex>`, `sha256:<hex>`, or bare hex).
 * Fails closed when neither is configured — there is no default PIN.
 */
export async function verifyOwnerPin(pin: string, env: Env): Promise<boolean> {
  if (!pin || typeof pin !== 'string') return false;
  const state = await getOwnerCredentialState(env);
  if (!state.configured) return false;
  if (state.salt) {
    return safeEqual(await hashPin(state.salt, pin), state.hash);
  }
  return safeEqual(await sha256Hex(pin), state.hash);
}

export async function ownerFingerprint(env: Env): Promise<string> {
  const state = await getOwnerCredentialState(env);
  if (!state.configured) return '';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`owner:${state.source}:${state.hash}:${state.epoch}`),
  );
  return b64urlBytes(new Uint8Array(digest));
}

export async function setupOwnerPin(pin: string, env: Env): Promise<void> {
  const state = await getOwnerCredentialState(env);
  if (state.configured) {
    throw conflict('Owner PIN is already configured. Sign in with your existing PIN.');
  }
  const { hash, salt } = await makePin(pin);
  try {
    await env.DB.prepare(
      'INSERT INTO owner_credentials (id, pin_hash, pin_salt, session_epoch, updated_at) VALUES (1, ?, ?, 1, ?)',
    )
      .bind(hash, salt, Date.now())
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint/i.test(msg)) {
      throw conflict('Owner PIN is already configured. Sign in with your existing PIN.');
    }
    throw err;
  }
}

export async function rotateOwnerPin(
  currentPin: string,
  newPin: string,
  env: Env,
): Promise<{ ok: boolean }> {
  if (!(await verifyOwnerPin(currentPin, env))) {
    return { ok: false };
  }
  const { hash, salt } = await makePin(newPin);
  await env.DB.prepare(
    `INSERT INTO owner_credentials (id, pin_hash, pin_salt, session_epoch, updated_at)
     VALUES (1, ?, ?, 2, ?)
     ON CONFLICT(id) DO UPDATE SET
       pin_hash = excluded.pin_hash,
       pin_salt = excluded.pin_salt,
       session_epoch = owner_credentials.session_epoch + 1,
       updated_at = excluded.updated_at`,
  )
    .bind(hash, salt, Date.now())
    .run();
  return { ok: true };
}

/* ------------------------------------------------------------------------- */
/* Signed session cookies                                                     */
/* ------------------------------------------------------------------------- */

const COOKIE_STAFF = 'pb_staff';
const COOKIE_OWNER = 'pb_owner';
const SESSION_TTL = 60 * 60 * 8; // 8 hours

export function hasSessionSecret(env: Env): boolean {
  return Boolean(env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16);
}

function sessionSecret(env: Env): string {
  const s = (env.SESSION_SECRET ?? '').trim();
  if (s.length >= 16) return s;
  if (isDemo(env)) return 'demo-only-ephemeral-session-secret-not-for-prod';
  throw new ApiError(
    500,
    'SESSION_SECRET is not configured. Set SESSION_SECRET (32+ random characters) in .dev.vars or Cloudflare Pages secrets.',
    'misconfigured',
  );
}

const b64urlBytes = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const b64url = (s: string): string => b64urlBytes(enc.encode(s));

const unb64url = (s: string): string => {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad + '==='.slice((pad.length + 3) % 4));
  return dec.decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

export async function issueSession(
  env: Env,
  payload: Omit<SessionPayload, 'exp'>,
): Promise<string> {
  const full: SessionPayload = { ...payload, exp: Math.floor(Date.now() / 1000) + SESSION_TTL };
  const body = b64url(JSON.stringify(full));
  const sig = (await hmacHex(sessionSecret(env), body)).slice(0, 32);
  return `${body}.${sig}`;
}

export async function readSession(
  env: Env,
  cookieName: string,
  request: Request,
): Promise<SessionPayload | null> {
  const raw = parseCookie(request.headers.get('cookie') ?? '', cookieName);
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig) return null;
  let expected: string;
  try {
    expected = (await hmacHex(sessionSecret(env), body)).slice(0, 32);
  } catch {
    return null;
  }
  if (!safeEqual(expected, sig)) return null;
  try {
    const payload = JSON.parse(unb64url(body)) as SessionPayload;
    if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookie(header: string, name: string): string | null {
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export interface CookieOptions {
  secure?: boolean;
  iframePreview?: boolean;
}

export function cookieOptions(
  request: Request,
  env?: Pick<Env, 'ENVIRONMENT' | 'PREVIEW_FRAME_ALLOW'>,
): CookieOptions {
  const https =
    new URL(request.url).protocol === 'https:' ||
    (request.headers.get('x-forwarded-proto') ?? '').toLowerCase().includes('https');
  const iframePreview =
    https &&
    String(env?.PREVIEW_FRAME_ALLOW ?? '').trim().toLowerCase() === 'true' &&
    String(env?.ENVIRONMENT ?? '').trim().toLowerCase() !== 'production';
  return { secure: https, iframePreview };
}

export function sessionCookie(
  name: 'staff' | 'owner',
  value: string,
  opts: boolean | CookieOptions = false,
): string {
  const cookieName = name === 'staff' ? COOKIE_STAFF : COOKIE_OWNER;
  const o: CookieOptions = typeof opts === 'boolean' ? { secure: opts } : opts;
  const sameSite = o.iframePreview ? 'SameSite=None; Partitioned' : 'SameSite=Strict';
  const attrs = [
    `${cookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    sameSite,
    `Max-Age=${SESSION_TTL}`,
  ];
  if (o.secure || o.iframePreview) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearCookie(
  name: 'staff' | 'owner',
  opts: boolean | CookieOptions = false,
): string {
  const cookieName = name === 'staff' ? COOKIE_STAFF : COOKIE_OWNER;
  const o: CookieOptions = typeof opts === 'boolean' ? { secure: opts } : opts;
  const sameSite = o.iframePreview ? 'SameSite=None; Partitioned' : 'SameSite=Strict';
  const attrs = [`${cookieName}=`, 'Path=/', 'HttpOnly', sameSite, 'Max-Age=0'];
  if (o.secure || o.iframePreview) attrs.push('Secure');
  return attrs.join('; ');
}

export interface StaffSession {
  staffId: string;
  name: string;
  role: Role;
}

export async function staffFingerprint(row: {
  pin_hash: string;
  session_epoch: number;
}): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${row.pin_hash}:${row.session_epoch}`),
  );
  return b64urlBytes(new Uint8Array(digest));
}

export async function requireStaff(env: Env, request: Request): Promise<StaffSession> {
  const s = await readSession(env, COOKIE_STAFF, request);
  if (!s || s.k !== 'staff' || !s.id) throw unauthorized('Sign in to the kitchen again.');
  const row = await env.DB.prepare(
    'SELECT id, name, role, active, revoked, pin_hash, session_epoch FROM staff WHERE id = ?',
  )
    .bind(s.id)
    .first<{
      id: string;
      name: string;
      role: Role;
      active: number;
      revoked: number;
      pin_hash: string;
      session_epoch: number;
    }>();
  if (!row || !row.active || row.revoked) throw unauthorized('That login is no longer active.');
  if (!s.fp || !safeEqual(s.fp, await staffFingerprint(row))) {
    throw unauthorized('Sign in again. Your login changed.');
  }
  return { staffId: row.id, name: row.name, role: row.role };
}

export async function requireOwner(env: Env, request: Request): Promise<{ name: string }> {
  const s = await readSession(env, COOKIE_OWNER, request);
  if (!s || s.k !== 'owner') throw unauthorized('Sign in as the owner again.');
  const fp = await ownerFingerprint(env);
  if (!fp || !s.fp || !safeEqual(s.fp, fp)) {
    throw unauthorized('Sign in as the owner again.');
  }
  return { name: s.name ?? 'Owner' };
}

export { COOKIE_OWNER, COOKIE_STAFF, SESSION_TTL };
