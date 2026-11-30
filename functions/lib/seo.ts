/**
 * Server-rendered head + body copy for public storefront routes.
 *
 * Every public page route (`/`, `/order`, `/product/:id`, `/about`, `/faq`,
 * `/contact`) is rendered at the edge into complete HTML with a real `<h1>`,
 * canonical URL, Open Graph tags and JSON-LD built from live D1 prices.
 * Private routes (`/staff`, `/admin`, `/checkout`, `/track/*`) get `noindex`
 * and the bare shell.
 */
import type { Env, ProductRow } from './types';
import { getSettings, listAreas, listProducts, toPublicProduct } from './catalog';
import { stkLive } from './paystack';
import { BRAND, COMPARISON, DEFAULT_FAQ } from '../../src/seo-copy.js';
import { pricingTokens, resolveFaq } from '../../src/pricing.js';

export function siteUrl(env: Env, request?: Request): string {
  const configured = String(env.SITE_URL ?? env.SITE_ORIGIN ?? '')
    .trim()
    .replace(/\/+$/, '');
  if (configured) return configured;
  if (request) {
    const u = new URL(request.url);
    const host = u.hostname.toLowerCase();
    const internal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.pages.dev') ||
      host.endsWith('.e2b.app');
    if (!internal) return u.origin;
  }
  return 'https://perfectbite.co.ke';
}

const absolute = (base: string, path: string): string =>
  /^https?:\/\//i.test(path) ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;

/* -------------------------------------------------------------------------- */
/* JSON-LD                                                                    */
/* -------------------------------------------------------------------------- */

export const jsonLdScript = (data: unknown): string =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

export function localBusinessLd(
  _env: Env,
  base: string,
  opts: {
    whatsapp?: string;
    areas?: string[];
    priceRange?: string;
  } = {},
) {
  const sameAs = [BRAND.tiktok, BRAND.instagram].filter(Boolean);
  return {
    '@context': 'https://schema.org',
    '@type': ['LocalBusiness', 'FoodEstablishment'],
    '@id': `${base}/#business`,
    name: BRAND.name,
    legalName: BRAND.name,
    description: BRAND.tagline,
    url: `${base}/`,
    image: absolute(base, '/img/classic.jpg'),
    logo: absolute(base, '/img/logo.png'),
    telephone: opts.whatsapp || undefined,
    priceRange: opts.priceRange || `KES`,
    currenciesAccepted: 'KES',
    paymentAccepted: 'M-Pesa',
    servesCuisine: 'Kenyan, Nyama Choma, Sausages',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Nairobi',
      addressRegion: 'Nairobi County',
      addressCountry: 'KE',
    },
    geo: { '@type': 'GeoCoordinates', latitude: -1.2921, longitude: 36.8219 },
    areaServed: (opts.areas ?? []).slice(0, 40).map((name) => ({
      '@type': 'Place',
      name: `${name}, Nairobi`,
    })),
    openingHoursSpecification: {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      opens: '09:00',
      closes: '21:00',
    },
    sameAs: sameAs.length ? sameAs : undefined,
  };
}

export function productLd(base: string, products: ProductRow[]) {
  return products.map((p) => ({
    '@context': 'https://schema.org',
    '@type': 'Product',
    '@id': `${base}/product/${p.id}#product`,
    name: p.name,
    description: p.description,
    image: [absolute(base, p.img)],
    sku: `PB254-${p.id.toUpperCase()}`,
    brand: { '@type': 'Brand', name: BRAND.name },
    weight: { '@type': 'QuantitativeValue', value: 800, unitCode: 'GRM' },
    category: 'Gourmet sausages',
    offers: {
      '@type': 'Offer',
      url: `${base}/product/${p.id}`,
      priceCurrency: 'KES',
      price: p.price,
      priceValidUntil: new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10),
      availability:
        p.stock === 1 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': `${base}/#business` },
    },
  }));
}

