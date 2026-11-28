/** Small HTTP helpers: JSON responses, consistent errors, security & CSP headers. */
import type { Env } from './types';

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  constructor(
    status: number,
    message: string,
    code = 'bad_request',
    fields?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) =>
  new ApiError(400, message, 'bad_request', fields);
export const unauthorized = (message = 'Please sign in again.') =>
  new ApiError(401, message, 'unauthorized');
export const forbidden = (message = 'That action is not allowed.') =>
  new ApiError(403, message, 'forbidden');
export const notFound = (message = 'We could not find that.') =>
  new ApiError(404, message, 'not_found');
export const conflict = (message: string, fields?: Record<string, string>) =>
  new ApiError(409, message, 'conflict', fields);
export const tooMany = (message: string) => new ApiError(429, message, 'rate_limited');

/**
 * Narrowly-scoped Content Security Policy shared between `public/_headers` and
 * edge-rendered HTML responses in `functions/[[path]].ts`:
 *  - Scripts: `'self'` + optional GA4 (`googletagmanager.com`), Meta Pixel
 *    (`connect.facebook.net`), and TikTok Pixel (`analytics.tiktok.com`).
 *    No `'unsafe-inline'` or `'unsafe-eval'`.
 *  - Connections / beacons: `'self'` + GA4, Meta, and TikTok measurement endpoints.
 *  - Embedded cooking clips: YouTube (`youtube-nocookie.com`, `youtube.com`),
 *    TikTok (`www.tiktok.com`), and Instagram (`www.instagram.com`).
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "object-src 'none'",
  "script-src 'self' https://www.googletagmanager.com https://connect.facebook.net https://analytics.tiktok.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.google-analytics.com https://www.facebook.com https://analytics.tiktok.com",
  "font-src 'self'",
  "connect-src 'self' https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com https://www.facebook.com https://analytics.tiktok.com",
  "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com https://player.vimeo.com https://www.tiktok.com https://www.instagram.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export const HTML_SECURITY_HEADERS: Record<string, string> = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
  'content-security-policy': CONTENT_SECURITY_POLICY,
};

export function isSandboxPreviewFrame(
  env?: Pick<Env, 'ENVIRONMENT' | 'PREVIEW_FRAME_ALLOW'>,
): boolean {
  return (
    String(env?.PREVIEW_FRAME_ALLOW ?? '').trim().toLowerCase() === 'true' &&
    String(env?.ENVIRONMENT ?? '').trim().toLowerCase() !== 'production'
  );
}

export function applySecurityHeaders(
  headers: Headers,
  env?: Pick<Env, 'ENVIRONMENT' | 'PREVIEW_FRAME_ALLOW'>,
): Headers {
  for (const [k, v] of Object.entries(HTML_SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (isSandboxPreviewFrame(env)) {
    headers.delete('x-frame-options');
    const csp = headers.get('content-security-policy') ?? CONTENT_SECURITY_POLICY;
    headers.set(
      'content-security-policy',
      csp.replace(/;\s*frame-ancestors\s+'none'/i, ''),
    );
  }
  return headers;
}

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};

export function json(
  body: unknown,
  init: ResponseInit & { cacheSeconds?: number } = {},
): Response {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(BASE_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  if (init.cacheSeconds === 0) {
    headers.set('cache-control', 'no-store');
  } else if (init.cacheSeconds) {
    headers.set('cache-control', `public, max-age=${init.cacheSeconds}`);
  }
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function ok(
  body: Record<string, unknown> = {},
  init: ResponseInit & { cacheSeconds?: number } = {},
) {
  return json({ ok: true, ...body }, init);
}

/** Consistent error envelope. Never includes stack traces or SQL. */
export function fail(err: unknown): Response {
  if (err instanceof ApiError) {
    return json(
      {
        ok: false,
        error: err.message,
        code: err.code,
        ...(err.fields ? { fields: err.fields } : {}),
      },
      { status: err.status, cacheSeconds: 0 },
    );
  }
  console.error('unhandled api error', err);
  return json(
    { ok: false, error: 'Something went wrong on our side.', code: 'server_error' },
    { status: 500, cacheSeconds: 0 },
  );
}

/** Sliding alias so handlers read cleanly. */
export const handle = fail;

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

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '0.0.0.0';
}

/**
 * CSRF protection on top of SameSite cookies: state-changing requests with an
 * `Origin` header must match the exact request origin.
 *
 * In explicitly gated local development (`ENVIRONMENT === 'development'` bound
 * to a loopback socket behind a dev reverse proxy), `x-forwarded-host` is also
 * checked so local preview tunnels work without opening any wildcard or
 * localhost bypass in production.
 */
export function assertSameOrigin(
  request: Request,
  env?: Pick<Env, 'ENVIRONMENT' | 'SITE_URL' | 'SITE_ORIGIN'>,
): void {
  const origin = request.headers.get('origin');
  if (!origin) return;

  let reqUrl: URL;
  let originUrl: URL;
  try {
    reqUrl = new URL(request.url);
    originUrl = new URL(origin);
  } catch {
    throw forbidden('Bad origin.');
  }

  const configuredSite = String(env?.SITE_URL || env?.SITE_ORIGIN || '').trim();
  if (configuredSite) {
    try {
      const siteOrigin = new URL(configuredSite).origin;
      if (originUrl.origin === siteOrigin) return;
    } catch {
      /* ignore malformed SITE_URL and fall back to request origin */
    }
  }

  // Exact origin match (protocol + host + port)
  if (originUrl.origin === reqUrl.origin) return;

  // Dev-origin exceptions (loopback & sandbox preview proxy) are strictly gated
  // to non-production local/demo preview modes.
  const envMode = String(env?.ENVIRONMENT ?? '').trim().toLowerCase();
  const isNonProdDev =
    (envMode === 'development' || envMode === 'demo') &&
    (isLoopbackHost(reqUrl.hostname) || reqUrl.hostname.endsWith('.e2b.app'));
  if (isNonProdDev) {
    if (
      originUrl.host === reqUrl.host ||
      isLoopbackHost(originUrl.hostname) ||
      originUrl.hostname.endsWith('.e2b.app')
    ) {
      return;
    }
    const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    const fwdProto =
      request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
      originUrl.protocol.replace(':', '');
    if (fwdHost && originUrl.origin === `${fwdProto}://${fwdHost}`) {
      return;
    }
  }

  throw forbidden('Cross-site request blocked.');
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}
