/** Small HTTP helpers: JSON responses, consistent errors, security headers. */

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  constructor(status: number, message: string, code = 'bad_request', fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) =>
  new ApiError(400, message, 'bad_request', fields);
export const unauthorized = (message = 'Please sign in again.') => new ApiError(401, message, 'unauthorized');
export const forbidden = (message = 'That action is not allowed.') => new ApiError(403, message, 'forbidden');
export const notFound = (message = 'We could not find that.') => new ApiError(404, message, 'not_found');
export const conflict = (message: string, fields?: Record<string, string>) =>
  new ApiError(409, message, 'conflict', fields);
export const tooMany = (message: string) => new ApiError(429, message, 'rate_limited');

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY'
};

export function json(body: unknown, init: ResponseInit & { cacheSeconds?: number } = {}): Response {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(BASE_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  if (init.cacheSeconds === 0) {
    headers.set('cache-control', 'no-store');
  } else if (init.cacheSeconds) {
    headers.set('cache-control', `public, max-age=${init.cacheSeconds}`);
  }
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function ok(body: Record<string, unknown> = {}, init: ResponseInit & { cacheSeconds?: number } = {}) {
  return json({ ok: true, ...body }, init);
}

/** Consistent error envelope. Never includes stack traces or SQL. */
export function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    return json(
      { ok: false, error: err.message, code: err.code, ...(err.fields ? { fields: err.fields } : {}) },
      { status: err.status, cacheSeconds: 0 }
    );
  }
  console.error('unhandled api error', err);
  return json({ ok: false, error: 'Something went wrong on our side.', code: 'server_error' }, { status: 500, cacheSeconds: 0 });
}

/** Sliding alias so handlers read cleanly. */
export const handle = fail;

/**
 * Every caller destructures the result (`const { pin } = body`), so the body
 * must be an object. `JSON.parse` will happily return null, an array, a string
 * or a number for perfectly valid JSON — and `null.pin` is a TypeError, which
 * surfaced as a 500 on nearly every public POST endpoint. Rejecting non-object
 * bodies here fixes the whole class at one choke point rather than at each
 * handler, where the next handler added would forget.
 */
export async function readJson<T>(request: Request): Promise<T> {
  const type = request.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) throw badRequest('Send JSON.');
  const text = await request.text();
  if (text.length > 200_000) throw badRequest('That request is too large.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw badRequest('That request was not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw badRequest('Send a JSON object.');
  }
  return parsed as T;
}

/**
 * CSRF belt-and-braces on top of SameSite=Strict cookies: a state-changing
 * request must not claim a foreign origin.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  if (!origin) return; // same-origin fetches may omit it entirely
  let host = '';
  try {
    host = new URL(request.url).host;
  } catch {
    /* ignore */
  }
  let originHost = '';
  try {
    originHost = new URL(origin).host;
  } catch {
    throw forbidden('Bad origin.');
  }
  if (originHost !== host && !isLocalHost(originHost)) throw forbidden('Cross-site request blocked.');
}

function isLocalHost(host: string): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || /\.e2b\.app$/.test(host);
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}