export const faqLd = (faq: readonly (readonly [string, string])[]) => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: faq.map(([q, a]) => ({
    '@type': 'Question',
    name: q,
    acceptedAnswer: { '@type': 'Answer', text: a },
  })),
});

/* -------------------------------------------------------------------------- */
/* Page metadata & route resolution                                           */
/* -------------------------------------------------------------------------- */

export interface PageMeta {
  path: string;
  title: string;
  description: string;
  h1: string;
  ogType?: string;
  ogImage?: string;
  noindex?: boolean;
  canonical?: string;
  jsonLd?: unknown[];
}

export const esc = (s: unknown): string =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const ksh = (n: number): string => `KSh\u00A0${Number(n || 0).toLocaleString('en-KE')}`;

export const STATIC_PAGES = ['/', '/order', '/about', '/faq', '/contact'] as const;

export const isPrivatePath = (path: string): boolean =>
  /^\/(staff|admin|checkout|track)(\/|$)/.test(path) || path.startsWith('/api/');

export function resolvePublicPage(pathname: string): { kind: 'static'; path: string } | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (
    clean === '/' ||
    clean === '/order' ||
    clean === '/about' ||
    clean === '/faq' ||
    clean === '/contact'
  ) {
    return { kind: 'static', path: clean };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

export interface RenderContext {
  env: Env;
  base: string;
  products: ProductRow[];
  publicProducts: ReturnType<typeof toPublicProduct>[];
  areas: { name: string; fee: number; kind: string }[];
  faq: readonly (readonly [string, string])[];
  whatsapp?: string;
  phone?: string;
  pricing: Record<string, string>;
  priceRange: string;
}

export async function buildContext(
  env: Env,
  base: string,
  faq = DEFAULT_FAQ,
): Promise<RenderContext> {
  const [products, areaRows, settings] = await Promise.all([
    listProducts(env),
    listAreas(env),
    getSettings(env),
  ]);

  const pricing = pricingTokens(products, areaRows, {
    live: stkLive(env),
    till: settings.mpesa_till ?? '',
    paybill: settings.mpesa_paybill ?? '',
    pochi: settings.mpesa_pochi ?? '',
    manual:
      settings.offline === '1' ||
      Boolean((settings.mpesa_till ?? '').trim()) ||
      Boolean((settings.mpesa_paybill ?? '').trim()) ||
      Boolean((settings.mpesa_pochi ?? '').trim()),
  });
  const livePrices = products.map((p) => p.price).filter((n) => Number.isFinite(n) && n > 0);
  const priceRange = livePrices.length
    ? `KES ${Math.min(...livePrices).toLocaleString('en-KE')} – ${Math.max(...livePrices).toLocaleString('en-KE')}`
    : `KES`;

  return {
    env,
    base,
    products,
    publicProducts: products.map((p) => toPublicProduct(p)),
    areas: areaRows.map((a) => ({ name: a.name, fee: a.fee, kind: a.kind })),
    faq: resolveFaq(faq, pricing),
    whatsapp: settings.whatsapp || undefined,
    phone: settings.phone || undefined,
    pricing,
    priceRange,
  };
}

export function head(ctx: RenderContext, meta: PageMeta): string {
  const canonical = meta.canonical ?? `${ctx.base}${meta.path === '/' ? '/' : meta.path}`;
  const ogImage = absolute(ctx.base, meta.ogImage ?? '/img/classic.jpg');
  const tags = [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.description)}">`,
    meta.noindex
      ? '<meta name="robots" content="noindex, nofollow">'
      : '<meta name="robots" content="index, follow, max-image-preview:large">',
    `<link rel="canonical" href="${esc(canonical)}">`,
    '<link rel="icon" href="/favicon.png" type="image/png">',
    '<link rel="apple-touch-icon" href="/favicon.png">',
    `<meta property="og:type" content="${esc(meta.ogType ?? 'website')}">`,
    `<meta property="og:site_name" content="${esc(BRAND.name)}">`,
    `<meta property="og:title" content="${esc(meta.title)}">`,
    `<meta property="og:description" content="${esc(meta.description)}">`,
    `<meta property="og:url" content="${esc(canonical)}">`,
    `<meta property="og:image" content="${esc(ogImage)}">`,
    `<meta property="og:image:alt" content="${esc(BRAND.name)} — ${esc(meta.h1)}">`,
    '<meta property="og:locale" content="en_KE">',
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${esc(meta.title)}">`,
    `<meta name="twitter:description" content="${esc(meta.description)}">`,
    `<meta name="twitter:image" content="${esc(ogImage)}">`,
    '<meta name="theme-color" content="#1A0F0C">',
    '<meta name="geo.region" content="KE-110">',
    '<meta name="geo.placename" content="Nairobi">',
  ];
  for (const block of meta.jsonLd ?? []) tags.push(jsonLdScript(block));
  return tags.join('\n');
}

