/**
 * Turns a public storefront route into complete server-rendered HTML.
 *
 * Private routes (`/staff`, `/admin`, `/checkout`, `/track/*`) are NOT rendered
 * here — they get the bare shell plus `noindex` and `no-store`.
 */
import type { Env, ProductRow } from './types';
import { PACK, SERVING_NOTE, servingAlt } from '../../src/seo-copy.js';
import {
  buildContext,
  esc,
  faqLd,
  head,
  localBusinessLd,
  ORDER_FAQ_COUNT,
  productLd,
  publicPaths,
  renderLanding,
  renderOrderPage,
  renderStaticPage,
  resolvePublicPage,
  staticMeta,
  type PageMeta,
  type RenderContext,
} from './seo';

const MAIN_OPEN = /<main\b[^>]*\bid="main"[^>]*>/i;

interface MetaWithCtx extends PageMeta {
  ctx?: RenderContext;
}

function injectHead(shell: string, meta: MetaWithCtx): string {
  const tags = head(meta.ctx as RenderContext, meta);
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

function injectBody(shell: string, body: string): string {
  const open = MAIN_OPEN.exec(shell);
  if (!open) return shell;
  const start = open.index + open[0].length;
  const end = shell.indexOf('</main>', start);
  if (end === -1) return shell;
  return shell.slice(0, start) + body + shell.slice(end);
}

export interface RenderResult {
  html: string;
  status: number;
  meta: PageMeta;
  cacheSeconds: number;
}

async function shellText(
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string,
): Promise<string> {
  let res = await assets.fetch(new Request(`${base}/`));
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc) res = await assets.fetch(new Request(new URL(loc, base).toString()));
  }
  return res.text();
}

export async function renderPublicPage(
  pathname: string,
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string,
): Promise<RenderResult | null> {
  const resolved = resolvePublicPage(pathname);
  if (!resolved) return null;

  const ctx = await buildContext(env, base);
  const shell = await shellText(assets, base);

  const jsonLd: unknown[] = [
    localBusinessLd(env, base, {
      whatsapp: ctx.whatsapp,
      areas: ctx.areas.filter((a) => a.kind === 'rider').map((a) => a.name),
      priceRange: ctx.priceRange,
    }),
    ...productLd(base, ctx.products),
    faqLd(ctx.faq),
  ];

  const meta: MetaWithCtx = staticMeta(resolved.path, base, ctx.publicProducts);
  meta.ctx = ctx;

  let body: string;
  if (resolved.path === '/order') {
    meta.jsonLd = [
      localBusinessLd(env, base, {
        whatsapp: ctx.whatsapp,
        areas: ctx.areas.map((a) => a.name),
        priceRange: ctx.priceRange,
      }),
      ...productLd(base, ctx.products),
      faqLd(ctx.faq.slice(0, ORDER_FAQ_COUNT)),
    ];
    body = await renderOrderPage(ctx, meta);
  } else if (resolved.path === '/') {
    meta.jsonLd = jsonLd;
    body = await renderLanding(ctx, meta);
  } else {
    meta.jsonLd = [localBusinessLd(env, base, { whatsapp: ctx.whatsapp }), faqLd(ctx.faq)];
    body = await renderStaticPage(ctx, meta);
  }

  let html = injectHead(shell, meta);
  html = injectBody(html, body);
  return { html, status: 200, meta, cacheSeconds: 300 };
}

export async function renderProductPage(
  id: string,
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string,
): Promise<RenderResult | null> {
  const ctx = await buildContext(env, base);
  const index = ctx.products.findIndex((p) => p.id === id);
  const product = index >= 0 ? ctx.products[index] : undefined;
  const pub = index >= 0 ? ctx.publicProducts[index] : undefined;
  if (!product || !pub) return null;
  const shell = await shellText(assets, base);

  const meta: MetaWithCtx = {
    path: `/product/${product.id}`,
    title: `${product.name} | Raw sausage pack, Nairobi | Perfect Bite 254`,
    description: `${(product.description || '').replace(/\.\s*$/, '')}. ${PACK.weightLabel} per pack, ${PACK.countLong}. ${pub.available ? 'In stock.' : 'Sold out today.'} Pay by M-Pesa when your pack is ready.`,
    h1: product.name,
    ogType: 'product',
    ogImage: product.img,
    canonical: `${base}/product/${product.id}`,
    jsonLd: [
      localBusinessLd(env, base, { whatsapp: ctx.whatsapp, priceRange: ctx.priceRange }),
      ...productLd(base, [product]),
      faqLd(ctx.faq),
    ],
    ctx,
  };

  const body = `<div class="wrap page product" id="product-${esc(product.id)}">
  <div class="shot">
    <img class="product-img" src="${esc(product.img)}" alt="${esc(servingAlt(product.name))}" width="800" height="600">
    <p class="serve">${esc(SERVING_NOTE)}</p>
  </div>
  <div>
    <h1>${esc(product.name)}</h1>
    <p class="price">KSh&nbsp;${product.price.toLocaleString('en-KE')}</p>
    <p>${esc(product.description)}</p>
    <dl class="facts">
      <dt>What it is</dt><dd>Raw sausages, for you to cook</dd>
      <dt>Pack size</dt><dd>${PACK.weightLabel}</dd>
      <dt>How many</dt><dd>${PACK.countLong}</dd>
      <dt>Meat</dt><dd>${esc(product.meat)}</dd>
      <dt>Ways to cook</dt><dd>Grill, pan fry or bake</dd>
      <dt>Availability</dt><dd>${pub.available ? 'In stock, ready for dispatch' : 'Sold out today'}</dd>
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
          : `<button type="button" class="btn" disabled>Sold out today</button>`
      }
      <a class="btn line" href="/order">See all packs</a>
    </div>
    <p class="muted">${esc(ctx.pricing.paymentPromise)}</p>
  </div>
</div>`;

  let html = injectHead(shell, meta);
  html = injectBody(html, body);
  return { html, status: 200, meta, cacheSeconds: 300 };
}

export async function sitemapXml(env: Env, base: string): Promise<string> {
  const products: ProductRow[] = (await buildContext(env, base)).products;
  const urls = publicPaths({ products })
    .map(
      (u) => `  <url>
    <loc>${esc(base + u.path)}</loc>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

export async function robotsTxt(_env: Env, base: string): Promise<string> {
  return `# Perfect Bite 254
User-agent: *
Allow: /
Disallow: /api/
Disallow: /staff
Disallow: /admin
Disallow: /checkout
Disallow: /track

Sitemap: ${base}/sitemap.xml
`;
}

export async function renderMissing(
  env: Env,
  assets: { fetch: (req: Request) => Promise<Response> },
  base: string,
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
    jsonLd: [localBusinessLd(env, base, { whatsapp: ctx.whatsapp, priceRange: ctx.priceRange })],
    ctx,
  };
  const body = `<div class="wrap page">
  <header><h1>${esc(meta.h1)}</h1><p class="muted">${esc(meta.description)}</p></header>
  <div class="row"><a class="btn go" href="/order">See all packs</a><a class="btn line" href="/track">Track an order</a></div>
</div>`;
  return injectBody(injectHead(shell, meta), body);
}
