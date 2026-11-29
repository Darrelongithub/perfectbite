/**
 * Turns a route into complete HTML.
 *
 * The shipped `dist/index.html` is the shell: `<head>` with the hashed CSS/JS
 * and an empty `<div id="main">`. Here we take that shell, inject the real
 * title/description/canonical/OG/JSON-LD into `<head>` and the real page markup
 * into `<main>`, and return it. Result: a crawler sees a finished page, a
 * first-time visitor sees it painted before the JS finishes, and the client
 * bundle then boots and takes over the exact same DOM.
 *
 * Design choices worth stating:
 *   - String surgery on the shell, not a template engine: the shell is ours and
 *     has exactly one `<head>` and one `<main>`. Simpler to read, and no
 *     dependency to keep updated.
 *   - Private routes are NOT rendered here. They get the bare shell plus
 *     `noindex`, because their content is per-session and must never be cached
 *     at the edge.
 *   - Everything user-supplied is escaped by the callers (see `esc`).
 */
import type { Env, ProductRow } from './types';
import {
  buildContext,
  esc,
  faqLd,
  head,
  landingMeta,
  localBusinessLd,
  ORDER_FAQ_COUNT,
  productLd,
  publicPaths,
  renderLanding,
  renderOrderPage,
  renderStaticPage,
  resolvePublicPage,
  siteUrl,
  staticMeta,
  type MetaWithLanding,
  type PageMeta,
  type RenderContext
} from './seo';
import { LANDING_PAGES } from '../../src/seo-copy.js';
import type { LandingKey } from '../../src/seo-copy.js';

/* -------------------------------------------------------------------------- */
/* Shell surgery                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The shell's content container. Matching on `id="main"` rather than a bare
 * `<main>` is deliberate: the shell carries an explanatory HTML comment that
 * mentions the element, and a loose pattern would inject the page into the
 * comment and produce a document with no body at all.
 */
const MAIN_OPEN = /<main\b[^>]*\bid="main"[^>]*>/i;

/** Replace the shell's `<head>` metadata with this page's, keeping our CSS/JS. */
interface MetaWithCtx extends MetaWithLanding {
  ctx?: RenderContext;
}


function injectHead(shell: string, meta: MetaWithCtx): string {
  const tags = head(meta.ctx as RenderContext, meta);
  // Drop the shell's own title/description/robots/canonical/og/twitter tags:
  // duplicates are a real SEO problem (conflicting canonicals get ignored).
  const cleaned = shell
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[^>]*>/gi, '')
    .replace(/<meta\s+name="robots"[^>]*>/gi, '')
    .replace(/<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/<meta\s+property="og:[^"]*"[^>]*>/gi, '')
    .replace(/<meta\s+name="twitter:[^"]*"[^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n');
  return cleaned.replace('</head>', `${tags}\n</head>`);
}

/** Put server-rendered markup inside `<main>`, keeping the shell intact. */
function injectBody(shell: string, body: string): string {
  const open = MAIN_OPEN.exec(shell);
  if (!open) return shell; // shell shape changed; better a JS app than a broken page
  const start = open.index + open[0].length;
  const end = shell.indexOf('</main>', start);
  if (end === -1) return shell;
  return shell.slice(0, start) + body + shell.slice(end);
}

/* -------------------------------------------------------------------------- */
/* Route → HTML                                                               */
/* -------------------------------------------------------------------------- */

export interface RenderResult {
  html: string;
  status: number;
  meta: PageMeta;
  cacheSeconds: number;
}

async function shellText(assets: { fetch: (req: Request) => Promise<Response> }, base: string): Promise<string> {
  const res = await assets.fetch(new Request(`${base}/index.html`));
  return res.text();
}

/**
 * Renders `/`, `/order`, the three landing pages, `/about`, `/faq`, `/contact`
 * and `/product/:id`. Returns null for anything else so the caller can fall
 * back to the bare shell.
 */
