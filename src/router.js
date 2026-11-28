/**
 * Clean URLs via History API, with a compatibility layer for every legacy
 * #hash link the design reference used.
 *
 *   /                    home            #home
 *   /shop                shop            #packs
 *   /product/:id         product         #product-classic
 *   /checkout            checkout        #checkout
 *   /track               lookup          #track
 *   /track/:id           tracker         #track-PB-1042   (+ ?t=token)
 *   /staff               kitchen         #kitchen
 *   /admin[/:tab]        owner           #admin, #admin-menu
 *   /about /faq /contact
 */

const LEGACY = {
  home: '/',
  packs: '/order',
  shop: '/order',
  order: '/order',
  how: '/#how',
  choose: '/#choose',
  cooking: '/#cooking',
  meats: '/#meats',
  kitchen: '/staff',
  staff: '/staff',
  admin: '/admin',
  checkout: '/checkout',
  track: '/track',
  about: '/about',
  faq: '/faq',
  contact: '/contact'
};

const SECTION_ROUTES = new Set(['/#how', '/#choose', '/#cooking', '/#meats']);

/**
 * Programmatic landing pages. Each targets a distinct search intent, so each
 * gets its own route name (and therefore its own page title and view) rather
 * than being a query string on the homepage.
 */
export const LANDING_ROUTES = {
  'pork-sausages-nairobi': 'landing:pork-sausages-nairobi',
  'cheese-sausages-kenya': 'landing:cheese-sausages-kenya',
  'choma-packs-nairobi': 'landing:choma-packs-nairobi'
};

export function parseLocation(pathname = location.pathname, search = location.search) {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  const parts = clean.split('/').filter(Boolean);

  if (parts.length === 0) return { name: 'home', path: '/' };

  /* Fast repeat-buyer menu. */
  if (parts[0] === 'order') return { name: 'order', path: '/order' };

  /* Programmatic SEO landing pages. */
  if (parts.length === 1 && LANDING_ROUTES[parts[0]]) {
    return { name: 'landing', landing: parts[0], path: clean };
  }

  /* /shop was the old packs anchor; /order is where it belongs now. */
  if (parts[0] === 'shop') return { name: 'order', path: '/order' };
  if (parts[0] === 'checkout') return { name: 'checkout', path: clean };
  if (parts[0] === 'product') return { name: 'product', arg: decodeURIComponent(parts[1] ?? ''), path: clean };
  if (parts[0] === 'track') {
    return parts[1]
      ? { name: 'track', arg: decodeURIComponent(parts[1]).toUpperCase(), token: params.get('t') ?? '', path: clean }
      : { name: 'track', arg: '', token: '', path: '/track' };
  }
  if (parts[0] === 'staff') return { name: 'kitchen', path: clean };
  if (parts[0] === 'admin') return { name: 'admin', arg: parts[1] ?? 'today', path: clean };
  if (parts[0] === 'about') return { name: 'about', path: clean };
  if (parts[0] === 'faq') return { name: 'faq', path: clean };
  if (parts[0] === 'contact') return { name: 'contact', path: clean };
  return { name: 'notFound', path: clean };
}

/** Translate any legacy #hash into a real path. Returns null if it is not one. */
export function hashToPath(hash) {
  const raw = hash.replace(/^#\/?/, '');
  if (!raw) return null;

  const product = raw.match(/^product[-/](.+)$/);
  if (product) return `/product/${encodeURIComponent(product[1])}`;

  const track = raw.match(/^track[-/](.+)$/);
  if (track) return `/track/${encodeURIComponent(track[1])}`;

  const admin = raw.match(/^admin[-/](.+)$/);
  if (admin) return `/admin/${encodeURIComponent(admin[1])}`;

  return LEGACY[raw] ?? null;
}

export const TITLES = {
  home: 'Handcrafted 800g Gourmet Sausages in Nairobi',
  order: 'Order your packs',
  landing: 'Gourmet sausages in Nairobi',
  product: 'Pack',
  checkout: 'Checkout',
  track: 'Track your order',
  kitchen: 'Kitchen',
  admin: 'Control centre',
  about: 'About',
  faq: 'Questions',
  contact: 'Contact',
  notFound: 'Not found'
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

export const isSection = path => SECTION_ROUTES.has(path);

/** Intercept in-page links so nothing full-reloads. */
export function installLinkHandler(onNavigate, closeOverlays) {
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    const anchor = event.target.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href');
    if (!href) return;
    if (href.startsWith('tel:') || href.startsWith('mailto:') || href.startsWith('https://') || href.startsWith('http://')) {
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
          setTimeout(() => document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' }), 60);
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
        setTimeout(() => document.getElementById(secId)?.scrollIntoView({ behavior: 'smooth' }), 60);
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
