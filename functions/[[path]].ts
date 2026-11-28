/**
 * Cloudflare Pages entry point — one function for the whole site.
 *
 *   /api/*        → the JSON API (functions/lib/route.ts dispatcher)
 *   real files    → served by the assets binding (/assets, /fonts, /img, …)
 *   page routes   → the SPA shell, with a real 200 (never a redirect chain),
 *                   so /shop, /track/PB-1042 and /admin/campaign all work when
 *                   typed, refreshed or shared.
 *
 * `env.ASSETS` is the Pages assets fetcher; using it (rather than relying on
 * `_redirects` splats) is what makes trailing slashes and deep links behave
 * identically in local dev and in production.
 */
import type { Env } from './lib/types';
import { dispatch } from './lib/route';
import { fail, json } from './lib/http';

/* Route modules register themselves on import. */
import './lib/routes/public';
import './lib/routes/track';
import './lib/routes/staff';
import './lib/routes/admin';
import './lib/routes/media';

export interface PagesContext {
  request: Request;
  env: Env & { ASSETS: Fetcher };
  next: () => Promise<Response>;
  params: Record<string, string | string[]>;
}

/** Anything served from these prefixes is a static asset, never a page route. */
const ASSET_PREFIX = /^\/(assets|fonts|img)\//;
/** Files that exist on disk at the root. */
const ROOT_FILE = /^\/[^/]+\.[a-z0-9]{2,5}$/i;

export const onRequest: PagesFunction<Env & { ASSETS: Fetcher }> = async (context: PagesContext) => {
  const { request, env } = context;
  const url = new URL(request.url);

  /* ---------------------------------------------------------------- API --- */
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/health') {
      let db = 'ok';
      try {
        await env.DB.prepare('SELECT 1').first();
      } catch {
        db = 'error';
      }
      return json({ ok: db === 'ok', db, demoMode: String(env.DEMO_MODE) === 'true', time: Date.now() });
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          allow: 'GET, POST, PUT, DELETE, OPTIONS',
          'access-control-allow-origin': url.origin,
          'access-control-allow-headers': 'content-type, x-tracking-token',
          'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
          vary: 'origin'
        }
      });
    }

    try {
      return await dispatch(request, env);
    } catch (err) {
      return fail(err);
    }
  }

  /* -------------------------------------------------------- static files --- */
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);

  if (ASSET_PREFIX.test(url.pathname) || ROOT_FILE.test(url.pathname)) {
    return env.ASSETS.fetch(request);
  }

  // A real page file (dist/shop.html etc.) is served directly when it exists…
  const direct = await env.ASSETS.fetch(request);
  if (direct.status < 300) return direct;

  // …otherwise this is a client route: return the shell with a clean 200.
  const shellUrl = new URL('/index.html', url);
  const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), { method: 'GET', headers: request.headers }));
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  return new Response(request.method === 'HEAD' ? null : shell.body, { status: 200, headers });
};
