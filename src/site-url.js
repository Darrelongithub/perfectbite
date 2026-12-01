/**
 * The single place the public origin is decided.
 *
 * Every absolute URL the storefront publishes (canonical links, Open Graph and
 * Twitter images, `sitemap.xml`, `robots.txt` and the `@id`/`url`/`offers.url`
 * values in JSON-LD) is built from this origin, so they can never disagree with
 * each other.
 *
 * Resolution order:
 *   1. `SITE_URL` (or the legacy `SITE_ORIGIN`) when it is a real http(s) origin.
 *      This is the supported way to pin the origin, and the only way to keep it
 *      stable on a deployment that is reachable through several hostnames.
 *   2. The request's own origin, but only for a real public host. Loopback and
 *      sandbox preview hostnames are ignored so a local dev run or an in-editor
 *      preview can never leak into a canonical or the sitemap.
 *   3. The Cloudflare Pages origin this project currently deploys to.
 *
 * No domain is hardcoded beyond the deployment origin the project already
 * publishes, and nothing here guesses at a domain the business does not own.
 *
 * Plain ES module with no imports, so the edge renderer, the browser bundle and
 * the test suite all run the same implementation.
 */

/** The Cloudflare Pages project origin (`perfectbite.pages.dev`). */
export const DEFAULT_PUBLIC_ORIGIN = 'https://perfectbite.pages.dev';

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|::1)$/i;
const PREVIEW_HOST = /\.(e2b\.app|local|localhost)$/i;

/** True for hostnames that must never appear in a published URL. */
export function isLocalOrPreviewHost(hostname) {
  const host = String(hostname ?? '')
    .trim()
    .toLowerCase();
  if (!host) return true;
  return LOOPBACK_HOST.test(host) || PREVIEW_HOST.test(host);
}

/** `https://example.com/` → `https://example.com`; anything unusable → `''`. */
export function normaliseOrigin(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  return url.origin;
}

/**
 * @param {{configured?: string, requestUrl?: string}} input
 * @returns {string} a bare origin, never with a trailing slash
 */
export function resolvePublicOrigin({ configured = '', requestUrl = '' } = {}) {
  const pinned = normaliseOrigin(configured);
  if (pinned) return pinned;

  if (requestUrl) {
    try {
      const url = new URL(requestUrl);
      if (!isLocalOrPreviewHost(url.hostname)) return url.origin;
    } catch {
      /* fall through to the deployment origin */
    }
  }

  return DEFAULT_PUBLIC_ORIGIN;
}
