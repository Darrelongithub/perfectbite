/**
 * Server-rendered head + body copy for public storefront routes.
 *
 * Every public page route (`/`, `/order`, `/product/:id`, `/about`, `/faq`,
 * `/contact`) is rendered at the edge into complete HTML with a real `<h1>`,
 * canonical URL, Open Graph tags and JSON-LD built from live D1 prices.
 * Private routes (`/staff`, `/admin`, `/checkout`, `/track/*`) get `noindex`
 * and the bare shell.
 *
 * Copy rules this file is expected to keep:
 *   - the catalogue is the source of truth: flavour names, prices, stock and
 *     descriptions are read from D1 and never repeated in this file;
 *   - the product is raw sausage for the customer to cook, so nothing here may
 *     say the kitchen cooks, prepares or serves the customer's order;
 *   - no timing, delivery, replacement, ingredient or food-safety claim that the
 *     owner has not confirmed, and no comparison with other shops.
 */
import type { Env, ProductRow } from './types';
import { getSettings, listAreas, listProducts, toPublicProduct } from './catalog';
import { stkLive } from './paystack';
import {
  BRAND,
  DEFAULT_FAQ,
  FOOD_SAFETY,
  PACK,
  PACK_POINTS,
  SERVING_NOTE,
  flavourList,
  servingAlt,
} from '../../src/seo-copy.js';
import { pricingTokens, resolveFaq } from '../../src/pricing.js';
import { resolvePublicOrigin } from '../../src/site-url.js';

export function siteUrl(env: Env, request?: Request): string {
  return resolvePublicOrigin({
    configured: String(env.SITE_URL ?? env.SITE_ORIGIN ?? ''),
    requestUrl: request?.url ?? '',
  });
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
    priceRange: opts.priceRange || 'KSh',
    currenciesAccepted: 'KES',
    paymentAccepted: 'M-Pesa',
    servesCuisine: 'Kenyan',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Nairobi',
      addressRegion: 'Nairobi County',
      addressCountry: 'KE',
    },
    areaServed: (opts.areas ?? []).slice(0, 40).map((name) => ({
      '@type': 'Place',
      name: `${name}, Nairobi`,
    })),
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
    category: 'Raw pork sausages',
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

const plainKsh = (n: number): string => `KSh ${Number(n || 0).toLocaleString('en-KE')}`;

/** `KSh 1,100` when there is one price, `KSh 1,100 to 1,300` when there is a range. */
export function priceRangeLabel(products: { price: number }[]): string {
  const prices = products.map((p) => Number(p.price)).filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return 'KSh';
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return low === high ? plainKsh(low) : `${plainKsh(low)} to ${high.toLocaleString('en-KE')}`;
}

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
    priceRange: priceRangeLabel(products),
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
    `<meta property="og:image:alt" content="${esc(BRAND.name)}: ${esc(meta.h1)}">`,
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
  `<p class="price">${ksh(p.price)} <span class="muted">per ${PACK.weight} pack</span></p>`;

function heroSection(ctx: RenderContext, meta: PageMeta) {
  const hero = ctx.publicProducts[0];
  return `<section class="hero hero-top on-dark" id="top-hero">
  <div class="wrap">
    <div class="hero-copy">
      <p class="promise">Order now, and pay by M-Pesa when your pack is packed.</p>
      <h1>${esc(meta.h1)}</h1>
      <p class="hero-sub">${esc(meta.description)}</p>
      <div class="row">
        <a class="btn go" href="/order" data-cta="order">Order your packs</a>
        ${hero ? `<a class="btn line" href="/product/${esc(hero.id)}" data-cta="view">View the ${esc(hero.short)} pack</a>` : ''}
      </div>
      <ul class="hero-facts">
        <li>${PACK.weightLabel} per pack</li>
        <li>Raw, for you to cook</li>
        <li>Pay when it is packed</li>
        <li>Photos show a serving suggestion, cooked</li>
      </ul>
    </div>
    <div class="hero-shelf" aria-hidden="true">${ctx.publicProducts
      .map((p) => `<img src="${esc(p.img)}" alt="" width="640" height="480" loading="eager" decoding="async">`)
      .join('')}</div>
  </div>
</section>`;
}

/**
 * The pack facts list. It replaces the old supermarket comparison table: same
 * reassurance, but every line is something the business can stand behind.
 */
