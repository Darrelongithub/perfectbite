/**
 * Web Crypto only: no dependencies, no Node built-ins, works in the Workers
 * runtime and in `node --test` (globalThis.crypto is the same Web Crypto API).
 */
import type { Env, SessionPayload, Role } from './types';
import { ApiError, unauthorized } from './http';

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
  const data: BufferSource = typeof input === 'string' ? enc.encode(input) : (input as unknown as BufferSource);
  return toHex(await crypto.subtle.digest('SHA-256', data));
};

const HMAC_ALGO = { name: 'HMAC', hash: 'SHA-256' } as const;
const HMAC_ALGO_512 = { name: 'HMAC', hash: 'SHA-512' } as const;

async function hmacKey(secret: string, hash: 'SHA-256' | 'SHA-512' = 'SHA-256'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), hash === 'SHA-512' ? HMAC_ALGO_512 : HMAC_ALGO, false, [
    'sign',
    'verify'
  ]);
}

/** Lowercase hex HMAC — used for session cookies and Paystack signatures. */
export async function hmacHex(secret: string, message: string, hash: 'SHA-256' | 'SHA-512' = 'SHA-256'): Promise<string> {
  const key = await hmacKey(secret, hash);
  return toHex(await crypto.subtle.sign(hash === 'SHA-512' ? 'HMAC' : 'HMAC', key, enc.encode(message)));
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
  hash: 'SHA-256' | 'SHA-512' = 'SHA-256'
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
/* PIN hashing                                                                */
/* ------------------------------------------------------------------------- */

export function randomToken(bytes = 24): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Salted SHA-256 of "<salt>:<pin>" — matches the hashes precomputed in seeds. */
export const hashPin = (salt: string, pin: string): Promise<string> => sha256Hex(`${salt}:${pin}`);

export async function makePin(pin: string): Promise<{ hash: string; salt: string }> {
  const salt = randomToken(8);
  return { hash: await hashPin(salt, pin), salt };
}

/**
 * OWNER_PIN_HASH accepts three shapes so the owner can paste whatever they
 * have: "<hex>", "sha256:<hex>" (hash of the bare PIN) or "<salt>:<hex>"
 * (hash of "<salt>:<pin>").
 */
export async function verifyOwnerPin(pin: string, env: Env): Promise<boolean> {
  const configured = (env.OWNER_PIN_HASH ?? '').trim();
  if (!configured) {
    // Fail closed in production; in demo mode allow the published 2540.
    return isDemo(env) && pin === '2540';
  }
  if (configured.includes(':')) {
    const [salt, hash] = configured.split(':');
    if (!salt || !hash) return false;
    return safeEqual(await hashPin(salt, pin), hash.toLowerCase());
  }
  const bare = configured.replace(/^sha256:/i, '').toLowerCase();
  return safeEqual(await sha256Hex(pin), bare);
}

export const isDemo = (env: Env): boolean => String(env.DEMO_MODE ?? '').toLowerCase() === 'true';

/* ------------------------------------------------------------------------- */
/* Signed session cookies                                                     */
/* ------------------------------------------------------------------------- */

const COOKIE_STAFF = 'pb_staff';
const COOKIE_OWNER = 'pb_owner';
const SESSION_TTL = 60 * 60 * 8; // 8 hours

function sessionSecret(env: Env): string {
  const s = env.SESSION_SECRET;
  if (s && s.length >= 16) return s;
  if (isDemo(env)) return 'perfectbite-demo-session-secret-do-not-use-in-production';
  throw new ApiError(500, 'SESSION_SECRET is not configured.', 'misconfigured');
}

const b64urlBytes = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const b64url = (s: string): string => b64urlBytes(enc.encode(s));

const unb64url = (s: string): string => {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad + '==='.slice((pad.length + 3) % 4));
  return dec.decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
};

export async function issueSession(env: Env, payload: Omit<SessionPayload, 'exp'>): Promise<string> {
  const full: SessionPayload = { ...payload, exp: Math.floor(Date.now() / 1000) + SESSION_TTL };
  const body = b64url(JSON.stringify(full));
  const sig = (await hmacHex(sessionSecret(env), body)).slice(0, 32);
  return `${body}.${sig}`;
}

export async function readSession(env: Env, cookieName: string, request: Request): Promise<SessionPayload | null> {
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

export function sessionCookie(name: 'staff' | 'owner', value: string, secure = false): string {
  const cookieName = name === 'staff' ? COOKIE_STAFF : COOKIE_OWNER;
  const attrs = [
    `${cookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${SESSION_TTL}`
  ];
  /*
   * Default to *not* Secure, and let the caller opt in on https. The reverse
   * looked safer but behaved worse: every local http test, including this
   * repository's own suites, silently dropped a Secure cookie, so login
   * "succeeded" and the very next request was anonymous. Production is always
   * https, so the flag is always set there (see secureCookie() at each route).
   */
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearCookie(name: 'staff' | 'owner', secure = false): string {
  const cookieName = name === 'staff' ? COOKIE_STAFF : COOKIE_OWNER;
  const attrs = [`${cookieName}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export interface StaffSession {
  staffId: string;
  name: string;
  role: Role;
}

/**
 * What a staff session is bound to: the PIN it was signed in with, plus
 * `session_epoch`.
 *
 * The epoch is the load-bearing half. Pausing clears `active` and resuming sets
 * it back, so binding to the account state would let the original cookie start
 * working again the moment the pause was lifted. The epoch only moves forward
 * on every change to the login, so an older session can never become valid a
 * second time. Hashing keeps the value fixed-length and opaque in the cookie.
 */
export async function staffFingerprint(row: { pin_hash: string; session_epoch: number }): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${row.pin_hash}:${row.session_epoch}`)
  );
  return b64urlBytes(new Uint8Array(digest));
}

export async function requireStaff(env: Env, request: Request): Promise<StaffSession> {
  const s = await readSession(env, COOKIE_STAFF, request);
  if (!s || s.k !== 'staff' || !s.id) throw unauthorized('Sign in to the kitchen again.');
  const row = await env.DB.prepare(
    'SELECT id, name, role, active, revoked, pin_hash, session_epoch FROM staff WHERE id = ?'
  )
    .bind(s.id)
    .first<{ id: string; name: string; role: Role; active: number; revoked: number; pin_hash: string; session_epoch: number }>();
  if (!row || !row.active || row.revoked) throw unauthorized('That login is no longer active.');
  /*
   * The cookie must still describe the credential it was minted from. Pausing,
   * revoking or re-PINing a staff member therefore ends their session at once
   * instead of leaving it live for the rest of its 8 hours.
   *
   * The fingerprint covers the PIN and the session epoch, because the PIN alone
   * is not enough: pausing a login and resuming it leaves the PIN untouched, so
   * a hash-only check would let the old cookie start working again. The epoch
   * only increments, so the original session stays dead for good. A cookie
   * carrying no fingerprint was issued before this check existed, so it is
   * treated as stale rather than trusted.
   */
  if (!s.fp || !safeEqual(s.fp, await staffFingerprint(row))) throw unauthorized('Sign in again. Your login changed.');
  return { staffId: row.id, name: row.name, role: row.role };
}

export async function requireOwner(env: Env, request: Request): Promise<{ name: string }> {
  const s = await readSession(env, COOKIE_OWNER, request);
  if (!s || s.k !== 'owner') throw unauthorized('Sign in as the owner again.');
  return { name: s.name ?? 'Owner' };
}

export { COOKIE_OWNER, COOKIE_STAFF, SESSION_TTL };