const priceLine = (p: { price: number }) =>
  `<p class="price">${ksh(p.price)} <span class="muted">for 800&nbsp;g</span></p>`;

function heroSection(ctx: RenderContext, meta: PageMeta) {
  const hero = ctx.publicProducts[0];
  return `<section class="hero hero-top on-dark" id="top-hero">
  <div class="wrap">
    <div class="hero-copy">
      <p class="promise">Order now, we cook it fresh, and you pay by M-Pesa when your pack is ready.</p>
      <h1>${esc(meta.h1)}</h1>
      <p class="hero-sub">${esc(meta.description)}</p>
      <div class="row">
        <a class="btn go" href="/order" data-cta="order">Order Your Pack</a>
        ${hero ? `<a class="btn line" href="/product/${esc(hero.id)}" data-cta="view">View the ${esc(hero.short)} pack</a>` : ''}
      </div>
      <ul class="hero-facts">
        <li>800&nbsp;g heavy packs</li>
        <li>Pay only when packed</li>
        <li>Same-day delivery in Nairobi</li>
      </ul>
    </div>
    <div class="hero-shelf" aria-hidden="true">${ctx.publicProducts
      .map((p) => `<img src="${esc(p.img)}" alt="" width="640" height="480" loading="eager" decoding="async">`)
      .join('')}</div>
  </div>
</section>`;
}

function comparisonSection() {
  const rows = COMPARISON.map(
    ([theirs, ours]) =>
      `<tr><th scope="row">${esc(ours.label)}</th><td class="ours">${esc(ours.value)}</td><td class="theirs">${esc(theirs)}</td></tr>`,
  ).join('');
  return `<section class="section wrap" id="difference" aria-labelledby="difference-h">
  <div class="head">
    <h2 id="difference-h">Not supermarket sausages</h2>
    <p class="muted">Same price bracket. Nothing in common.</p>
  </div>
  <div class="compare-wrap">
    <table class="compare">
      <caption class="sr">Perfect Bite 254 compared with ordinary supermarket sausage packs</caption>
      <thead><tr><th scope="col">What matters</th><th scope="col">Perfect Bite 254</th><th scope="col">Ordinary supermarket packs</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</section>`;
}

function bestFor(id: string): string {
  if (id === 'chilli') return 'Weekend choma, and anyone who likes heat';
  if (id === 'cheese') return 'Hosting, and getting children to eat well';
  return 'Breakfast fry-up, and the family staple';
}

