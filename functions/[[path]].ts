/**
 * Cloudflare Pages entry point — one function for the whole site.
 *
 *   /api/*        → the JSON API (`functions/lib/route.ts` dispatcher)
 *   real files    → served by the assets binding (`/assets`, `/fonts`, `/img`, …)
 *   page routes   → edge-rendered public HTML or noindex SPA shell for
 *                   authenticated / session-bound pages (`/staff`, `/admin`, `/track`).
 */
import type { Env } from './lib/types';
import { hasProvisionedOwner, hasSessionSecret } from './lib/crypto';
import { dispatch } from './lib/route';
import { applySecurityHeaders, fail, json } from './lib/http';
import { paystackMode, stkLive } from './lib/paystack';
import { getSettings } from './lib/catalog';
import { buildReadiness, publicReadinessSummary } from './lib/readiness';
import {
  renderMissing,
  renderProductPage,
  renderPublicPage,
  robotsTxt,
  sitemapXml,
} from './lib/render';
import { resolvePublicPage, siteUrl } from './lib/seo';

/* Route modules register themselves on import. */
import './lib/routes/public';
import './lib/routes/track';
import './lib/routes/staff';
import './lib/routes/admin';
import './lib/routes/media';
import './lib/routes/auth';

export interface PagesContext {
  request: Request;
  env: Env & { ASSETS: Fetcher };
  next: () => Promise<Response>;
  params: Record<string, string | string[]>;
}

async function noindex(
  res: Response,
  env: Pick<Env, 'ENVIRONMENT' | 'PREVIEW_FRAME_ALLOW'>,
): Promise<Response> {
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('text/html')) return res;
  const html = (await res.text()).replace(
    '<noscript></noscript>',
    '<meta name="robots" content="noindex, nofollow"><meta name="googlebot" content="noindex, nofollow">',
  );
  const headers = applySecurityHeaders(new Headers(res.headers), env);
  headers.set('cache-control', 'no-store');
  headers.set('x-robots-tag', 'noindex, nofollow');
  return new Response(html, { status: res.status, headers });
}

const xml = (body: string) =>
  new Response(body, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=900',
      'x-content-type-options': 'nosniff',
    },
  });

const ASSET_PREFIX = /^\/(assets|fonts|img)\//;
const ROOT_FILE = /^\/[^/]+\.[a-z0-9]{2,5}$/i;
const PRIVATE_PAGE = /^\/(shop|checkout|staff|admin|track)(\/|$)/;

const CLIENT_ROUTE =
  /^\/(?:$|order\/?$|checkout\/?$|shop\/?$|product\/[^/]+\/?$|track(?:\/[^/]+)?\/?$|staff\/?$|admin(?:\/[^/]+)?\/?$|about\/?$|faq\/?$|contact\/?$)/;

const isClientRoute = (pathname: string): boolean =>
  CLIENT_ROUTE.test(pathname) || Boolean(resolvePublicPage(pathname));