export async function renderPublicPage(
  pathname: string,
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string,
  search = ''
): Promise<RenderResult | null> {
  const resolved = resolvePublicPage(pathname);
  if (!resolved) return null;

  const ctx = await buildContext(env, base);
  const shell = await shellText(assets, base);

  const jsonLd: unknown[] = [
    localBusinessLd(env, base, {
      whatsapp: ctx.whatsapp, supportPhone: ctx.supportPhone,
      areas: ctx.areas.filter(a => a.kind === 'rider').map(a => a.name),
      ratings: ctx.ratings,
      priceRange: ctx.priceRange
    }),
    ...productLd(base, ctx.products, ctx.reviews),
    faqLd(ctx.faq)
  ];

  let meta: MetaWithCtx;
  let body: string;

  if (resolved.kind === 'landing') {
    meta = landingMeta(resolved.key, base) as MetaWithCtx;
    meta.jsonLd = jsonLd;
    meta.ctx = ctx;
    body = await renderLanding(ctx, meta);
  } else if (resolved.path === '/order') {
    meta = staticMeta('/order', base) as MetaWithCtx;
    meta.jsonLd = [
      localBusinessLd(env, base, { whatsapp: ctx.whatsapp, supportPhone: ctx.supportPhone, areas: ctx.areas.map(a => a.name), priceRange: ctx.priceRange }),
      ...productLd(base, ctx.products, ctx.reviews),
      /*
       * /order prints the first four buyer questions under the grid, so it
       * carries FAQ schema for exactly those. Structured data describing
       * questions the page does not show is a violation, hence the shared
       * constant rather than a second hand-written list.
       */
      faqLd(ctx.faq.slice(0, ORDER_FAQ_COUNT))
    ];
    meta.ctx = ctx;
    body = await renderOrderPage(ctx, meta);
  } else {
    meta = staticMeta(resolved.path, base) as MetaWithCtx;
    meta.jsonLd = resolved.path === '/'
      ? jsonLd
      : [localBusinessLd(env, base, { whatsapp: ctx.whatsapp, supportPhone: ctx.supportPhone }), faqLd(ctx.faq)];
    meta.ctx = ctx;
    if (resolved.path === '/') {
      /* The no-JS signup comes back to /?notified=1; confirm it in the markup. */
      meta.query = new URLSearchParams(search);
      body = await renderLanding(ctx, meta);
    } else {
      body = await renderStaticPage(ctx, meta);
    }
  }

  let html = injectHead(shell, meta);
  html = injectBody(html, body);

  return { html, status: 200, meta, cacheSeconds: 300 };
}

/** `/product/:id` — a real product page, not a client-only route. */
export async function renderProductPage(
  id: string,
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string
): Promise<RenderResult | null> {
  const ctx = await buildContext(env, base);
  const index = ctx.products.findIndex(p => p.id === id);
  const product = index >= 0 ? ctx.products[index] : undefined;
  const pub = index >= 0 ? ctx.publicProducts[index] : undefined;
  if (!product || !pub) return null;
  const shell = await shellText(assets, base);

  const meta: MetaWithCtx = {
    path: `/product/${product.id}`,
    title: `${product.name} — 800g fresh pack, Nairobi | Perfect Bite 254`,
    description: `${product.description} 800 g pack, ${pub.available ? 'in stock and delivered same day in Nairobi' : 'currently sold out'}. Pay by M-Pesa only when your pack is packed.`,
    h1: product.name,
    ogType: 'product',
    ogImage: product.img,
    canonical: `${base}/product/${product.id}`,
    jsonLd: [
      localBusinessLd(env, base, { whatsapp: ctx.whatsapp, supportPhone: ctx.supportPhone, ratings: ctx.ratings, priceRange: ctx.priceRange }),
      ...productLd(base, [product], ctx.reviews),
      faqLd(ctx.faq)
    ],
    ctx
  };

  const body = `<div class="wrap page product" id="product-${esc(product.id)}">
  <img class="product-img" src="${esc(product.img)}" alt="${esc(product.name)}" width="800" height="600">
  <div>
    <h1>${esc(product.name)}</h1>
    <p class="price">KSh&nbsp;${product.price.toLocaleString('en-KE')}</p>
    <p>${esc(product.description)}</p>
    <dl class="facts">
      <dt>Pack size</dt><dd>800&nbsp;g</dd>
      <dt>Meat</dt><dd>${esc(product.meat)}</dd>
      <dt>Ways to cook</dt><dd>Grill, pan-fry or bake</dd>
      <dt>Payment</dt><dd>M-Pesa, when your pack is ready</dd>
      <dt>Availability</dt><dd>${pub.available ? 'In stock — same-day delivery' : pub.soldOut ? 'Sold out today' : 'Coming soon'}</dd>
    </dl>
    <div class="row">
      ${
        pub.available
          ? `<div class="qty" role="group" aria-label="Quantity for ${esc(product.name)}">
               <button type="button" data-act="prod-qty" data-arg="${esc(product.id)}|-1" aria-label="One less">−</button>
               <output data-qty-for="${esc(product.id)}">1</output>
               <button type="button" data-act="prod-qty" data-arg="${esc(product.id)}|1" aria-label="One more">+</button>
             </div>
             <button type="button" class="btn go" data-act="add-prod" data-arg="${esc(product.id)}">Add to bag</button>`
          : `<button type="button" class="btn" disabled>${pub.soldOut ? 'Sold out today' : 'Coming soon'}</button>`
      }
      <a class="btn line" href="/order">See all packs</a>
    </div>
    <p class="muted">Nothing to pay now. ${esc(ctx.paymentPromise)}</p>
  </div>
</div>`;

  let html = injectHead(shell, meta);
  html = injectBody(html, body);
  return { html, status: 200, meta, cacheSeconds: 300 };
}

/* -------------------------------------------------------------------------- */
/* Feeds                                                                      */
/* -------------------------------------------------------------------------- */