function flavourSection(ctx: RenderContext) {
  return `<section class="wrap" id="packs" aria-labelledby="packs-h">
  <div class="head"><h2 id="packs-h">Our fresh packs</h2>
  <p class="muted">Every pack is 800&nbsp;g of coarse-cut pork, made by hand in Nairobi.</p></div>
  ${ctx.publicProducts
    .map(
      (p) => `<article class="flavour-card" id="flavour-${esc(p.id)}">
      <img src="${esc(p.img)}" alt="${esc(p.name)}" loading="lazy" width="640" height="480">
      <div>
        <h3>${esc(p.name)}</h3>
        <p>${esc(p.description)}</p>
        ${priceLine(p)}
        <p class="muted"><strong>Best for:</strong> ${esc(bestFor(p.id))}</p>
        <div class="row">
          ${
            p.available
              ? `<button type="button" class="btn go" data-act="add" data-arg="${esc(p.id)}">Add to bag</button>`
              : `<button type="button" class="btn" disabled>Sold out today</button>`
          }
          <a class="btn line" href="/product/${esc(p.id)}">View pack</a>
        </div>
      </div>
    </article>`,
    )
    .join('')}
</section>`;
}

function howSection(ctx: RenderContext) {
  return `<section class="journey waves section" id="how" aria-labelledby="how-h">
  <div class="wrap">
    <div class="head">
      <h2 id="how-h">Nothing to pay until it’s ready</h2>
      <p class="muted">Small-batch sausages, made in Nairobi. Most orders are packed within the hour.</p>
    </div>
    <div class="track-line" id="line" aria-hidden="true"><i></i></div>
    <ol>
      <li><h3>Our own spice mix</h3><p class="muted">Made by hand in Nairobi, no fillers.</p></li>
      <li><h3>Made fresh daily</h3><p class="muted">Order online. We cook and pack it fresh.</p></li>
      <li><h3>Pay when ready</h3><p class="muted">${esc(ctx.pricing.paymentPromise)}</p></li>
      <li><h3>Delivered to your door</h3><p class="muted">Across Nairobi, straight from our kitchen. Follow it live.</p></li>
    </ol>
  </div>
</section>`;
}

function cookingSection() {
  const methods: [string, string][] = [
    ['Grill', '6–8 min over medium coals, turning once. Best for choma.'],
    ['Pan-fry', '8 min in a dry pan on medium heat, turning every 2 minutes.'],
    ['Bake', '18 min at 200°C on a lined tray, turning once halfway.'],
  ];
  return `<section class="section wrap" id="cooking" aria-labelledby="cooking-h">
  <div class="head">
    <h2 id="cooking-h">How to cook them: grill, pan-fry or bake</h2>
    <p class="muted">Fully seasoned and ready to cook. No boiling, no piercing, no guessing.</p>
  </div>
  <ol class="cook-steps">
    ${methods
      .map(
        ([name, text]) => `<li>
      <h3>${esc(name)}</h3>
      <p>${esc(text)}</p>
    </li>`,
      )
      .join('')}
  </ol>
  <p class="muted">Keep refrigerated and cook within 3 days, or freeze on the day it arrives and cook within 2 months.</p>
</section>`;
}

function faqSection(ctx: RenderContext) {
  return `<section class="section wrap" id="faq" aria-labelledby="faq-h">
  <div class="head"><h2 id="faq-h">Before you order</h2></div>
  <div class="faq">${ctx.faq
    .map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`)
    .join('')}</div>
</section>`;
}

function closingSection(ctx: RenderContext) {
  return `<section class="section wrap center" id="order-cta">
  <h2>Order your fresh pack</h2>
  <p class="muted">We cook it today. You pay by M-Pesa when it is packed and ready.</p>
  <p><a class="btn go big" href="/order" data-cta="order">Order Fresh Pack</a></p>
  <p class="muted">${
    ctx.areas.length
      ? `Delivering to ${ctx.areas.filter((a) => a.kind === 'rider').length} Nairobi estates from ${ksh(Math.min(...ctx.areas.map((a) => a.fee)))}`
      : 'Nairobi delivery'
  } · Pickup Mtaani available</p>
