/**
 * Server-rendered head + body copy for crawlers and for the first paint.
 *
 * Why this exists
 * ---------------
 * The storefront is a client-rendered app: the shipped shell is 1.5 KB of
 * `<div id="app">` and the markup arrives from JavaScript. Googlebot will
 * eventually run the JS, but WhatsApp, Instagram, TikTok, Bing and Google's
 * first-pass crawler will not — they see an empty shell. For a shop whose whole
 * acquisition plan is "found in search, shared on WhatsApp", that is fatal.
 *
 * So every public page route is rendered here, at the edge, into complete HTML:
 * a real `<h1>`, real copy, canonical URL, Open Graph tags and JSON-LD. The
 * client bundle then boots on top of it, finds the same markup it would have
 * produced, and takes over without a flash. One source of truth for the words
 * (`src/seo-copy.js`), consumed by both the server renderer and the client
 * views, so the two can never drift.
 *
 * Everything private (/staff, /admin, /checkout, /track/*) is deliberately NOT
 * server-rendered: those pages get `noindex` and the bare shell.
 */
import type { Campaign, Env, ProductRow } from './types';
import { getSettings, listAreas, listProducts, meatAvailability, toPublicProduct } from './catalog';
import { CAMPAIGNS, isCampaign } from './bootstrap';
import { embedUrl } from '../../src/track-analytics.js';
import {
  BRAND,
  COMPARISON,
  DEFAULT_FAQ,
  LANDING_PAGES,
  REVIEW_WALL_MAX,
  type LandingKey,
  type LandingPage
} from '../../src/seo-copy.js';
import { paymentTokens, pricingTokens, resolveFaq, resolveLanding } from '../../src/pricing.js';
import { stkLive } from './paystack';

/* -------------------------------------------------------------------------- */
/* Site constants                                                             */
/* -------------------------------------------------------------------------- */

/** Set SITE_URL in production (`wrangler pages secret`/vars) for absolute URLs. */
export function siteUrl(env: Env, request?: Request): string {
  const configured = String(env.SITE_URL ?? env.SITE_ORIGIN ?? '').trim().replace(/\/+$/, '');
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

/**
 * Absolute asset URLs are required by Open Graph, Twitter cards and the Google
 * Merchant feed: a consumer validating the page has no origin to resolve
 * `/img/classic.jpg` against.
 */
const absolute = (base: string, path: string): string =>
  /^https?:\/\//i.test(path) ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;

/* -------------------------------------------------------------------------- */
/* Reviews                                                                    */
/* -------------------------------------------------------------------------- */

export interface PublicReview {
  name: string;
  rating: number;
  body: string;
  productId: string;
  createdAt: number;
}

/**
 * Approved reviews only. This is the single choke point: if a review has not
 * been approved by the owner it cannot reach the storefront, the landing pages,
 * the JSON-LD or the aggregate rating.
 */
export async function listPublicReviews(env: Env, limit = REVIEW_WALL_MAX): Promise<PublicReview[]> {
  const { results } = await env.DB.prepare(
    `SELECT name, rating, body, product_id, created_at
       FROM reviews
      WHERE approved = 1 AND trim(body) <> ''
      ORDER BY created_at DESC
      LIMIT ?`
  )
    .bind(limit)
    .all<{ name: string; rating: number; body: string; product_id: string; created_at: number }>();

  return (results ?? []).map(r => ({
    name: r.name || 'A customer',
    rating: r.rating,
    body: r.body,
    productId: r.product_id ?? '',
    createdAt: r.created_at
  }));
}

export interface RatingSummary {
  count: number;
  average: number;
}

export const summarise = (reviews: PublicReview[]): RatingSummary => {
  if (!reviews.length) return { count: 0, average: 0 };
  const average = reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length;
  return { count: reviews.length, average: Math.round(average * 10) / 10 };
};

/**
 * A product's own rating. The site-wide summary must never be attached to one
 * flavour's Product schema: a Classic pack would then advertise the cheese
 * reviews, which is both misleading and against Google's review guidelines.
 * A review left without a product id counts towards the shop, not a pack.
 */
export const summariseFor = (reviews: PublicReview[], productId: string): RatingSummary =>
  summarise(reviews.filter(r => r.productId === productId));

/* -------------------------------------------------------------------------- */
/* JSON-LD                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `</script>` inside a string literal would terminate the tag early and let
 * page content inject markup. Escaping `<` as `\u003c` is the standard fix and
 * keeps the JSON valid.
 */
export const jsonLdScript = (data: unknown): string =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

export function localBusinessLd(
  env: Env,
  base: string,
  opts: {
    whatsapp?: string;
    supportPhone?: string;
    areas?: string[];
    ratings?: RatingSummary;
    /** Derived from the live menu, never a hardcoded range. */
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
    telephone: opts.supportPhone || opts.whatsapp || undefined,
    priceRange: opts.priceRange || `KES ${BRAND.currency}`, 
    currenciesAccepted: 'KES',
    paymentAccepted: 'M-Pesa',
    servesCuisine: 'Kenyan, Nyama Choma, Sausages',
    address: {
      '@type': 'PostalAddress',
      addressLocality: 'Nairobi',
      addressRegion: 'Nairobi County',
      addressCountry: 'KE'
    },
    geo: { '@type': 'GeoCoordinates', latitude: -1.2921, longitude: 36.8219 },
    areaServed: (opts.areas ?? []).slice(0, 40).map(name => ({ '@type': 'Place', name: `${name}, Nairobi` })),
    openingHoursSpecification: {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      opens: '09:00',
      closes: '21:00'
    },
    sameAs: sameAs.length ? sameAs : undefined,
    ...(opts.ratings && opts.ratings.count > 0
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: opts.ratings.average,
            reviewCount: opts.ratings.count,
            bestRating: 5,
            worstRating: 1
          }
        }
      : {})
  };
}

