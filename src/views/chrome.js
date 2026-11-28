/**
 * App chrome: demo bar (DEMO_MODE only), seasonal campaign banner, header,
 * footer. All three are re-rendered whenever the route or the bag changes.
 */
import { state, bag, theme, ksh, plural } from '../store.js';
import { $, esc, icon } from '../ui.js';

const NAV = [
  ['/shop', 'Shop'],
  ['/#how', 'How it works'],
  ['/track', 'Track order'],
  ['/about', 'About'],
  ['/contact', 'Contact']
];

export const SOCIAL = [
  ['TikTok', '@perfectbite00', 'https://www.tiktok.com/@perfectbite00'],
  ['Instagram', '@perfectbites254', 'https://www.instagram.com/perfectbites254'],
  ['Instagram', '@kings_eatz', 'https://www.instagram.com/kings_eatz']
];

const isDark = () => theme.get() === 'dark';

/* -------------------------------------------------------------------------- */
/* Demo bar — Upgrade E. Never rendered when DEMO_MODE is false.              */
/* -------------------------------------------------------------------------- */
let demoCollapsed = (() => {
  try {
    return sessionStorage.getItem('pb254-demo-collapsed') === '1';
  } catch {
    return false;
  }
})();

export function isDemo() {
  return state.boot?.demoMode === true;
}