</section>`;
}

export async function renderLanding(ctx: RenderContext, meta: PageMeta): Promise<string> {
  return [
    heroSection(ctx, meta),
    comparisonSection(),
    flavourSection(ctx),
    howSection(ctx),
    cookingSection(),
    faqSection(ctx),
    closingSection(ctx),
  ]
    .filter(Boolean)
    .join('\n');
}

const minFee = (ctx: RenderContext): number => {
  const fees = ctx.areas.map((a) => a.fee);
  return fees.length ? Math.min(...fees) : 0;
};

export const ORDER_FAQ_COUNT = 4;

export async function renderOrderPage(ctx: RenderContext, meta: PageMeta): Promise<string> {
  return `<div class="wrap page" id="order">
  <header><h1>${esc(meta.h1)}</h1><p class="muted">${esc(meta.description)}</p></header>
  <div class="order-grid">${ctx.publicProducts
    .map(
      (p) => `<article class="order-card ${p.available ? '' : 'soldout'}">
      <img src="${esc(p.img)}" alt="${esc(p.name)}" loading="lazy" width="480" height="360">
      <h2>${esc(p.name)}</h2>
      ${priceLine(p)}
      <p class="muted">${esc(p.description)}</p>
      ${
        p.available
          ? `<div class="row">
               <div class="qty" role="group" aria-label="Quantity for ${esc(p.name)}">
                 <button type="button" data-act="order-qty" data-arg="${esc(p.id)}|-1" aria-label="One less">−</button>
                 <output data-qty-for="${esc(p.id)}">1</output>
                 <button type="button" data-act="order-qty" data-arg="${esc(p.id)}|1" aria-label="One more">+</button>
               </div>
               <button type="button" class="btn go" data-act="add-order" data-arg="${esc(p.id)}">Add to bag</button>
             </div>`
          : `<button type="button" class="btn" disabled>Sold out today</button>`
      }
    </article>`,
    )
    .join('')}</div>
  <p class="muted center">${esc(ctx.pricing.paymentPromise)}</p>

  <section class="section" aria-labelledby="how-order-h">
    <h2 id="how-order-h">How ordering works</h2>
    <ol class="how-list">
      <li><b>Pick your packs.</b> Every pack is 800&nbsp;g, roughly 8–10 thick sausages — enough for four people as a main, or six alongside a choma spread.</li>
      <li><b>Tell us where.</b> Choose your Nairobi estate and the delivery fee appears before you commit. Pickup Mtaani is the cheapest option if you are passing through town.</li>
      <li><b>We cook and pack it.</b> Most orders are packed within the hour, and your tracking link shows exactly which stage the kitchen is on.</li>
      <li><b>You pay by M-Pesa, only when it is packed.</b> ${esc(ctx.pricing.paymentStep)}</li>
    </ol>
  </section>

  <section class="section" aria-labelledby="delivery-h">
    <h2 id="delivery-h">Delivery across Nairobi</h2>
    <p>Same-day delivery to estates across Nairobi, from ${ksh(minFee(ctx))}. ${
      ctx.areas.filter((a) => a.kind === 'pickup').length
        ? 'There is also a Pickup Mtaani point at a flat rate.'
        : ''
    } The exact fee for your estate is shown at checkout before you order, and never changes afterwards.</p>
    <p class="muted">Popular drop-offs: ${ctx.areas
      .slice(0, 8)
      .map((a) => esc(a.name))
      .join(', ')}${ctx.areas.length > 8 ? ` and ${ctx.areas.length - 8} more` : ''}.</p>
  </section>

  <section class="section" aria-labelledby="order-faq-h">
    <h2 id="order-faq-h">Quick questions</h2>
    <div class="faq">${ctx.faq
      .slice(0, ORDER_FAQ_COUNT)
      .map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`)
      .join('')}</div>
  </section>
</div>`;
}