export function productLd(base: string, products: ProductRow[], reviews: PublicReview[]) {
  return products.map(p => {
    const ratings = summariseFor(reviews, p.id);
    return {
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
      availability: p.stock === 1 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
      seller: { '@id': `${base}/#business` }
    },
    ...(ratings.count > 0
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: ratings.average,
            reviewCount: ratings.count,
            bestRating: 5,
            worstRating: 1
          }
        }
      : {})
    };
  });
}

export const faqLd = (faq: readonly (readonly [string, string])[]) => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: faq.map(([q, a]) => ({
    '@type': 'Question',
    name: q,
    acceptedAnswer: { '@type': 'Answer', text: a }
  }))
});

export const breadcrumbLd = (base: string, trail: { name: string; path: string }[]) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: trail.map((t, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name: t.name,
    item: `${base}${t.path}`
  }))
});

/* -------------------------------------------------------------------------- */
/* Page metadata                                                              */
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

/* -------------------------------------------------------------------------- */
/* Route catalogue                                                            */
/* -------------------------------------------------------------------------- */

export const STATIC_PAGES = ['/', '/order', '/about', '/faq', '/contact'] as const;

export const LANDING_KEYS = Object.keys(LANDING_PAGES) as LandingKey[];

/** Paths that must never be indexed, never appear in a sitemap, never be cached. */
export const isPrivatePath = (path: string): boolean =>
  /^\/(staff|admin|checkout|track)(\/|$)/.test(path) || path.startsWith('/api/');

/**
 * Maps a public URL path onto either a landing page or a static page. Used by
 * the renderer, the sitemap and the tests so all three agree on what exists.
 */
export function resolvePublicPage(pathname: string): { kind: 'landing'; key: LandingKey } | { kind: 'static'; path: string } | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  for (const key of LANDING_KEYS) {
    if (key && `/${key}` === clean) return { kind: 'landing', key };
  }
  if (clean === '/' || clean === '/order' || clean === '/about' || clean === '/faq' || clean === '/contact') {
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
  campaign: Campaign;
  campaignHeadline: string;
  campaignRibbon: string;
  reviews: PublicReview[];
  ratings: RatingSummary;
  /** Which meats are live, so the waiting list matches the menu. */
  meats: Record<string, boolean>;
  faq: readonly (readonly [string, string])[];
  whatsapp?: string;
  supportPhone?: string;
  videos: Record<string, string>;
  /** Which payment rails are actually configured, so copy never over-promises. */
  payment: { live: boolean; till: string; paybill: string };
  paymentSentence: string;
  paymentPromise: string;
  /** Prices resolved from D1, for copy tokens and structured data. */
  pricing: Record<string, string>;
  priceRange: string;
}