export function renderDemoBar(route) {
  const bar = $('#demoBar');
  if (!bar) return;
  if (!isDemo()) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  bar.className = `demo-bar${demoCollapsed ? ' collapsed' : ''}`;

  const tab = (href, label, on, extra = '') =>
    `<a href="${href}" ${on ? 'aria-current="page"' : ''} ${extra}>${label}</a>`;

  const onTrack = route.name === 'track';
  bar.innerHTML = `<div class="wrap">
    <button type="button" class="demo-toggle" data-act="demo-toggle" aria-expanded="${!demoCollapsed}">
      Pitch preview ${icon(demoCollapsed ? 'chevron' : 'close')}
    </button>
    <span class="demo-hint">Example data — nothing is charged. Jump between the three screens:</span>
    <nav aria-label="Demo views">
      ${tab('/', 'Customer', route.name !== 'kitchen' && route.name !== 'admin')}
      ${tab('/track/PB-1042?t=demo-token-1042', 'Track #PB-1042', onTrack)}
      ${tab('/staff', 'Staff (/staff)', route.name === 'kitchen')}
      ${tab('/admin', 'Owner (/admin)', route.name === 'admin')}
      <button type="button" data-act="demo-reset">Reset demo data</button>
    </nav>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Seasonal campaign banner — Upgrade B                                       */
/* -------------------------------------------------------------------------- */
export function renderBanner(home = true) {
  const banner = $('#banner');
  if (!banner) return;
  const campaign = state.boot?.campaign ?? 'standard';
  const headline = state.boot?.campaignHeadline ?? '';
  document.documentElement.dataset.campaign = campaign;

  if (campaign === 'standard' || !headline) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }

  const meta = {
    christmas: 'Order by 20 December for delivery before the 24th',
    easter: 'Family bundles packed cold, ready for the grill'
  };

  banner.hidden = false;
  banner.innerHTML = `<div class="wrap">
    <b>${esc(headline)}</b>
    <span>${esc(meta[campaign] ?? '')}</span>
    ${home ? `<a href="/shop">Shop the drop</a>` : ''}
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Header                                                                     */
/* -------------------------------------------------------------------------- */
export function renderHeader(route) {
  const top = $('#top');
  if (!top) return;
  const portal = route.name === 'kitchen' || route.name === 'admin';
  top.hidden = portal;
  if (portal) {
    top.innerHTML = '';
    return;
  }

  const n = bag.count();
  const isActive = href => {
    if (href === '/shop') return route.section === 'packs' || route.name === 'product';
    if (href === '/track') return route.name === 'track';
    if (href === '/about') return route.name === 'about';
    if (href === '/contact') return route.name === 'contact';
    return false;
  };

  top.innerHTML = `<div class="wrap">
    <button class="icon menu-btn" data-act="menu" aria-label="Menu" aria-expanded="false" aria-controls="nav">${icon('menu')}</button>
    <a class="logo" href="/" aria-label="Perfect Bite 254, home"><img src="/img/logo.png" alt="Perfect Bite 254" width="148" height="44"></a>
    <nav id="nav" aria-label="Main">${NAV.map(([href, label]) =>
      `<a href="${href}" ${isActive(href) ? 'aria-current="page"' : ''}>${label}</a>`
    ).join('')}</nav>
    <div class="end">
      <button class="icon" data-act="search" aria-label="Search">${icon('search')}</button>
      <button class="icon" data-act="theme" aria-label="Switch to ${isDark() ? 'light' : 'dark'} mode">${icon(
        isDark() ? 'sun' : 'moon'
      )}</button>
      <button class="btn go sm" id="bagBtn" data-act="bag" aria-label="Bag, ${plural(n, 'item')}">
        ${icon('bag')}<span class="hide-xs">Bag</span><span class="bagcount">${n}</span>
      </button>
    </div>
  </div>`;
}

/* -------------------------------------------------------------------------- */
/* Footer                                                                     */
/* -------------------------------------------------------------------------- */
export function renderFooter(route) {
  const foot = $('#foot');
  if (!foot) return;
  const portal = route.name === 'kitchen' || route.name === 'admin';
  foot.hidden = portal;
  if (portal) {
    foot.innerHTML = '';
    return;
  }

  const { whatsapp, phone } = state.boot?.settings ?? {};
  const contact = [
    whatsapp ? `<li><a href="https://wa.me/254${esc(String(whatsapp).slice(1))}" target="_blank" rel="noopener">WhatsApp ${esc(whatsapp)}</a></li>` : '',
    phone ? `<li><a href="tel:${esc(phone)}">Call ${esc(phone)}</a></li>` : ''
  ].join('');

  foot.innerHTML = `<div class="waves" aria-hidden="true"></div>
  <div class="wrap cols">
    <div class="stack">
      <img src="/img/logo.png" alt="Perfect Bite 254" width="190" height="56" loading="lazy">
      <p>Made fresh daily. Paid when it is ready.</p>
      <p class="small muted">Small-batch pork sausages, hand-made in Nairobi. We deliver across Nairobi only for now.</p>
    </div>
    <div><h4>Shop</h4><ul>
      <li><a href="/shop">Flavours</a></li>
      <li><a href="/track">Track order</a></li>
      <li><a href="/about">About</a></li>
      <li><a href="/faq">FAQ</a></li>
      <li><a href="/contact">Contact</a></li>
      <li><a href="/staff">Staff sign in</a></li>
    </ul></div>
    <div><h4>Find us</h4><ul>
      ${SOCIAL.map(([n, h, u]) => `<li><a href="${u}" target="_blank" rel="noopener">${n} ${h}</a></li>`).join('')}
      ${contact}
    </ul></div>
  </div>
  <div class="mark" aria-hidden="true">Perfect Bite 254</div>
  <div class="wrap" style="padding-bottom:28px"><small>© ${new Date().getFullYear()} Perfect Bite 254 · Nairobi, Kenya</small></div>`;
}

/* -------------------------------------------------------------------------- */
/* Theme + scroll chrome                                                      */
/* -------------------------------------------------------------------------- */
export function toggleTheme(currentRoute) {
  theme.toggle();
  renderHeader(currentRoute);
  $('[data-act=theme]')?.focus();
}

export function onScroll() {
  const top = $('#top');
  top?.classList.toggle('scrolled', window.scrollY > 60);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const ribbon = $('#ribbon');
  if (ribbon) {
    const offset = (window.scrollY * 0.35) % Math.max(1, ribbon.scrollWidth / 3);
    ribbon.style.transform = `translateX(${-offset}px)`;
  }
  const line = $('#line');
  if (line) {
    const box = line.getBoundingClientRect();
    const fill = Math.max(0, Math.min(1, (innerHeight * 0.85 - box.top) / (innerHeight * 0.5)));
    line.style.setProperty('--fill', fill);
  }
  for (const img of document.querySelectorAll('[data-spin]')) {
    const b = img.getBoundingClientRect();
    if (b.bottom > 0 && b.top < innerHeight) {
      img.style.setProperty('--spin', `${(((b.top - innerHeight / 2) / innerHeight) * 28).toFixed(1)}deg`);
    }
  }
}

export function setDemoCollapsed(value) {
  demoCollapsed = value;
  try {
    sessionStorage.setItem('pb254-demo-collapsed', value ? '1' : '0');
  } catch {
    /* storage unavailable */
  }
}

export const priceLabel = (label, n) => `${label} (${ksh(n)})`;
