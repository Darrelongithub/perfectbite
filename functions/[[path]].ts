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
import {
  merchantFeedXml,
  renderMissing,
  renderProductPage,
  renderPublicPage,
  robotsTxt,
  sitemapXml
} from './lib/render';
import { resolvePublicPage, siteUrl } from './lib/seo';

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

/**
 * Private pages must not be indexed or cached at the edge. The shell ships a
 * placeholder `<noscript>` in `<head>`, which we swap for the real directive
 * here: that keeps `dist/index.html` itself neutral (it is also the fallback for
 * public routes the renderer does not know) while still telling every crawler
 * the truth about /staff, /admin, /checkout and /track.
 */
async function noindex(res: Response): Promise<Response> {
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/html')) return res;
  const html = (await res.text()).replace(
    '<noscript></noscript>',
    '<meta name="robots" content="noindex, nofollow"><meta name="googlebot" content="noindex, nofollow">'
  );
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex, nofollow');
  return new Response(html, { status: res.status, headers });
}

const xml = (body: string) =>
  new Response(body, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=900'
    }
  });

/** Anything served from these prefixes is a static asset, never a page route. */
const ASSET_PREFIX = /^\/(assets|fonts|img)\//;
/** Files that exist on disk at the root. */
const ROOT_FILE = /^\/[^/]+\.[a-z0-9]{2,5}$/i;
/**
 * Top-level routes the build emits as real HTML files (build.mjs). These are the
 * app-shell pages whose content is per-session: /shop, /checkout, /staff,
 * /admin, /track. Serving the file directly keeps them out of the renderer,
 * which must never cache a page that depends on a login.
 */
const PAGE_FILE = /^\/(shop|checkout|staff|admin|track)(\/|$)/;

/**
 * Mirrors parseLocation() in src/router.js. Keep the two in step: a path listed
 * here serves the app shell at 200, and a path missing here is a real 404.
 * `/shop` is the legacy alias the router still accepts.
 */
const CLIENT_ROUTE =
  /^\/(?:$|order\/?$|checkout\/?$|shop\/?$|product\/[^/]+\/?$|track(?:\/[^/]+)?\/?$|staff\/?$|admin(?:\/[^/]+)?\/?$|about\/?$|faq\/?$|contact\/?$|pork-sausages-nairobi\/?$|cheese-sausages-kenya\/?$|choma-packs-nairobi\/?$)/;

const isClientRoute = (pathname: string): boolean =>
  CLIENT_ROUTE.test(pathname) || Boolean(resolvePublicPage(pathname));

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

  /* ---------------------------------------------- crawler-facing files --- */
  /**
   * Generated per request from D1, so a price or stock change is reflected in
   * search and shopping within the cache window instead of needing a redeploy.
   * These are also what makes the shop findable at $0 ad spend.
   */
  if (request.method === 'GET' || request.method === 'HEAD') {
    /**
     * SITE_URL first, request origin second. These files are *consumed
     * elsewhere* — Google fetches the sitemap and the Merchant feed from the
     * internet, and a preview deployment would otherwise advertise
     * `https://<hash>.perfectbite.pages.dev` or `http://127.0.0.1:8788` as the
     * canonical home of a KSh 2,550 product. See siteUrl() in lib/seo.ts.
     */
    const base = siteUrl(env, request);
    if (url.pathname === '/sitemap.xml') {
      return xml(await sitemapXml(env, base));
    }
    if (url.pathname === '/merchant-feed.xml') {
      return xml(await merchantFeedXml(env, base));
    }
    if (url.pathname === '/robots.txt') {
      return new Response(await robotsTxt(env, base), {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' }
      });
    }
    if (url.pathname === `/${String(env.INDEXNOW_KEY ?? '').trim()}.txt` && env.INDEXNOW_KEY) {
      return new Response(String(env.INDEXNOW_KEY), {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' }
      });
    }
  }

  /* -------------------------------------------------------- static files --- */
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);

  if (ASSET_PREFIX.test(url.pathname) || ROOT_FILE.test(url.pathname)) {
    return env.ASSETS.fetch(request);
  }

  /* --------------------------------------------------- server-rendered pages --- */
  /**
   * Public pages are rendered here, at the edge, with real `<h1>`, copy,
   * canonical, Open Graph and JSON-LD, so Googlebot, Bing, WhatsApp, Instagram
   * and TikTok each receive a finished page instead of an empty JS shell.
   *
   * Order matters: this runs BEFORE the assets lookup because Pages' SPA
   * fallback answers *every* unknown path with the bare shell at status 200, so
   * "did the asset exist?" is not a question we can ask. Instead we ask "is this
   * a page we know how to render?", and everything else falls through to the
   * static files below.
   */
  /**
   * Canonical, og:image and the crawlable links all derive from this origin.
   * It must be SITE_URL in production: a preview hostname rendering itself as
   * canonical would ask Google to index a *.pages.dev URL instead of the shop,
   * and every share card would carry a dead preview link.
   */
  const origin = siteUrl(env, request);
  const productId = url.pathname.match(/^\/product\/([\w-]+)\/?$/)?.[1];
  const rendered = productId
    ? await renderProductPage(productId, env, env.ASSETS, origin)
    : await renderPublicPage(url.pathname, env, env.ASSETS, origin, url.search);

  /* An unknown product is a real 404, not a soft 200 that Google will index. */
  if (productId && !rendered) {
    const missing = await renderMissing(env, env.ASSETS, origin);
    return new Response(missing, {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' }
    });
  }

  if (rendered) {
    const headers = new Headers({
      'content-type': 'text/html; charset=utf-8',
      /* short edge cache: prices, stock and reviews change without a deploy */
      'cache-control': `public, max-age=0, s-maxage=${rendered.cacheSeconds}, stale-while-revalidate=600`,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-rendered-by': 'edge'
    });
    return new Response(request.method === 'HEAD' ? null : rendered.html, { status: rendered.status, headers });
  }

  // Everything else: a real file if there is one (dist/shop.html, /checkout…),
  // otherwise the SPA shell, which the client router takes from there.
  if (PAGE_FILE.test(url.pathname)) {
    const direct = await env.ASSETS.fetch(request);
    if (direct.status < 300) return noindex(direct);
  }

  /* Deep private links (/track/PB-1042) have no file on disk. Serve the shell
     ourselves so the noindex headers are guaranteed rather than inherited. */
  if (/^\/track\//.test(url.pathname)) {
    const shell = await env.ASSETS.fetch(new Request(`${origin}/index.html`, { headers: request.headers }));
    return noindex(new Response(request.method === 'HEAD' ? null : shell.body, { status: 200, headers: shell.headers }));
  }

  /*
   * Only routes the client router actually knows get the shell at 200. Pages'
   * SPA fallback answers *every* unknown path with the shell and a 200, which
   * is a soft 404: Google indexes "/definitely-not-a-page" as a real page,
   * ranks the shell, and then competes with the homepage for the same content.
   * Anything else is rendered as a real 404 with the shop's own chrome.
   */
  if (!isClientRoute(url.pathname)) {
    const missing = await renderMissing(env, env.ASSETS, siteUrl(env, request));
    return new Response(request.method === 'HEAD' ? null : missing, {
      status: 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=0, must-revalidate',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'x-robots-tag': 'noindex, follow'
      }
    });
  }

  const shellUrl = new URL('/index.html', url);
  const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), { method: 'GET', headers: request.headers }));
  const headers = new Headers(shell.headers);
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  return new Response(request.method === 'HEAD' ? null : shell.body, { status: 200, headers });
};