export async function buildContext(env: Env, base: string, faq = DEFAULT_FAQ): Promise<RenderContext> {
  const [products, meats, areaRows, settings, reviews] = await Promise.all([
    listProducts(env),
    meatAvailability(env),
    listAreas(env),
    getSettings(env),
    listPublicReviews(env)
  ]);

  const campaign: Campaign = isCampaign(settings.campaign) ? settings.campaign : 'standard';
  const preset = CAMPAIGNS[campaign];
  const payment = {
    live: stkLive(env),
    till: String(settings.mpesa_till ?? '').trim(),
    paybill: String(settings.mpesa_paybill ?? '').trim()
  };
  const paymentCopy = paymentTokens(payment);
  const pricing = pricingTokens(products, areaRows, payment);
  const livePrices = products.map(p => p.price).filter(n => Number.isFinite(n) && n > 0);
  const priceRange = livePrices.length
    ? `KES ${Math.min(...livePrices).toLocaleString('en-KE')} – ${Math.max(...livePrices).toLocaleString('en-KE')}`
    : `KES`;

  return {
    env,
    base,
    products,
    publicProducts: products.map(p => toPublicProduct(p, meats)),
    areas: areaRows.map(a => ({ name: a.name, fee: a.fee, kind: a.kind })),
    campaign,
    campaignHeadline: settings.campaign_headline || preset.headline,
    campaignRibbon: settings.campaign_ribbon?.trim() || preset.ribbon,
    reviews,
    ratings: summarise(reviews),
    meats,
    faq: resolveFaq(faq, pricing),
    whatsapp: settings.whatsapp || undefined,
    supportPhone: String(settings.support_phone ?? '').trim() || undefined,
    payment,
    paymentSentence: paymentCopy.paymentSentence,
    paymentPromise: paymentCopy.paymentPromise,
    videos: {
      grill: settings['videos.grill'] ?? '',
      pan: settings['videos.pan'] ?? '',
      bake: settings['videos.bake'] ?? ''
    },
    pricing,
    priceRange
  };
}

/**
 * The `<head>` for a public page: everything a crawler or a social preview
 * needs, and nothing it does not.
 */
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
    `<meta name="geo.region" content="KE-110">`,
    `<meta name="geo.placename" content="Nairobi">`
  ];
  for (const block of meta.jsonLd ?? []) tags.push(jsonLdScript(block));
  return tags.join('\n');
}

/* ---------------------------------------------------------------- sections -- */

const priceLine = (p: { price: number }) =>
  `<p class="price">${ksh(p.price)} <span class="muted">for 800&nbsp;g</span></p>`;

function heroSection(ctx: RenderContext, meta: PageMeta) {
  const hero = ctx.publicProducts[0];
  /*
   * The class list mirrors what the client renders. Serving a different shape
   * would make the page visibly jump the moment the bundle boots, and the
   * client's hero is a mobile-first grid keyed off `.hero-top .hero-copy`.
   */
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
      .map(p => `<img src="${esc(p.img)}" alt="" width="640" height="480" loading="eager" decoding="async">`)
      .join('')}</div>
  </div>
</section>`;
}

function comparisonSection() {
  const rows = COMPARISON.map(
    ([theirs, ours]) =>
      `<tr><th scope="row">${esc(ours.label)}</th><td class="ours">${esc(ours.value)}</td><td class="theirs">${esc(theirs)}</td></tr>`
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

function flavourSection(ctx: RenderContext) {
  return `<section class="wrap" id="packs" aria-labelledby="packs-h">
  <div class="head"><h2 id="packs-h">Three flavours, one obsession</h2>
  <p class="muted">Every pack is 800&nbsp;g of coarse-cut pork, made by hand in Nairobi.</p></div>
  ${ctx.publicProducts
    .map(
      p => `<article class="flavour-card" id="flavour-${esc(p.id)}">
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
              : `<button type="button" class="btn" disabled>${p.soldOut ? 'Sold out today' : 'Coming soon'}</button>`
          }
          <a class="btn line" href="/product/${esc(p.id)}">View pack</a>
        </div>
      </div>
    </article>`
    )
    .join('')}
  <p class="center"><a class="link" href="#choose">Not sure? Let us choose for you in two taps</a></p>
