/**
 * Web Crypto only: no dependencies, no Node built-ins, works in the Workers
 * runtime and in `node --test` (globalThis.crypto is the same Web Crypto API).
 */
import type { AccountRole, Env, Role, SessionPayload } from './types';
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
/* Password hashing, isolated demo policy & provisioned owner accounts        */
/* ------------------------------------------------------------------------- */

export function randomToken(bytes = 24): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Salted SHA-256 of "<salt>:<password>". */
export const hashPin = (salt: string, pin: string): Promise<string> =>
  sha256Hex(`${salt}:${pin}`);

export async function makePin(pin: string): Promise<{ hash: string; salt: string }> {
  const salt = randomToken(8);
  return { hash: await hashPin(salt, pin), salt };
}

/**
 * Known demo/default hashes & salts from `migrations/seeds/0002_demo_seed.sql`
 * (and legacy `0007` revisions). Strictly rejected at runtime unless
 * `isIsolatedDemoMode(env)` is true.
 */
const KNOWN_DEMO_HASHES = new Set([
  'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793', // admin / 0000
  '380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d', // cook / 1111
  '7739fd57c09712a33ac0537d76a7e702b24d24de5c88afe6fbf4c3b1756972dd', // packer / 2222
  '4121eb4fc73df0644075349ea654171fac660a6b443c9e1503f25da7d7347011', // dispatch / 3333
]);

const KNOWN_DEMO_SALTS = new Set([
  'a1b2c3d4e5f60708',
  '9f2c41d1a7b3e650',
  '3b8e05c7d2a91f46',
  'c71a6e93b408d25f',
]);

const WEAK_ADMIN_PASSWORDS = new Set([
  '0000',
  '00000000',
  '1111',
  '11111111',
  '1234',
  '12345678',
  '2540',
  'admin',
  'admin123',
  'administrator',
  'password',
  'password123',
  'perfectbite',
  'qwertyui',
]);

/**
 * Demo credentials are permitted ONLY in an explicitly isolated demo
 * environment (`ENVIRONMENT === "demo"` AND `DEMO_MODE === "true"`).
 * `ENVIRONMENT === "production"` ALWAYS returns `false`, regardless of `DEMO_MODE`.
 */
export function isIsolatedDemoMode(
  env?: Pick<Env, 'ENVIRONMENT' | 'DEMO_MODE'>,
): boolean {
  const envName = String(env?.ENVIRONMENT ?? '').trim().toLowerCase();
  const demoFlag = String(env?.DEMO_MODE ?? '').trim().toLowerCase();
  if (envName === 'production') return false;
  return envName === 'demo' && demoFlag === 'true';
}

export function usernameProblem(username: unknown): string | null {
  const s = typeof username === 'string' ? username.trim() : '';
  if (!s) return 'Enter a username.';
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(s)) {
    return 'Username must be 3 to 32 letters, numbers, dots, dashes or underscores.';
  }
  if (s.toLowerCase() === 'owner') return 'That username is reserved. Choose another.';
  return null;
}

export function accountPasswordProblem(password: unknown): string | null {
  const s = typeof password === 'string' ? password : '';
  if (!s) return 'Enter a password or PIN.';
  if (!/^\S{4,64}$/.test(s)) return 'Password must be 4 to 64 characters with no spaces.';
  return null;
}

/**
 * Administrator password policy: outside isolated demo mode, requires 8–64
 * non-whitespace characters and rejects default/trivial secrets (`0000`, etc.).
 */
export function adminPasswordProblem(
  password: unknown,
  env?: Pick<Env, 'ENVIRONMENT' | 'DEMO_MODE'>,
): string | null {
  const base = accountPasswordProblem(password);
  if (isIsolatedDemoMode(env)) return base;
  const s = typeof password === 'string' ? password : '';
  if (!s) return 'Enter an administrator password.';
  if (!/^\S{8,64}$/.test(s)) {
    return 'Administrator password must be 8 to 64 characters with no spaces.';
  }
  if (WEAK_ADMIN_PASSWORDS.has(s.toLowerCase()) || /^(.)\1+$/.test(s)) {
    return 'Choose a stronger administrator password.';
  }
  return null;
}