export async function sitemapXml(env: Env, base: string): Promise<string> {
  const products: ProductRow[] = (await buildContext(env, base)).products;
  const urls = publicPaths({ products })
    .map(
      u => `  <url>
    <loc>${esc(base + u.path)}</loc>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

/**
 * Google Merchant Center free-listing feed (RSS 2.0 with the `g:` namespace).
 *
 * `g:price` must be "amount currency" — a bare number is rejected by Merchant
 * Center, and `KES` is a valid ISO 4217 code, so "1200.00 KES" is correct.
 */
export async function merchantFeedXml(env: Env, base: string): Promise<string> {
  const ctx = await buildContext(env, base);
  const items = ctx.publicProducts
    .map(p => {
      const row = ctx.products.find(r => r.id === p.id)!;
      return `    <item>
      <g:id>PB254-${esc(p.id.toUpperCase())}</g:id>
      <g:title>${esc(p.name)} — 800g pack</g:title>
      <g:description>${esc(`${p.description} 800 g pack. Made by hand in Nairobi. Pay by M-Pesa only when your pack is ready.`)}</g:description>
      <g:link>${esc(`${base}/product/${p.id}`)}</g:link>
      <g:image_link>${esc(base + p.img)}</g:image_link>
      <g:price>${row.price}.00 KES</g:price>
      <g:availability>${p.available ? 'in_stock' : 'out_of_stock'}</g:availability>
      <g:condition>new</g:condition>
      <g:brand>Perfect Bite 254</g:brand>
      <g:identifier_exists>no</g:identifier_exists>
      <g:google_product_category>Food, Beverages &amp; Tobacco &gt; Food Items &gt; Meat &amp; Seafood</g:google_product_category>
      <g:product_type>Sausages &gt; ${esc(p.meat)}</g:product_type>
      <g:shipping_weight>0.8 kg</g:shipping_weight>
      <g:custom_label_0>${esc(p.short)}</g:custom_label_0>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Perfect Bite 254</title>
    <link>${esc(base)}/</link>
    <description>Handcrafted 800g gourmet sausages, made by hand in Nairobi.</description>
${items}
  </channel>
</rss>
`;
}

export async function robotsTxt(env: Env, base: string): Promise<string> {
  const indexNowKey = String(env.INDEXNOW_KEY ?? '').trim();
  return `# Perfect Bite 254
User-agent: *
Allow: /
Disallow: /api/
Disallow: /staff
Disallow: /admin
Disallow: /checkout
Disallow: /track
Disallow: /merchant-feed.xml

Sitemap: ${base}/sitemap.xml
${indexNowKey ? `\n# IndexNow verification\nIndexNow-key: ${indexNowKey}\n` : ''}`;
}

/* -------------------------------------------------------------------------- */
/* IndexNow                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Pings IndexNow (Bing/Yandex/Seznam, and Google indirectly via shared indexes)
 * when the menu or campaign changes. Fire-and-forget: a failure here must never
 * make an owner's save fail, and the key may not be configured at all.
 */
export async function pingIndexNow(env: Env, base: string, paths: string[]): Promise<boolean> {
  const key = String(env.INDEXNOW_KEY ?? '').trim();
  if (!key || !paths.length) return false;
  const body = JSON.stringify({
    host: new URL(base).host,
    key,
    keyLocation: `${base}/${key}.txt`,
    urlList: paths.map(p => `${base}${p}`)
  });
  try {
    const res = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body
    });
    return res.ok || res.status === 202;
  } catch {
    return false;
  }
}

/** Landing keys as paths, for the ping list. */
export const landingsAsPaths = () => (Object.keys(LANDING_PAGES) as LandingKey[]).map(k => `/${k}`);

/**
 * The 404 page, rendered rather than redirected. A soft 200 with "not found"
 * copy is one of the most common SEO mistakes: Google indexes the page and
 * starts ranking a dead product URL. A real 404 drops it out of the index.
 */
export async function renderMissing(
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string
): Promise<string> {
  const ctx = await buildContext(env, base);
  const shell = await shellText(assets, base);
  const meta: MetaWithCtx = {
    path: '/404',
    title: 'We could not find that page | Perfect Bite 254',
    description: 'The link may be old, or the pack may have been renamed.',
    h1: 'We could not find that page',
    canonical: `${base}/`,
    noindex: true,
    jsonLd: [localBusinessLd(env, base, { whatsapp: ctx.whatsapp, supportPhone: ctx.supportPhone, priceRange: ctx.priceRange })],
    ctx
  };
  const body = `<div class="wrap page">
  <header><h1>${esc(meta.h1)}</h1><p class="muted">${esc(meta.description)}</p></header>
  <div class="row"><a class="btn go" href="/order">See all packs</a><a class="btn line" href="/track">Track an order</a></div>
</div>`;
  return injectBody(injectHead(shell, meta), body);
}