</section>`;
}

function bestFor(id: string): string {
  if (id === 'chilli') return 'Weekend choma, and anyone who likes heat';
  if (id === 'cheese') return 'Hosting, and getting children to eat well';
  return 'Breakfast fry-up, and the family staple';
}

function chooseSection(ctx: RenderContext) {
  const p = ctx.publicProducts.find(x => x.id === 'classic') ?? ctx.publicProducts[0];
  const whoOpts: [string, number][] = [
    ['Just me, or two of us', 1],
    ['A family of four', 2],
    ['A crowd of six or more', 3]
  ];
  const heatOpts = ctx.publicProducts.map(x => [
    x.id === 'chilli' ? 'Bring the chilli' : x.id === 'cheese' ? 'Make it cheesy' : 'Keep it classic',
    x.id
  ] as [string, string]);
  return `<section class="section wrap" id="choose" aria-labelledby="choose-h">
  <div class="chooser">
    <div>
      <h2 id="choose-h">Not sure what to get?</h2>
      <p class="muted" style="margin-top:14px">Two taps and we’ll suggest your pack.</p>
      <fieldset class="choices"><legend>Who are you feeding?</legend><div class="seg">${whoOpts
        .map(
          ([text, val]) =>
            `<button type="button" data-act="who" data-arg="${val}" aria-pressed="${val === 2}">${esc(text)}</button>`
        )
        .join('')}</div></fieldset>
      <fieldset class="choices"><legend>What flavour mood?</legend><div class="seg">${heatOpts
        .map(
          ([text, val]) =>
            `<button type="button" data-act="heat" data-arg="${esc(val)}" aria-pressed="${val === p?.id}">${esc(text)}</button>`
        )
        .join('')}</div></fieldset>
    </div>
    <div class="verdict waves" aria-live="polite">
      ${
        p
          ? `<img src="${esc(p.img)}" alt=""><h3>2 × ${esc(p.short)}</h3>
             <p>2 packs of 800 g</p>
             <p class="price">${ksh(p.price * 2)}</p>
             ${p.available ? `<button type="button" class="btn go" data-act="pick" data-arg="${esc(p.id)}">Add to bag</button>` : '<p>Sold out today. Try another flavour.</p>'}`
          : ''
      }
    </div>
  </div>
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
      <li><h3>Pay when ready</h3><p class="muted">No payment until your pack is packed.</p></li>
      <li><h3>Delivered to your door</h3><p class="muted">Across Nairobi, straight from our kitchen. Follow it live.</p></li>
    </ol>
  </div>
</section>`;
}

function reviewsSection(ctx: RenderContext) {
  if (!ctx.reviews.length) return '';
  const cards = ctx.reviews
    .map(
      r => `<li class="review">
      <p class="stars" aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</p>
      <blockquote><p>${esc(r.body)}</p></blockquote>
      <p class="by">${esc(r.name)} <span class="muted">· verified purchase</span></p>
    </li>`
    )
    .join('');
  return `<section class="section waves" id="reviews" aria-labelledby="reviews-h">
  <div class="wrap">
    <div class="head">
      <h2 id="reviews-h">What people said after the first pack</h2>
      <p class="muted">${ctx.ratings.average} out of 5 from ${ctx.ratings.count} verified ${plural(ctx.ratings.count, 'review')}. Only customers who received an order can leave one.</p>
    </div>
    <ul class="review-wall">${cards}</ul>
  </div>
</section>`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The same clip block the browser renders. `embedUrl` is shared with the client
 * so the server and the client cannot disagree about what a pasted link is.
 */
function cookClip(url: string | undefined, name: string): string {
  if (!url) return `<span class="muted">Video coming soon</span>`;
  const src = embedUrl(url);
  if (!src) {
    return `<a class="link" href="${esc(url)}" target="_blank" rel="noopener">Watch the ${esc(name.toLowerCase())} clip</a>`;
  }
  return `<details class="clip">
      <summary>Watch the ${esc(name.toLowerCase())} clip</summary>
      <div class="clip-frame">
        <iframe src="${esc(src)}" title="${esc(name)} clip" loading="lazy" allowfullscreen
          allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          referrerpolicy="strict-origin-when-cross-origin"></iframe>
      </div>
    </details>`;
}

function cookingSection(ctx: RenderContext) {
  const methods: [keyof RenderContext['videos'], string, string][] = [
    ['grill', 'Grill', '6–8 min over medium coals, turning once. Best for choma.'],
    ['pan', 'Pan-fry', '8 min in a dry pan on medium heat, turning every 2 minutes.'],
    ['bake', 'Bake', '18 min at 200°C on a lined tray, turning once halfway.']
  ];
  return `<section class="section wrap" id="cooking" aria-labelledby="cooking-h">
  <div class="head">
    <h2 id="cooking-h">How to cook them: grill, pan-fry or bake</h2>
    <p class="muted">Fully seasoned and ready to cook. No boiling, no piercing, no guessing.</p>
  </div>
  <ol class="cook-steps">
    ${methods
      .map(
        ([key, name, text]) => `<li>
      <h3>${esc(name)}</h3>
      <p>${esc(text)}</p>
      ${
        cookClip(ctx.videos[key], name)
      }
    </li>`
      )
      .join('')}
  </ol>
  <p class="muted">Keep refrigerated and cook within 3 days, or freeze on the day it arrives and cook within 2 months.</p>