export interface AccountRowFull {
  id: string;
  name: string;
  role: Role;
  username: string | null;
  account_role: AccountRole;
  pin_hash: string;
  pin_salt: string;
  active: number;
  revoked: number;
  last_login: number | null;
  created_at: number;
  session_epoch: number;
}

const ACCOUNT_COLS =
  'id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, last_login, created_at, session_epoch';

function normaliseAccountRow(row: Record<string, unknown> | null): AccountRowFull | null {
  if (!row) return null;
  const role = String(row.role ?? 'Staff');
  const accountRole: AccountRole =
    String(row.account_role ?? '').toLowerCase() === 'admin' || role === 'Admin'
      ? 'admin'
      : 'staff';
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    role: role as Role,
    username: row.username ? String(row.username) : null,
    account_role: accountRole,
    pin_hash: String(row.pin_hash ?? ''),
    pin_salt: String(row.pin_salt ?? ''),
    active: Number(row.active ?? 1),
    revoked: Number(row.revoked ?? 0),
    last_login: row.last_login ? Number(row.last_login) : null,
    created_at: Number(row.created_at ?? 0),
    session_epoch: Number(row.session_epoch ?? 0),
  };
}

/**
 * True when an account row uses a known demo/default hash or salt, or when an
 * administrator row still hashes the default `'0000'` secret under any salt.
 */
export async function isDemoOrDefaultAccount(
  row: Pick<AccountRowFull, 'account_role' | 'pin_hash' | 'pin_salt'>,
): Promise<boolean> {
  const hash = String(row.pin_hash ?? '').trim().toLowerCase();
  const salt = String(row.pin_salt ?? '').trim().toLowerCase();
  if (!hash || !salt) return true;
  if (KNOWN_DEMO_HASHES.has(hash) || KNOWN_DEMO_SALTS.has(salt)) return true;
  if (row.account_role === 'admin') {
    if (safeEqual(await hashPin(salt, '0000'), hash)) return true;
  }
  return false;
}

/**
 * Parse and validate `OWNER_PASSWORD_HASH` (`"<hex_salt>:<hex_sha256>"`).
 * Rejects malformed strings, known demo salts/hashes, and `'0000'` hashes.
 */
export async function parseOwnerPasswordHash(
  raw: unknown,
): Promise<{ salt: string; hash: string } | null> {
  const s = String(raw ?? '').trim().toLowerCase();
  const match = /^([0-9a-f]{16,64}):([0-9a-f]{64})$/.exec(s);
  if (!match) return null;
  const salt = match[1]!;
  const hash = match[2]!;
  if (KNOWN_DEMO_SALTS.has(salt) || KNOWN_DEMO_HASHES.has(hash)) return null;
  if (safeEqual(await hashPin(salt, '0000'), hash)) return null;
  return { salt, hash };
}

/**
 * Read-only check for whether at least one valid, non-default owner account is
 * provisioned (via `OWNER_USERNAME` + `OWNER_PASSWORD_HASH` secrets or in D1).
 * Never mutates D1.
 */