function packFactsSection() {
  const rows = PACK_POINTS.map(
    ([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`,
  ).join('');
  return `<section class="section wrap" id="in-the-pack" aria-labelledby="in-the-pack-h">
  <div class="head">
    <h2 id="in-the-pack-h">What is in a pack</h2>
    <p class="muted">Raw sausages, weighed and packed before they reach you.</p>
  </div>
  <dl class="pack-facts">${rows}</dl>
</section>`;
}

function flavourSection(ctx: RenderContext) {
  return `<section class="wrap" id="packs" aria-labelledby="packs-h">
  <div class="head"><h2 id="packs-h">Our packs</h2>
  <p class="muted">Every pack is ${PACK.weightLabel}, packed in Nairobi.</p></div>
  ${ctx.publicProducts
    .map(
      (p) => `<article class="flavour-card" id="flavour-${esc(p.id)}">
      <div class="shot">
        <img src="${esc(p.img)}" alt="${esc(servingAlt(p.name))}" loading="lazy" width="640" height="480">
        <p class="serve">${esc(SERVING_NOTE)}</p>
      </div>
      <div>
        <h3>${esc(p.name)}</h3>
        <p>${esc(p.description)}</p>
        ${priceLine(p)}
        <p class="muted"><strong>Pack:</strong> ${PACK.weightLabel}, ${PACK.countLong}</p>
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
      <h2 id="how-h">Nothing to pay until your pack is packed</h2>
      <p class="muted">Four steps from your order to your kitchen.</p>
    </div>
    <div class="track-line" id="line" aria-hidden="true"><i></i></div>
    <ol>
      <li><h3>Pick your packs</h3><p class="muted">Choose your flavours and how many packs you want.</p></li>
      <li><h3>We pack it</h3><p class="muted">Your raw sausages are packed and set aside for dispatch. Your tracking link shows each step.</p></li>
      <li><h3>Pay when it is packed</h3><p class="muted">${esc(ctx.pricing.paymentPromise)}</p></li>
      <li><h3>Rider or pickup</h3><p class="muted">Delivered across Nairobi, or collected at a Pickup Mtaani point. Follow the order live.</p></li>
    </ol>
  </div>
</section>`;
}

function cookingSection() {
  const methods: [string, string][] = [
    ['Grill', 'Over medium coals, turning them so they colour evenly.'],
    ['Pan fry', 'In a pan on medium heat, turning them as they brown.'],
    ['Bake', 'At 200 °C on a lined tray, turning them once.'],
  ];
  return `<section class="section wrap" id="cooking" aria-labelledby="cooking-h">
  <div class="head">
    <h2 id="cooking-h">How to cook them: grill, pan fry or bake</h2>
    <p class="muted">${FOOD_SAFETY.short} They are already seasoned, so there is no need to boil them or prick the skins.</p>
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
  <p class="muted">${FOOD_SAFETY.full}</p>
  <p class="muted">${FOOD_SAFETY.storage}</p>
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
  const riderAreas = ctx.areas.filter((a) => a.kind === 'rider');
  const fee = riderAreas.length ? Math.min(...riderAreas.map((a) => a.fee)) : 0;
  return `<section class="section wrap center" id="order-cta">
  <h2>Order your packs</h2>
  <p class="muted">Raw sausages, packed in Nairobi. You pay by M-Pesa when your pack is packed and ready.</p>
  <p><a class="btn go big" href="/order" data-cta="order">Order your packs</a></p>
  <p class="muted">${
    riderAreas.length ? `Delivering to ${riderAreas.length} Nairobi estates from ${ksh(fee)}` : 'Nairobi delivery'
  } · Pickup Mtaani available</p>
</section>`;
}

export async function renderLanding(ctx: RenderContext, meta: PageMeta): Promise<string> {
  return [
    heroSection(ctx, meta),
    packFactsSection(),
    flavourSection(ctx),
    howSection(ctx),
    cookingSection(),
    faqSection(ctx),
    closingSection(ctx),
  ]
    .filter(Boolean)
    .join('\n');
}

export const ORDER_FAQ_COUNT = 4;

export async function renderOrderPage(ctx: RenderContext, meta: PageMeta): Promise<string> {
  return `<div class="wrap page" id="order">
  <header><h1>${esc(meta.h1)}</h1><p class="muted">${esc(meta.description)}</p></header>
  <div class="order-grid">${ctx.publicProducts
    .map(
      (p) => `<article class="order-card ${p.available ? '' : 'soldout'}">
      <div class="shot">
        <img src="${esc(p.img)}" alt="${esc(servingAlt(p.name))}" loading="lazy" width="480" height="360">
        <p class="serve">${esc(SERVING_NOTE)}</p>
      </div>
      <h2>${esc(p.name)}</h2>
      ${priceLine(p)}
      <p class="muted">${esc(p.description)}</p>
      <p class="muted small">${PACK.weightLabel}, ${PACK.countLong}</p>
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
      <li><b>Pick your packs.</b> Each pack is ${PACK.weightLabel}, ${PACK.countLong}.</li>
      <li><b>Tell us where.</b> Choose your Nairobi estate and the delivery fee appears before you commit. A Pickup Mtaani point is also available.</li>
      <li><b>We pack it.</b> Your raw sausages are packed and set aside for dispatch, and your tracking link shows each step.</li>
      <li><b>You pay by M-Pesa when it is packed.</b> ${esc(ctx.pricing.paymentStep)}</li>
    </ol>
  </section>

  <section class="section" aria-labelledby="delivery-h">
    <h2 id="delivery-h">Delivery across Nairobi</h2>
    <p>We deliver to estates across Nairobi, from ${ksh(minFee(ctx))}. ${
      ctx.areas.filter((a) => a.kind === 'pickup').length
        ? 'There is also a Pickup Mtaani point at a flat rate.'
        : ''
    } The fee for your estate is shown at checkout before you order, and that is the fee your order is charged at.</p>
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

/** Cheapest rider fee, so a Pickup Mtaani price is never quoted as delivery. */
const minFee = (ctx: RenderContext): number => {
  const fees = ctx.areas.filter((a) => a.kind === 'rider').map((a) => a.fee);
  return fees.length ? Math.min(...fees) : 0;
};

export async function renderStaticPage(ctx: RenderContext, meta: PageMeta): Promise<string> {
  if (meta.path === '/about') {
    return `<div class="wrap page"><header><h1>${esc(meta.h1)}</h1></header>
      <div class="cols2">
        <div class="stack">
          <p class="lede">Perfect Bite 254 packs raw pork sausages in Nairobi. You cook them at home, the way you like them.</p>
          <p>Every pack is ${PACK.weightLabel}, ${PACK.countLong}. The number in a pack depends on how each sausage is stuffed, so we describe packs by weight rather than promising an exact count.</p>
          <p>You order online without an account. Your order number and tracking link show each step, from the pack being packed to the rider leaving with it, and you pay by M-Pesa when your pack is ready.</p>
          <p>${FOOD_SAFETY.full} ${FOOD_SAFETY.storage}</p>
          <p><a class="btn go" href="/order">See the packs</a></p>
        </div>
        <div class="shot">
          <img src="/img/classic.jpg" alt="Serving suggestion, the sausages cooked and served with a roll and onion salad." width="640" height="480">
          <p class="serve">${esc(SERVING_NOTE)}</p>
        </div>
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
        ${ctx.phone ? `<p><a class="btn line" href="tel:${esc(ctx.phone)}">Call ${esc(ctx.phone)}</a></p>` : ''}
        <p><a class="link" href="/track">Track an order</a></p>
        <p><a class="link" href="/faq">Read the questions we get most</a></p>
      </div></div>`;
  }
  return '';
}

/**
 * Page metadata for a static route. `products` comes from D1, so titles and
 * descriptions list whatever the owner currently sells instead of a flavour
 * list that has to be updated by hand in two places.
 */
export function staticMeta(
  path: string,
  base: string,
  products: { name: string; short: string; price: number }[] = [],
): PageMeta {
  const flavours = flavourList(products);
  switch (path) {
    case '/':
      return {
        path: '/',
        title: 'Raw pork sausages in Nairobi | Perfect Bite 254',
        description: `${flavours ? `${flavours}: raw pork sausages,` : 'Raw pork sausages,'} packed in Nairobi. Each pack is ${PACK.weightLabel}, ${PACK.countLong}. Pay by M-Pesa when your pack is ready.`,
        h1: 'Raw pork sausages, packed in Nairobi',
        canonical: `${base}/`,
      };
    case '/order':
      return {
        path: '/order',
        title: 'Order raw pork sausages in Nairobi | Perfect Bite 254',
        description: `Choose your packs and quantities. Each pack is ${PACK.weightLabel}, ${PACK.countLong}. Delivery across Nairobi, or Pickup Mtaani.`,
        h1: 'Order your packs',
        canonical: `${base}/order`,
      };
    case '/about':
      return {
        path: '/about',
        title: 'About Perfect Bite 254 | Raw sausages packed in Nairobi',
        description: `Raw pork sausages packed in Nairobi. Each pack is ${PACK.weightLabel}, ${PACK.countLong}, and you pay by M-Pesa when your pack is ready.`,
        h1: 'About Perfect Bite 254',
        canonical: `${base}/about`,
      };
    case '/faq':
      return {
        path: '/faq',
        title: 'Raw sausage questions answered | Perfect Bite 254',
        description: `Pack weight, how many sausages are in a pack, how to cook and store raw sausages safely, delivery estates and how paying by M-Pesa when your pack is ready works.`,
        h1: 'Questions, answered',
        canonical: `${base}/faq`,
      };
    case '/contact':
      return {
        path: '/contact',
        title: 'Talk to Perfect Bite 254 | WhatsApp and order tracking',
        description: 'Reach us on WhatsApp, or follow your order live.',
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
