/**
 * Storefront copy + public origin regression suite.
 *
 * Guards three promises that are easy to break silently:
 *
 *   1. The product is RAW sausage. No public page, no structured data field and
 *      no string in the shipped bundle may say the business cooks, prepares or
 *      serves the customer's order, or sell it as cooked food.
 *   2. The catalogue is the source of truth. Names, prices and stock come from
 *      D1 via `/api/bootstrap`, so nothing hardcodes a flavour, a price or a
 *      pack count that an admin edit would leave behind.
 *   3. Every absolute URL the storefront publishes (canonical, Open Graph,
 *      sitemap, robots, JSON-LD ids) is derived from one configured public
 *      origin, and no domain the business does not own is hardcoded.
 *
 * Runs against the live `wrangler pages dev` server, and reads `src/` and
 * `dist/assets/` directly for the client-only strings and the origin helper.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PUBLIC_ORIGIN,
  isLocalOrPreviewHost,
  normaliseOrigin,
  resolvePublicOrigin,
} from '../src/site-url.js';
import {
  PACK,
  PACK_POINTS,
  flavourList,
  RAW_SAUSAGES,
} from '../src/seo-copy.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

let ipCounter = 0;
const nextIp = () => `10.77.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

async function get(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'cf-connecting-ip': nextIp() },
    redirect: 'manual',
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

before(async () => {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error('unhealthy');
  } catch {
    throw new Error(`needs the dev server on ${BASE} — run npm run dev`);
  }
});

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

const textOf = (html) =>
  html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;|&#34;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

const jsonLdBlocks = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1].replace(/\\u003c/g, '<')),
  );

const tag = (html, re) => re.exec(html)?.[1] ?? '';

const appBundle = () => {
  const assets = readdirSync(join(root, 'dist', 'assets'));
  const js = assets.filter((f) => f.startsWith('app.') && f.endsWith('.js')).pop();
  assert.ok(js, 'run `npm run build` first: no app bundle in dist/assets');
  return readFileSync(join(root, 'dist', 'assets', js), 'utf8');
};

const liveProducts = async () =>
  (await (await fetch(`${BASE}/api/bootstrap`)).json()).products ?? [];

/**
 * The copy this branch owns. Product names, descriptions and prices are typed by
 * the owner in /admin/menu, so they are removed before asserting on wording: the
 * suite must never fail because of a legitimately edited product description.
 */
const withoutCatalogueText = (visible, products) => {
  let out = visible;
  for (const p of products) {
    for (const field of [p.description, p.name, p.short]) {
      if (field) out = out.split(field).join(' ');
    }
  }
  return out;
};

/** Copy that promised something the business cannot stand behind. */
const BANNED = [
  'we cook',
  'we’ll cook',
  "we'll cook",
  'cook it fresh',
  'we cook and pack',
  'cooked fresh',
  'ready to eat',
  'in the pan right now',
  'zero filler',
  'no filler',
  'no fillers',
  'one obsession',
  'gourmet',
  'handcrafted',
  'not supermarket',
  'supermarket sausages',
  'same-day',
  'same day',
  'small batch',
  'small-batch',
  'within the hour',
  'culinary journey',
  'crafted to perfection',
  'we replace it',
];

/* -------------------------------------------------------------------------- */
/* 1. Raw, not cooked                                                         */
/* -------------------------------------------------------------------------- */