export async function renderStaticPage(ctx: RenderContext, meta: PageMeta): Promise<string> {
  if (meta.path === '/about') {
    return `<div class="wrap page"><header><h1>${esc(meta.h1)}</h1></header>
      <div class="cols2">
        <div class="stack">
          <p class="lede">We make every sausage by hand with our own spice mix, fresh every day in Nairobi.</p>
          <p>You order online. We cook it fresh, and you pay by M-Pesa when your pack is ready.</p>
          <p>No payment up front, no account, and no waiting on hold: your tracking page shows exactly where your pack is.</p>
          <p><a class="btn go" href="/order">See the flavours</a></p>
        </div>
        <img src="/img/classic.jpg" alt="Classic pork sausages on a dark plate" width="640" height="480">
      </div>
    </div>`;
  }
  if (meta.path === '/faq') {
    return `<div class="wrap page"><header><h1>${esc(meta.h1)}</h1></header>${faqSection(ctx)}</div>`;
  }
  if (meta.path === '/contact') {
    return `<div class="wrap page"><header><h1>${esc(meta.h1)}</h1>
      <p class="muted">Asking about an order? Have your order number ready, or follow it live.</p></header>
      <div class="stack">
        ${ctx.whatsapp ? `<p><a class="btn go" href="https://wa.me/254${esc(ctx.whatsapp.replace(/^0/, ''))}">WhatsApp ${esc(ctx.whatsapp)}</a></p>` : ''}
        <p><a class="link" href="/track">Track an order</a></p>
        <p><a class="link" href="/faq">Read the questions we get most</a></p>
      </div></div>`;
  }
  return '';
}

export function staticMeta(path: string, base: string): PageMeta {
  switch (path) {
    case '/':
      return {
        path: '/',
        title: 'Handcrafted 800g Gourmet Sausages in Nairobi — Real Meat, Zero Filler',
        description:
          'Small-batch pork sausages made by hand in Nairobi. Classic, Chilli Honey and Cheese. Pay by M-Pesa only when your pack is packed and ready.',
        h1: 'Handcrafted 800g Gourmet Sausages in Nairobi — Real Meat, Zero Filler',
        canonical: `${base}/`,
      };
    case '/order':
      return {
        path: '/order',
        title: 'Order sausages in Nairobi — Classic, Chilli Honey, Cheese',
        description:
          'Pick your flavours and quantities. Same-day delivery across Nairobi, or Pickup Mtaani.',
        h1: 'Order your packs',
        canonical: `${base}/order`,
      };
    case '/about':
      return {
        path: '/about',
        title: 'About Perfect Bite 254 — made by hand, fresh every day in Nairobi',
        description:
          'Our own spice mix, coarse-cut meat and no fillers. Made in small batches in Nairobi.',
        h1: 'Made by hand, fresh every day',
        canonical: `${base}/about`,
      };
    case '/faq':
      return {
        path: '/faq',
        title: 'Sausage delivery in Nairobi — your questions answered',
        description:
          'Pack weight, shelf life, delivery estates and fees, and how paying by M-Pesa when your pack is ready works.',
        h1: 'Questions, answered',
        canonical: `${base}/faq`,
      };
    case '/contact':
      return {
        path: '/contact',
        title: 'Talk to Perfect Bite 254 — WhatsApp and order tracking',
        description: 'Reach the kitchen on WhatsApp, or follow your order live.',
        h1: 'Talk to us',
        canonical: `${base}/contact`,
      };
    default:
      return {
        path,
        title: BRAND.name,
        description: BRAND.tagline,
        h1: BRAND.name,
        canonical: `${base}${path}`,
        noindex: true,
      };
  }
}

export function publicPaths(ctx: {
  products: ProductRow[];
}): { path: string; priority: string; changefreq: string }[] {
  return [
    { path: '/', priority: '1.0', changefreq: 'daily' },
    { path: '/order', priority: '0.9', changefreq: 'daily' },
    ...ctx.products.map((p) => ({
      path: `/product/${p.id}`,
      priority: '0.8',
      changefreq: 'weekly',
    })),
    { path: '/faq', priority: '0.5', changefreq: 'monthly' },
    { path: '/about', priority: '0.5', changefreq: 'monthly' },
    { path: '/contact', priority: '0.4', changefreq: 'monthly' },
  ];
}