</section>`;
}

/**
 * The "more meats" waiting list. It is rendered here — form, labels, options —
 * because this is the one place a visitor with no JavaScript can still leave a
 * phone number: the form posts to /api/leads natively, and the bundle upgrades
 * the submit to an in-page one when it boots.
 */
function meatsSection(ctx: RenderContext) {
  const soon = Object.keys(ctx.meats).filter(m => !ctx.meats[m]);
  const live = Object.keys(ctx.meats).filter(m => ctx.meats[m]);
  if (!Object.keys(ctx.meats).length) return '';
  return `<section class="wrap" id="meats" aria-labelledby="meat-h" style="padding-bottom:var(--space)">
  <ul class="meat-list">${Object.keys(ctx.meats)
    .map(
      m =>
        `<li class="${ctx.meats[m] ? '' : 'soon'}"><b>${esc(m)}</b><span class="chip ${ctx.meats[m] ? 'ok' : ''}">${
          ctx.meats[m] ? 'Available now' : 'Coming soon'
        }</span></li>`
    )
    .join('')}</ul>
  <form class="stack sticky" data-form="lead" method="post" action="/api/leads" novalidate>
    <h2 id="meat-h">More meats are on the way</h2>
    <p class="muted">Leave your phone number and we’ll message you when the next meat goes live.</p>
    <div class="f"><label for="lead">Phone number for launch alerts</label>
      <input id="lead" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="07XX XXX XXX">
      <small class="muted">07XX XXX XXX</small>
    </div>
    <div class="f"><label for="lead-meat">Which meat?</label>
      <select id="lead-meat" name="meat">${soon
        .concat(['Any'])
        .map(m => `<option value="${esc(m)}">${m === 'Any' ? 'Any of them' : esc(m)}</option>`)
        .join('')}</select>
    </div>
    <button class="btn go">Notify me</button>
    <p class="muted small">Only used to tell you when a new meat goes live. No spam, no account.</p>
  </form>
</section>`;
}

/**
 * The no-JS signup lands back on the page with ?notified=1. Confirming it in the
 * markup is the whole point of the booking-off: a visitor who submits a form
 * and sees nothing change assumes it failed, and submits again — or leaves.
 */
function confirmedSignup(meta: MetaWithLanding): string {
  const q = meta.query;
  if (q?.get('notified') !== '1') return '';
  const meat = String(q.get('meat') ?? '').slice(0, 20);
  return `<div class="wrap"><p class="notice ok" role="status">
    You’re on the list${meat ? ` for ${esc(meat)}` : ''}. We’ll message you the moment it goes live.
  </p></div>`;
}

/** The referral block, with the same pitch the client sends. */
function shareSection(base: string): string {
  return `<section class="wrap" aria-labelledby="share-h" style="padding-bottom:var(--space)">
  <h2 id="share-h">Know someone who hosts?</h2>
  <p class="muted">Send them a pack. If they order, we will know it came from you.</p>
  <p><a class="btn line" target="_blank" rel="noopener" href="${esc(whatsappShare(base))}">Share on WhatsApp</a></p>