export const onRequest: PagesFunction<Env & { ASSETS: Fetcher }> = async (
  context: PagesContext,
) => {
  const { request, env } = context;
  const url = new URL(request.url);

  /* ---------------------------------------------------------------- API --- */
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/health') {
      let db = 'ok';
      let adminConfigured = false;
      let settings: Record<string, string> = {};
      try {
        await env.DB.prepare('SELECT 1').first();
        adminConfigured = await hasProvisionedOwner(env);
        settings = await getSettings(env);
      } catch {
        db = 'error';
      }
      const sessionConfigured = hasSessionSecret(env);
      const readiness = publicReadinessSummary(buildReadiness(env, settings));
      return json(
        {
          /** Infrastructure health: database reachable + sessions signable. */
          ok: db === 'ok' && sessionConfigured,
          db,
          environment: env.ENVIRONMENT || 'production',
          sessionConfigured,
          adminConfigured,
          paystackLive: stkLive(env),
          paystackMode: paystackMode(env),
          /**
           * Owner-configuration readiness, reported separately from `ok`:
           * `ready: false` with `ok: true` means the build is fine and the
           * owner still has to configure payments and/or a support contact.
           * Issue `kind` says which ("owner-config" vs "deployment").
           */
          readiness,
          time: Date.now(),
        },
        { cacheSeconds: 0 },
      );
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          allow: 'GET, POST, PUT, DELETE, OPTIONS',
          'access-control-allow-origin': url.origin,
          'access-control-allow-headers': 'content-type, x-tracking-token',
          'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
          vary: 'origin',
        },
      });
    }

    try {
      return await dispatch(request, env);
    } catch (err) {
      return fail(err);
    }
  }

  /* ---------------------------------------------- crawler-facing files --- */
  if (request.method === 'GET' || request.method === 'HEAD') {
    const base = siteUrl(env, request);
    if (url.pathname === '/sitemap.xml') {
      return xml(await sitemapXml(env, base));
    }
    if (url.pathname === '/robots.txt') {
      return new Response(await robotsTxt(env, base), {
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          'x-content-type-options': 'nosniff',
        },
      });
    }
  }

  /* -------------------------------------------------------- static files --- */
  if (request.method !== 'GET' && request.method !== 'HEAD') return env.ASSETS.fetch(request);

  if (ASSET_PREFIX.test(url.pathname)) {
    return env.ASSETS.fetch(request);
  }

  if (ROOT_FILE.test(url.pathname) && url.pathname !== '/index.html') {
    const assetRes = await env.ASSETS.fetch(request);
    const assetType = assetRes.headers.get('content-type') ?? '';
    if (assetRes.status < 400 && !assetType.includes('text/html')) {
      return assetRes;
    }
  }

  /* --------------------------------------------------- server-rendered pages --- */
  const origin = siteUrl(env, request);
  const productId = url.pathname.match(/^\/product\/([\w-]+)\/?$/)?.[1];
  const rendered = productId
    ? await renderProductPage(productId, env, env.ASSETS, origin)
    : await renderPublicPage(url.pathname, env, env.ASSETS, origin);

  if (productId && !rendered) {
    const missing = await renderMissing(env, env.ASSETS, origin);
    const headers = applySecurityHeaders(
      new Headers({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=60',
        'x-robots-tag': 'noindex, follow',
      }),
      env,
    );
    return new Response(request.method === 'HEAD' ? null : missing, { status: 404, headers });
  }

  if (rendered) {
    const headers = applySecurityHeaders(
      new Headers({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': `public, max-age=0, s-maxage=${rendered.cacheSeconds}, stale-while-revalidate=600`,
        'x-rendered-by': 'edge',
      }),
      env,
    );
    return new Response(request.method === 'HEAD' ? null : rendered.html, {
      status: rendered.status,
      headers,
    });
  }

  /* Private / session-bound pages (/staff, /admin, /admin/*, /checkout, /track, /track/*, /shop) */
  if (PRIVATE_PAGE.test(url.pathname) && isClientRoute(url.pathname)) {
    const direct = await env.ASSETS.fetch(request);
    if (direct.status >= 200 && direct.status < 300) {
      return noindex(direct, env);
    }
    const shellUrl = new URL('/', url);
    const shell = await env.ASSETS.fetch(
      new Request(shellUrl.toString(), { method: 'GET', headers: request.headers }),
    );
    return noindex(
      new Response(request.method === 'HEAD' ? null : shell.body, {
        status: 200,
        headers: shell.headers,
      }),
      env,
    );
  }

  /* Unknown path → real 404 */
  const missing = await renderMissing(env, env.ASSETS, origin);
  const headers = applySecurityHeaders(
    new Headers({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'x-robots-tag': 'noindex, follow',
    }),
    env,
  );
  return new Response(request.method === 'HEAD' ? null : missing, { status: 404, headers });
};
