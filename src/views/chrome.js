/**
 * App chrome: header and footer.
 * Re-rendered whenever the route or shopping bag changes.
 */
import { state, bag, theme, ksh, plural } from '../store.js';
import { RAW_SAUSAGES } from '../seo-copy.js';
import { $, esc, icon } from '../ui.js';

const NAV = [
  ['/order', 'Order packs'],
  ['/#how', 'How it works'],
  ['/track', 'Track order'],
  ['/about', 'About'],
  ['/contact', 'Contact'],
];

export const SOCIAL = [
  ['TikTok', '@perfectbite00', 'https://www.tiktok.com/@perfectbite00'],
  ['Instagram', '@perfectbites254', 'https://www.instagram.com/perfectbites254'],
];

const isDark = () => theme.get() === 'dark';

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
  const isActive = (href) => {
    if (href === '/order') return route.name === 'order' || route.name === 'product';
    if (href === '/track') return route.name === 'track';
    if (href === '/about') return route.name === 'about';
    if (href === '/contact') return route.name === 'contact';
    return false;
  };

  top.innerHTML = `<div class="wrap">
    <button class="icon menu-btn" data-act="menu" aria-label="Menu" aria-expanded="false" aria-controls="nav">${icon('menu')}</button>
    <a class="logo" href="/" aria-label="Perfect Bite 254, home"><img src="/img/logo.png" alt="Perfect Bite 254" width="148" height="44"></a>
    <nav id="nav" aria-label="Main">${NAV.map(
      ([href, label]) =>
        `<a href="${href}" ${isActive(href) ? 'aria-current="page"' : ''}>${label}</a>`,
    ).join('')}</nav>
    <div class="end">
      <button class="icon" data-act="theme" aria-label="Switch to ${isDark() ? 'light' : 'dark'} mode">${icon(
        isDark() ? 'sun' : 'moon',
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

  const { whatsapp, phone, helpPhone, deliveryNote } = state.boot?.settings ?? {};
  const contact = [
    whatsapp
      ? `<li><a href="https://wa.me/254${esc(String(whatsapp).slice(1))}" target="_blank" rel="noopener">WhatsApp ${esc(whatsapp)}</a></li>`
      : '',
    phone ? `<li><a href="tel:${esc(phone)}">Call ${esc(phone)}</a></li>` : '',
    helpPhone && helpPhone !== phone
      ? `<li><a href="tel:${esc(helpPhone)}">Help line ${esc(helpPhone)}</a></li>`
      : '',
  ].join('');

  foot.innerHTML = `<div class="waves" aria-hidden="true"></div>
  <div class="wrap cols">
    <div class="stack">
      <img src="/img/logo.png" alt="Perfect Bite 254" width="190" height="56" loading="lazy">
      <p>${esc(RAW_SAUSAGES)}, packed in Nairobi.</p>
      <p class="small muted">${esc(deliveryNote || 'Nairobi delivery. The fee for your area is shown at checkout.')}</p>
    </div>
    <div><h4>Shop</h4><ul>
      <li><a href="/order">Flavours &amp; packs</a></li>
      <li><a href="/track">Track order</a></li>
      <li><a href="/about">About</a></li>
      <li><a href="/faq">FAQ</a></li>
      <li><a href="/contact">Contact</a></li>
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

  const line = $('#line');
  if (line) {
    const box = line.getBoundingClientRect();
    const fill = Math.max(0, Math.min(1, (innerHeight * 0.85 - box.top) / (innerHeight * 0.5)));
    line.style.setProperty('--fill', fill);
  }
}

export const priceLabel = (label, n) => `${label} (${ksh(n)})`;