</section>`;
}

/**
 * wa.me link with the attribution tag built in, built on the server so it works
 * before the bundle loads. The URL must be absolute: `/?utm_source=…` means
 * nothing to a recipient in a chat, so the shared link would arrive dead.
 * Mirrors `shareUrl` in track-analytics.js.
 */
function whatsappShare(base: string): string {
  const text =
    'Handmade 800g pork sausages, real meat and no filler, delivered across Nairobi the same day. You pay by M-Pesa only once your pack is packed — have a look:';
  return `https://wa.me/?text=${encodeURIComponent(`${text} ${base}/?utm_source=whatsapp_share&utm_medium=referral`)}`;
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
      ? `Delivering to ${ctx.areas.filter(a => a.kind === 'rider').length} Nairobi estates from ${ksh(Math.min(...ctx.areas.map(a => a.fee)))}`
      : 'Nairobi delivery'
  } · Pickup Mtaani available</p>
</section>`;
}

/* ------------------------------------------------------------- page bodies -- */

/**
 * The `/` landing page. Full persuasive arc: desire, proof, objection handling,
 * then the ask.
 */
export async function renderLanding(ctx: RenderContext, meta: MetaWithLanding): Promise<string> {
  const landing = resolveLanding(meta.landing, ctx.pricing);
  return [
    heroSection(ctx, meta),
    confirmedSignup(meta),
    campaignRibbon(ctx),
    comparisonSection(),
    flavourSection(ctx),
    chooseSection(ctx),
    landing
      ? `<section class="section wrap" aria-labelledby="deep-h">
          <p class="lede">${esc(landing.intro)}</p>
          ${landing.sections
            .map(
              (sec: { h2: string; body: string }) => `<article class="deep">
            <h2 id="deep-h">${esc(sec.h2)}</h2>
            <p>${esc(sec.body)}</p>
          </article>`
            )
            .join('')}
        </section>`
      : '',
    howSection(ctx),
    reviewsSection(ctx),
    cookingSection(ctx),
    meatsSection(ctx),
    faqSection(ctx),
    closingSection(ctx),
    shareSection(ctx.base)
  ]
    .filter(Boolean)
    .join('\n');
}

function campaignRibbon(ctx: RenderContext): string {
  if (!ctx.campaignRibbon && ctx.campaign === 'standard') return '';
  if (!ctx.campaignHeadline && !ctx.campaignRibbon) return '';
  return `<div class="ribbon campaign" role="note">
    <strong>${esc(ctx.campaignHeadline)}</strong>
    ${ctx.campaignRibbon ? `<span>${esc(ctx.campaignRibbon)}</span>` : ''}
  </div>`;
}

const minFee = (ctx: RenderContext): number => {
  const fees = ctx.areas.map(a => a.fee);
  return fees.length ? Math.min(...fees) : 0;
};

/** `/order` — the fast, zero-pitch grid for repeat buyers. */
/**
 * How many buyer questions /order prints under the grid, and therefore how many
 * it may claim in FAQPage structured data. Shared with render.ts.
 */
export const ORDER_FAQ_COUNT = 4;

export async function renderOrderPage(ctx: RenderContext, meta: PageMeta): Promise<string> {
  return `<div class="wrap page" id="order">
  <header><h1>${esc(meta.h1)}</h1><p class="muted">${esc(meta.description)}</p></header>
  <div class="order-grid">${ctx.publicProducts
    .map(
      p => `<article class="order-card ${p.available ? '' : 'soldout'}">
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
          : `<button type="button" class="btn" disabled>${p.soldOut ? 'Sold out today' : 'Coming soon'}</button>`
      }
    </article>`
    )
    .join('')}</div>
  <p class="muted center">Nothing is charged now. ${esc(ctx.paymentPromise)}</p>

  <section class="section" aria-labelledby="how-order-h">
    <h2 id="how-order-h">How ordering works</h2>
    <ol class="how-list">
      <li><b>Pick your packs.</b> Every pack is 800&nbsp;g, roughly 8–10 thick sausages — enough for four people as a main, or six alongside a choma spread.</li>
      <li><b>Tell us where.</b> Choose your Nairobi estate and the delivery fee appears before you commit. Pickup Mtaani is the cheapest option if you are passing through town.</li>
      <li><b>We cook and pack it.</b> Most orders are packed within the hour, and your tracking link shows exactly which stage the kitchen is on.</li>
      <li><b>You pay by M-Pesa, only when it is packed.</b> ${esc(ctx.paymentSentence)}</li>
    </ol>
  </section>

  <section class="section" aria-labelledby="delivery-h">
    <h2 id="delivery-h">Delivery across Nairobi</h2>
    <p>Same-day delivery to estates across Nairobi, from ${ksh(minFee(ctx))}. ${
      ctx.areas.filter(a => a.kind === 'pickup').length
        ? 'There is also a Pickup Mtaani point at a flat rate.'
        : ''
    } The exact fee for your estate is shown at checkout before you order, and never changes afterwards.</p>
    <p class="muted">Popular drop-offs: ${ctx.areas
      .slice(0, 8)
      .map(a => esc(a.name))
      .join(', ')} and ${Math.max(0, ctx.areas.length - 8)} more.</p>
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