export async function hasProvisionedOwner(env: Env): Promise<boolean> {
  if (isIsolatedDemoMode(env)) {
    try {
      const raw = await env.DB.prepare(
        `SELECT ${ACCOUNT_COLS} FROM staff
          WHERE (account_role = 'admin' OR role = 'Admin') AND active = 1 AND revoked = 0
          LIMIT 1`,
      ).first<Record<string, unknown>>();
      const row = normaliseAccountRow(raw);
      return Boolean(row?.pin_hash && row?.pin_salt);
    } catch {
      return false;
    }
  }

  const envUser = String(env.OWNER_USERNAME ?? '').trim().toLowerCase();
  const envHash = String(env.OWNER_PASSWORD_HASH ?? '').trim();
  if (envUser || envHash) {
    if (usernameProblem(envUser) !== null) return false;
    const parsed = await parseOwnerPasswordHash(envHash);
    if (!parsed) return false;
    return true;
  }

  try {
    const { results } = await env.DB.prepare(
      `SELECT ${ACCOUNT_COLS} FROM staff
        WHERE (account_role = 'admin' OR role = 'Admin') AND active = 1 AND revoked = 0`,
    ).all<Record<string, unknown>>();
    for (const raw of results ?? []) {
      const row = normaliseAccountRow(raw);
      if (row && !(await isDemoOrDefaultAccount(row))) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Materialise `OWNER_USERNAME` + `OWNER_PASSWORD_HASH` into D1 when no
 * non-default administrator row exists yet. Never invents default credentials,
 * and fails closed (`503`) if partial/weak env credentials are supplied.
 */
export async function syncProvisionedOwner(env: Env): Promise<void> {
  if (isIsolatedDemoMode(env)) return;

  const envUser = String(env.OWNER_USERNAME ?? '').trim().toLowerCase();
  const envHash = String(env.OWNER_PASSWORD_HASH ?? '').trim();
  if (!envUser && !envHash) return;

  if (usernameProblem(envUser) !== null) {
    throw new ApiError(
      503,
      'Provisioned OWNER_USERNAME is missing or invalid.',
      'owner_misconfigured',
    );
  }
  const parsed = await parseOwnerPasswordHash(envHash);
  if (!parsed) {
    throw new ApiError(
      503,
      'Provisioned OWNER_PASSWORD_HASH is missing, malformed, or uses a prohibited default.',
      'owner_misconfigured',
    );
  }

  const { results } = await env.DB.prepare(
    `SELECT ${ACCOUNT_COLS} FROM staff
      WHERE (account_role = 'admin' OR role = 'Admin') AND active = 1 AND revoked = 0`,
  ).all<Record<string, unknown>>();

  for (const raw of results ?? []) {
    const row = normaliseAccountRow(raw);
    if (row && !(await isDemoOrDefaultAccount(row))) {
      return;
    }
  }

  const existingRaw = await env.DB.prepare(
    `SELECT ${ACCOUNT_COLS} FROM staff
      WHERE username = ? COLLATE NOCASE OR id = ? COLLATE NOCASE
      LIMIT 1`,
  )
    .bind(envUser, envUser)
    .first<Record<string, unknown>>();
  const existing = normaliseAccountRow(existingRaw);

  if (existing) {
    await env.DB.prepare(
      `UPDATE staff
          SET name = COALESCE(NULLIF(trim(name), ''), 'Administrator'),
              role = 'Admin',
              username = ?,
              account_role = 'admin',
              pin_hash = ?,
              pin_salt = ?,
              active = 1,
              revoked = 0,
              session_epoch = COALESCE(session_epoch, 0) + 1
        WHERE id = ?`,
    )
      .bind(envUser, parsed.hash, parsed.salt, existing.id)
      .run();
    return;
  }

  const id = `owner_${randomToken(4)}`;
  await env.DB.prepare(
    `INSERT INTO staff
      (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
     VALUES (?, 'Administrator', 'Admin', ?, 'admin', ?, ?, 1, 0, ?, 1)`,
  )
    .bind(id, envUser, parsed.hash, parsed.salt, Date.now())
    .run();
}

/** Finds an account by username, staff id, or display name (case-insensitive). */
export async function findAccount(env: Env, identifier: string): Promise<AccountRowFull | null> {
  const id = String(identifier ?? '').trim();
  if (!id) return null;
  try {
    const row = await env.DB.prepare(
      `SELECT ${ACCOUNT_COLS} FROM staff
        WHERE username = ? COLLATE NOCASE OR id = ? COLLATE NOCASE OR name = ? COLLATE NOCASE
        LIMIT 1`,
    )
      .bind(id, id, id)
      .first<Record<string, unknown>>();
    return normaliseAccountRow(row);
  } catch {
    return null;
  }
}

export async function verifyAccountPassword(
  row: AccountRowFull,
  password: string,
  env?: Pick<Env, 'ENVIRONMENT' | 'DEMO_MODE'>,
): Promise<boolean> {
  if (!password || !row.pin_hash || !row.pin_salt) return false;
  if (!isIsolatedDemoMode(env)) {
    if (await isDemoOrDefaultAccount(row)) return false;
    if (row.account_role === 'admin' && WEAK_ADMIN_PASSWORDS.has(password.toLowerCase())) {
      return false;
    }
  }
  return safeEqual(await hashPin(row.pin_salt, password), row.pin_hash.toLowerCase());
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

export async function accountFingerprint(row: {
  pin_hash: string;
  session_epoch: number;
}): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`${row.pin_hash}:${row.session_epoch}`),
  );
  return b64urlBytes(new Uint8Array(digest));
}

/* ------------------------------------------------------------------------- */
/* Signed session cookies                                                     */
/* ------------------------------------------------------------------------- */

const COOKIE_STAFF = 'pb_staff';
const COOKIE_OWNER = 'pb_owner';
const SESSION_TTL = 60 * 60 * 8; // 8 hours

export function hasSessionSecret(env: Env): boolean {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16) return true;
  return String(env.ENVIRONMENT ?? '').trim().toLowerCase() === 'development';
}