describe('the storefront sells raw sausage, not cooked food', () => {
  test('no public page promises that the business cooks the order', async () => {
    const products = await liveProducts();
    const paths = ['/', '/order', '/about', '/faq', '/contact', `/product/${products[0].id}`];
    for (const path of paths) {
      const { text } = await get(path);
      const visible = withoutCatalogueText(textOf(text), products).toLowerCase();
      for (const phrase of BANNED) {
        assert.equal(visible.includes(phrase), false, `${path} still says "${phrase}"`);
      }
    }
  });

  test('the shipped client bundle carries no cooked-food copy', () => {
    const js = appBundle().toLowerCase();
    for (const phrase of BANNED) {
      assert.equal(js.includes(phrase), false, `the bundle still ships "${phrase}"`);
    }
  });

  test('pages say what the customer is buying and how to cook it safely', async () => {
    const { text } = await get('/faq');
    const visible = textOf(text);
    assert.match(visible, /raw sausages to cook at home/i, 'the FAQ must say the packs are raw');
    assert.doesNotMatch(
      visible,
      /\b(pork|beef|chicken|goat|mutton|lamb)\b/i,
      'the FAQ must not claim a meat the owner has not confirmed',
    );
    assert.match(visible, /steaming hot/i, 'the food-safety check must be stated');
    assert.match(visible, /no pink meat/i, 'the food-safety check must be stated');
    assert.match(visible, /75 °C/, 'thermometer guidance must be stated');
    assert.match(visible, /charred outside does not mean the middle is cooked/i);
    assert.doesNotMatch(visible, /\d+\s*(?:minutes|mins)\b/i, 'no cooking-time promise may replace the temperature check');
  });

  test('the home page separates packed from ready to eat', async () => {
    const { text } = await get('/');
    const visible = textOf(text);
    assert.match(visible, /raw/i);
    assert.match(visible, /packed and set aside for dispatch/i);
    assert.match(visible, /for you to cook/i);
    assert.doesNotMatch(visible, /ready to eat/i);
  });

  test('the cooked product photos are labelled as a serving suggestion', async () => {
    const products = await liveProducts();
    for (const path of ['/', '/order', `/product/${products[0].id}`, '/about']) {
      const { text } = await get(path);
      assert.match(
        textOf(text),
        /serving suggestion/i,
        `${path} shows a cooked photo without saying it is a serving suggestion`,
      );
    }

    const { text } = await get(`/product/${products[0].id}`);
    const alt = tag(text, /<img class="product-img"[^>]*alt="([^"]*)"/);
    assert.match(alt, /serving suggestion/i, 'the product photo alt must not imply the pack arrives cooked');
    assert.doesNotMatch(alt, /\braw\b/i, 'the photo is cooked, so its alt must not call it raw');
  });

  test('delivery and freshness timing claims stay out of the copy', async () => {
    const products = await liveProducts();
    for (const path of ['/', '/order']) {
      const { text } = await get(path);
      const visible = withoutCatalogueText(textOf(text), products);
      assert.doesNotMatch(visible, /same day|same-day|before 5\s?pm/i, `${path} claims timing`);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Catalogue is the source of truth                                        */
/* -------------------------------------------------------------------------- */

describe('the storefront presents whatever the admin catalogue holds', () => {
  test('every live product appears with its own name, price and stock state', async () => {
    const products = await liveProducts();
    assert.ok(products.length > 0, 'the catalogue must not be empty in the test fixture');

    const order = textOf((await get('/order')).text);
    for (const p of products) {
      assert.ok(order.includes(p.name), `/order is missing "${p.name}"`);
      const price = `KSh ${Number(p.price).toLocaleString('en-KE')}`;
      assert.ok(
        order.includes(price.replace(' ', '\u00A0')) || order.includes(price),
        `/order is missing the ${p.name} price ${price}`,
      );
    }

    for (const p of products) {
      const { text } = await get(`/product/${p.id}`);
      assert.equal(tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/), p.name, `product ${p.id} shows the wrong name`);
      assert.ok(text.includes(Number(p.price).toLocaleString('en-KE')), `product ${p.id} shows a stale price`);
      const ld = jsonLdBlocks(text).find((b) => b['@type'] === 'Product');
      assert.equal(ld.name, p.name, 'Product schema name must come from D1');
      assert.equal(ld.offers.price, p.price, 'Product schema price must come from D1');
    }
  });

  test('page metadata lists the live catalogue, not a remembered one', async () => {
    const products = await liveProducts();
    const { text } = await get('/');
    const desc = tag(text, /<meta name="description" content="([^"]+)"/).replace(/&amp;/g, '&');
    const expected = flavourList(products);
    assert.ok(expected, 'the fixture catalogue must have flavour names');
    assert.ok(
      desc.includes(expected),
      `the home description "${desc}" does not follow the catalogue (${expected})`,
    );
    assert.match(
      tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/),
      /^Raw sausages, packed in Nairobi$/i,
      'the home h1 must describe the category, not a flavour list',
    );
  });

  test('the copy says raw sausages and never claims a meat', async () => {
    const products = await liveProducts();
    const home = await get('/');
    const h1 = tag(home.text, /<h1[^>]*>([\s\S]*?)<\/h1>/).replace(/&amp;/g, '&').trim();
    assert.equal(h1, `${RAW_SAUSAGES}, packed in Nairobi`, 'the home h1 must not pick a meat');
    assert.ok(
      tag(home.text, /<title>([\s\S]*?)<\/title>/).startsWith(`${RAW_SAUSAGES} in Nairobi`),
      'the home title must not pick a meat',
    );

    const product = jsonLdBlocks(home.text).find((b) => b['@type'] === 'Product');
    assert.equal(product.category, RAW_SAUSAGES, 'Product schema must say raw sausages, not a meat');

    for (const path of ['/', '/order', '/about']) {
      const page = await get(path);
      const visible = withoutCatalogueText(textOf(page.text), products);
      assert.ok(
        !/\b(pork|beef|chicken|goat|mutton|lamb|turkey)\b/i.test(visible),
        `${path} claims a meat; say raw sausages and let the owner confirm the rest`,
      );
    }

    const first = products[0];
    const page = await get(`/product/${first.id}`);
    assert.ok(!/<dt>\s*Meat\s*<\/dt>/i.test(page.text), 'the product page must not print a meat row');
  });

  test('the pack facts are stated once and consistently', async () => {
    const facts = PACK_POINTS.map(([label, value]) => `${label} ${value}`).join(' ');
    assert.ok(facts.includes(PACK.weightLabel), 'PACK_POINTS must quote the pack weight');
    assert.ok(facts.includes(PACK.countLong), 'PACK_POINTS must quote the sausage count');

    for (const path of ['/', '/order']) {
      const visible = textOf((await get(path)).text);
      assert.ok(visible.includes(PACK.weightLabel), `${path} must state "${PACK.weightLabel}"`);
      assert.ok(visible.includes(PACK.countLong), `${path} must state "${PACK.countLong}"`);
    }
  });

  test('flavourList builds the sentence from the rows it is given', () => {
    assert.equal(flavourList([]), '');
    assert.equal(flavourList([{ short: 'A' }]), 'A');
    assert.equal(flavourList([{ short: 'A' }, { short: 'B' }]), 'A and B');
    assert.equal(flavourList([{ short: 'A' }, { name: 'B' }, { short: 'C' }]), 'A, B and C');
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Natural language and consistency                                        */
/* -------------------------------------------------------------------------- */

describe('the copy reads like English, not like a landing-page generator', () => {
  test('no decorative em or en dashes reach the customer', async () => {
    const products = await liveProducts();
    for (const path of ['/', '/order', '/about', '/faq', '/contact', `/product/${products[0].id}`]) {
      const visible = withoutCatalogueText(textOf((await get(path)).text), products);
      assert.equal(visible.includes('—'), false, `${path} shows an em dash`);
      assert.equal(visible.includes('–'), false, `${path} shows an en dash`);
    }
  });

  test('the brand is always written "Perfect Bite 254"', async () => {
    for (const path of ['/', '/order', '/about', '/faq', '/contact']) {
      const visible = textOf((await get(path)).text);
      assert.equal(/Perfect Bite(?! 254)/.test(visible), false, `${path} shortens the brand name`);
      assert.ok(visible.includes('Perfect Bite 254') || path === '/faq', `${path} should name the brand`);
    }
  });

  test('prices use one currency format across the storefront', async () => {
    const products = await liveProducts();
    // The rendered HTML keeps the non-breaking space, so check the source markup.
    const html = (await get('/order')).text;
    for (const p of products) {
      assert.ok(
        html.includes(`KSh\u00A0${Number(p.price).toLocaleString('en-KE')}`),
        `price for ${p.name} must be KSh with a non-breaking space`,
      );
    }
    assert.doesNotMatch(textOf(html), /KES\s?\d/, 'KES must not be used for customer-facing prices');
    assert.doesNotMatch(textOf(html), /Ksh\s?\d/, 'the currency must be written KSh');
  });

  test('unsupported claims are absent from metadata and structured data', async () => {
    const { text } = await get('/');
    const business = jsonLdBlocks(text).find((b) => String(b['@type']).includes('LocalBusiness'));
    assert.ok(business, 'LocalBusiness schema missing');
    assert.equal(business.aggregateRating, undefined, 'no invented ratings');
    assert.equal(business.geo, undefined, 'no invented map coordinates');
    assert.equal(business.openingHoursSpecification, undefined, 'no invented opening hours');
    assert.equal(business.servesCuisine, 'Kenyan');
    const products = jsonLdBlocks(text).filter((b) => b['@type'] === 'Product');
    for (const p of products) {
      assert.equal(p.category, RAW_SAUSAGES, 'products must be described as raw sausages');
      assert.equal(p.aggregateRating, undefined, 'no invented reviews');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Domain-derived public URLs                                              */
/* -------------------------------------------------------------------------- */

describe('public URLs derive from the configured origin', () => {
  test('resolvePublicOrigin prefers configuration, then a real request host', () => {
    assert.equal(
      resolvePublicOrigin({ configured: 'https://perfectbite254.com/', requestUrl: 'http://127.0.0.1:8788/' }),
      'https://perfectbite254.com',
      'SITE_URL wins, with a trailing slash trimmed',
    );
    assert.equal(
      resolvePublicOrigin({ configured: '   ', requestUrl: 'https://perfectbite.pages.dev/order' }),
      'https://perfectbite.pages.dev',
      'a real request host is used when nothing is configured',
    );
    assert.equal(
      resolvePublicOrigin({ configured: '', requestUrl: 'http://127.0.0.1:8788/' }),
      DEFAULT_PUBLIC_ORIGIN,
      'loopback must never become a canonical',
    );
    assert.equal(
      resolvePublicOrigin({ configured: '', requestUrl: 'https://8788-abc.e2b.app/' }),
      DEFAULT_PUBLIC_ORIGIN,
      'sandbox preview hosts must never become a canonical',
    );
    assert.equal(
      resolvePublicOrigin({ configured: 'not a url', requestUrl: '' }),
      DEFAULT_PUBLIC_ORIGIN,
      'a malformed SITE_URL falls back instead of publishing garbage',
    );
  });

  test('origin helpers reject the shapes that break a canonical', () => {
    assert.equal(normaliseOrigin(''), '');
    assert.equal(normaliseOrigin('https://perfectbite.pages.dev/path?x=1'), 'https://perfectbite.pages.dev');
    assert.equal(normaliseOrigin('javascript:alert(1)'), '');
    assert.equal(isLocalOrPreviewHost('127.0.0.1'), true);
    assert.equal(isLocalOrPreviewHost('localhost'), true);
    assert.equal(isLocalOrPreviewHost('perfectbite.pages.dev'), false);
    assert.equal(isLocalOrPreviewHost('perfectbite254.com'), false);
  });

  test('canonical, Open Graph, sitemap, robots and JSON-LD share one origin', async () => {
    const home = await get('/');
    const canonical = tag(home.text, /<link rel="canonical" href="([^"]+)"/);
    const ogUrl = tag(home.text, /<meta property="og:url" content="([^"]+)"/);
    const ogImage = tag(home.text, /<meta property="og:image" content="([^"]+)"/);
    const origin = new URL(canonical).origin;

    assert.equal(canonical, `${origin}/`, 'the home canonical must be the bare origin');
    assert.equal(ogUrl, canonical, 'og:url must match the canonical');
    assert.ok(ogImage.startsWith(`${origin}/`), 'og:image must be absolute on the same origin');

    const sitemap = await get('/sitemap.xml');
    const locs = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.ok(locs.length > 0, 'the sitemap must list pages');
    for (const loc of locs) {
      assert.equal(new URL(loc).origin, origin, `sitemap entry ${loc} is off-origin`);
    }

    const robots = await get('/robots.txt');
    assert.match(robots.text, new RegExp(`Sitemap: ${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sitemap\\.xml`));

    const business = jsonLdBlocks(home.text).find((b) => String(b['@type']).includes('LocalBusiness'));
    assert.equal(business['@id'], `${origin}/#business`);
    assert.equal(business.url, `${origin}/`);
    for (const block of jsonLdBlocks(home.text).filter((b) => b['@type'] === 'Product')) {
      assert.ok(block.offers.url.startsWith(`${origin}/product/`), 'every offer url must be on-origin');
      assert.ok(block['@id'].startsWith(`${origin}/product/`), 'every product id must be on-origin');
    }

    for (const path of ['/order', '/about', '/faq', '/contact']) {
      const page = await get(path);
      const pageCanonical = tag(page.text, /<link rel="canonical" href="([^"]+)"/);
      assert.equal(new URL(pageCanonical).origin, origin, `${path} canonical is off-origin`);
    }
  });

  test('no unowned or dead domain is advertised anywhere', async () => {
    const dead = ['perfectbite.co.ke', 'perfectbite.com', 'preview.perfectbite.co.ke'];
    for (const path of ['/', '/order', '/about', '/faq', '/contact', '/sitemap.xml', '/robots.txt']) {
      const { text } = await get(path);
      for (const domain of dead) {
        assert.equal(text.includes(domain), false, `${path} still advertises ${domain}`);
      }
    }
  });
});
