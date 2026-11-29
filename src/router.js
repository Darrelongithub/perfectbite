/**
 * Clean URLs via History API, with legacy #hash compatibility.
 *
 *   /                    home
 *   /order               order (/shop redirects here)
 *   /product/:id         product
 *   /checkout            checkout
 *   /track               lookup
 *   /track/:id           tracker (+ ?t=token)
 *   /staff               kitchen
 *   /admin[/:tab]        owner
 *   /about /faq /contact
 */

const LEGACY = {
  home: '/',
  packs: '/order',
  shop: '/order',
  order: '/order',
  how: '/#how',
  cooking: '/#cooking',
  kitchen: '/staff',
  staff: '/staff',
  admin: '/admin',
  checkout: '/checkout',
  track: '/track',
  about: '/about',
  faq: '/faq',
  contact: '/contact',
};

const SECTION_ROUTES = new Set(['/#how', '/#cooking']);

const VALID_ADMIN_TABS = new Set([
  'today',
  'orders',
  'menu',
  'pricing',
  'team',
  'mpesa',
  'audit',
  'settings',
]);

export function parseLocation(pathname = location.pathname, search = location.search) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const parts = clean.split('/').filter(Boolean);

  if (parts.length === 0) return { name: 'home', path: '/' };
  if (parts[0] === 'order' || parts[0] === 'shop') return { name: 'order', path: '/order' };
  if (parts[0] === 'checkout') return { name: 'checkout', path: clean };
  if (parts[0] === 'product') {
    return { name: 'product', arg: decodeURIComponent(parts[1] ?? ''), path: clean };
  }
  if (parts[0] === 'track') {
    return parts[1]
      ? {
          name: 'track',
          arg: decodeURIComponent(parts[1]).toUpperCase(),
          token: params.get('t') ?? '',
          path: clean,
        }
      : { name: 'track', arg: '', token: '', path: '/track' };
  }
  if (parts[0] === 'staff') return { name: 'kitchen', path: clean };
  if (parts[0] === 'admin') {
    const rawTab = parts[1] ?? 'today';
    const tab = rawTab === 'delivery' ? 'pricing' : rawTab;
    if (!VALID_ADMIN_TABS.has(tab)) return { name: 'notFound', path: clean };
    const canonicalPath = tab === 'today' && !parts[1] ? '/admin' : `/admin/${tab}`;
    return { name: 'admin', arg: tab, tab, path: canonicalPath };
  }
  if (parts[0] === 'about') return { name: 'about', path: clean };
  if (parts[0] === 'faq') return { name: 'faq', path: clean };
  if (parts[0] === 'contact') return { name: 'contact', path: clean };
  return { name: 'notFound', path: clean };
}

export const parsePath = parseLocation;

/** Translate any legacy #hash into a real path. Returns null if it is not one. */
export function hashToPath(hash) {
  const raw = hash.replace(/^#\/?/, '');
  if (!raw) return null;

  const product = raw.match(/^product[-/](.+)$/);
  if (product) return `/product/${encodeURIComponent(product[1])}`;

  const track = raw.match(/^track[-/](.+)$/);
  if (track) return `/track/${encodeURIComponent(track[1])}`;

  const admin = raw.match(/^admin[-/](.+)$/);
  if (admin) {
    const tab = admin[1] === 'delivery' ? 'pricing' : admin[1];
    return `/admin/${encodeURIComponent(tab)}`;
  }

  return LEGACY[raw] ?? null;
}

export const TITLES = {
  home: 'Handcrafted 800g Gourmet Sausages in Nairobi',
  order: 'Order your packs',
  product: 'Pack',
  checkout: 'Checkout',
  track: 'Track your order',
  kitchen: 'Order desk',
  admin: 'Admin console',
  about: 'About',
  faq: 'Questions',
  contact: 'Contact',
  notFound: 'Not found',
};

/** Programmatic navigation. Falls back to a hash change where pushState fails. */
export function go(path, { replace = false } = {}) {
  const url = new URL(path, location.origin);
  const current = location.pathname + location.search;
  if (url.pathname + url.search === current) {
    window.dispatchEvent(new PopStateEvent('popstate'));
    return;
  }
  try {
    history[replace ? 'replaceState' : 'pushState']({}, '', url.pathname + url.search);
    window.dispatchEvent(new PopStateEvent('popstate'));
  } catch {
    location.hash = '#' + (LEGACY[path] ?? path);
  }
}

export const isSection = (path) => SECTION_ROUTES.has(path);

/** Intercept in-page links so nothing full-reloads. */
export function installLinkHandler(onNavigate, closeOverlays) {
  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    const anchor = event.target.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href');
    if (!href) return;
    if (
      href.startsWith('tel:') ||
      href.startsWith('mailto:') ||
      href.startsWith('https://') ||
      href.startsWith('http://')
    ) {
      return;
    }
    if (anchor.target === '_blank') return;

    if (href.startsWith('#')) {
      event.preventDefault();
      closeOverlays?.();
      const rawId = href.slice(1);
      const localEl = rawId ? document.getElementById(rawId) : null;
      if (localEl) {
        localEl.scrollIntoView({ behavior: 'smooth' });
        return;
      }
      const path = hashToPath(href);
      if (!path) return;
      if (path.startsWith('/#')) {
        const secId = path.slice(2);
        if (location.pathname !== '/') {
          go('/');
          setTimeout(
            () => document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' }),
            60,
          );
        } else {
          document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' });
        }
        return;
      }
      go(path);
      return;
    }

    if (href.startsWith('/#')) {
      event.preventDefault();
      closeOverlays?.();
      const secId = href.slice(2);
      if (location.pathname === '/' || document.getElementById(secId)) {
        document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' });
      } else {
        go('/');
        setTimeout(
          () => document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' }),
          60,
        );
      }
      onNavigate?.();
      return;
    }

    if (href.startsWith('/')) {
      event.preventDefault();
      closeOverlays?.();
      go(href);
      onNavigate?.();
    }
  });
}