function sessionSecret(env: Env): string {
  const s = (env.SESSION_SECRET ?? '').trim();
  if (s.length >= 16) return s;
  if (String(env.ENVIRONMENT ?? '').trim().toLowerCase() === 'development') {
    return 'local-dev-only-ephemeral-session-secret-not-for-prod';
  }
  throw new ApiError(
    500,
    'SESSION_SECRET is not configured. Set SESSION_SECRET (32+ random characters) in .dev.vars or Cloudflare Pages secrets.',
    'misconfigured',
  );
}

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
  username: string | null;
  accountRole: AccountRole;
}

export async function requireStaff(env: Env, request: Request): Promise<StaffSession> {
  const s = await readSession(env, COOKIE_STAFF, request);
  if (!s || s.k !== 'staff' || !s.id) throw unauthorized('Sign in again.');
  if (!isIsolatedDemoMode(env) && !(await hasProvisionedOwner(env))) {
    throw unauthorized('Sign in again.');
  }
  let row: AccountRowFull | null = null;
  try {
    const raw = await env.DB.prepare(`SELECT ${ACCOUNT_COLS} FROM staff WHERE id = ?`)
      .bind(s.id)
      .first<Record<string, unknown>>();
    row = normaliseAccountRow(raw);
  } catch {
    row = null;
  }
  if (!row || !row.active || row.revoked || row.account_role === 'admin') {
    throw unauthorized('That login is no longer active.');
  }
  if (!isIsolatedDemoMode(env) && (await isDemoOrDefaultAccount(row))) {
    throw unauthorized('Sign in again.');
  }
  if (!s.fp || !safeEqual(s.fp, await accountFingerprint(row))) {
    throw unauthorized('Sign in again. Your login changed.');
  }
  return {
    staffId: row.id,
    name: row.name,
    role: row.role,
    username: row.username,
    accountRole: row.account_role,
  };
}

export async function requireOwner(
  env: Env,
  request: Request,
): Promise<{ name: string; accountId: string; username?: string }> {
  const s = await readSession(env, COOKIE_OWNER, request);
  if (!s || s.k !== 'owner' || !s.id) throw unauthorized('Sign in as the owner again.');
  if (!isIsolatedDemoMode(env) && !(await hasProvisionedOwner(env))) {
    throw unauthorized('Sign in as the owner again.');
  }

  let row: AccountRowFull | null = null;
  try {
    const raw = await env.DB.prepare(`SELECT ${ACCOUNT_COLS} FROM staff WHERE id = ?`)
      .bind(s.id)
      .first<Record<string, unknown>>();
    row = normaliseAccountRow(raw);
  } catch {
    row = null;
  }
  if (
    row &&
    row.account_role === 'admin' &&
    row.active &&
    !row.revoked &&
    !(
      !isIsolatedDemoMode(env) &&
      (await isDemoOrDefaultAccount(row))
    ) &&
    s.fp &&
    safeEqual(s.fp, await accountFingerprint(row))
  ) {
    return { name: row.name, accountId: row.id, username: row.username ?? undefined };
  }
  throw unauthorized('Sign in as the owner again.');
}

export { COOKIE_OWNER, COOKIE_STAFF, SESSION_TTL };