/** Small static pages, server-rendered so they are indexable too. */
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
        ${ctx.supportPhone ? `<p><a class="btn line" href="tel:${esc(ctx.supportPhone)}">Get help: ${esc(ctx.supportPhone)}</a></p>` : ''}
        ${ctx.whatsapp ? `<p><a class="btn go" href="https://wa.me/254${esc(ctx.whatsapp.replace(/^0/, ''))}">WhatsApp ${esc(ctx.whatsapp)}</a></p>` : ''}
        ${!ctx.supportPhone && !ctx.whatsapp ? '<p class="muted">The owner has not published a support number yet. Track your order or use the social links below.</p>' : ''}
        <p><a class="link" href="/track">Track an order</a></p>
        <p><a class="link" href="/faq">Read the questions we get most</a></p>
      </div></div>`;
  }
  return '';
}

/* -------------------------------------------------------------------------- */
/* Metadata table                                                             */
/* -------------------------------------------------------------------------- */

/** A PageMeta that also carries the landing copy (intro + deep sections). */
export interface MetaWithLanding extends PageMeta {
  landing?: LandingPage;
  /** The request's query string, when the caller has one (for ?notified=1). */
  query?: URLSearchParams;
}

export function landingMeta(key: LandingKey, base: string): MetaWithLanding {
  const page = LANDING_PAGES[key];
  return {
    path: `/${key}`,
    title: page.title,
    description: page.description,
    h1: page.h1,
    canonical: `${base}/${key}`,
    ogImage: page.ogImage ?? '/img/classic.jpg',
    jsonLd: [],
    landing: page
  };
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
        canonical: `${base}/`
      };
    case '/order':
      return {
        path: '/order',
        title: 'Order sausages in Nairobi — Classic, Chilli Honey, Cheese',
        description: 'Pick your flavours and quantities. Same-day delivery across Nairobi, or Pickup Mtaani.',
        h1: 'Order your packs',
        canonical: `${base}/order`
      };
    case '/about':
      return {
        path: '/about',
        title: 'About Perfect Bite 254 — made by hand, fresh every day in Nairobi',
        description: 'Our own spice mix, coarse-cut meat and no fillers. Made in small batches in Nairobi.',
        h1: 'Made by hand, fresh every day',
        canonical: `${base}/about`
      };
    case '/faq':
      return {
        path: '/faq',
        title: 'Sausage delivery in Nairobi — your questions answered',
        description: 'Pack weight, shelf life, delivery estates and fees, and how paying by M-Pesa when your pack is ready works.',
        h1: 'Questions, answered',
        canonical: `${base}/faq`
      };
    case '/contact':
      return {
        path: '/contact',
        title: 'Talk to Perfect Bite 254 — WhatsApp and order tracking',
        description: 'Reach the kitchen on WhatsApp, or follow your order live.',
        h1: 'Talk to us',
        canonical: `${base}/contact`
      };
    default:
      return { path, title: BRAND.name, description: BRAND.tagline, h1: BRAND.name, canonical: `${base}${path}`, noindex: true };
  }
}

/** Every indexable public URL, for the sitemap and the SEO tests. */
export function publicPaths(ctx: { products: ProductRow[] }): { path: string; priority: string; changefreq: string }[] {
  return [
    { path: '/', priority: '1.0', changefreq: 'daily' },
    { path: '/order', priority: '0.9', changefreq: 'daily' },
    ...LANDING_KEYS.map(k => ({ path: `/${k}`, priority: '0.9', changefreq: 'weekly' })),
    ...ctx.products.map(p => ({ path: `/product/${p.id}`, priority: '0.8', changefreq: 'weekly' })),
    { path: '/faq', priority: '0.5', changefreq: 'monthly' },
    { path: '/about', priority: '0.5', changefreq: 'monthly' },
    { path: '/contact', priority: '0.4', changefreq: 'monthly' }
  ];
}
