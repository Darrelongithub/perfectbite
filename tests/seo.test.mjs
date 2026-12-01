/**
 * Server-rendered SEO, structured data, sitemap and doorway removal checks.
 *
 * Verifies:
 *   - every legitimate public page (/, /order, /about, /faq, /contact, /product/:id)
 *     is server-rendered with a real <h1>, canonical, OG tags and valid JSON-LD;
 *   - private pages (/staff, /admin, /checkout, /track) stay noindex + no-store;
 *   - sitemap.xml and robots.txt are valid and list only legitimate public pages;
 *   - doorway landing pages and /merchant-feed.xml return 404;
 *   - removed bloat (waitlist, reviews, referral boxes, video placeholders) is absent.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

let ipCounter = 0;
const nextIp = () => `10.44.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`;

async function get(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'cf-connecting-ip': opts.ip ?? nextIp(), ...(opts.headers ?? {}) },
    redirect: 'manual'
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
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
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function jsonLdBlocks(html) {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => m[1]);
  return blocks.map(raw => {
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new Error(`invalid JSON-LD: ${err.message}\n${raw.slice(0, 200)}`);
    }
  });
}

const typesOf = blocks => blocks.flatMap(b => (Array.isArray(b['@type']) ? b['@type'] : [b['@type']]));
const tag = (html, re) => re.exec(html)?.[1] ?? '';

function assertWellFormedXml(xml, label) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/, `${label} must start with the XML declaration`);
  const opens = xml.match(/<([a-zA-Z][\w:.-]*)(?:\s[^>]*)?>/g) ?? [];
  const closes = xml.match(/<\/([a-zA-Z][\w:.-]*)>/g) ?? [];
  const selfClosing = opens.filter(o => o.endsWith('/>')).length;
  assert.equal(
    opens.length - selfClosing,
    closes.length,
    `${label} has unbalanced tags (${opens.length} open, ${closes.length} close)`
  );
  assert.doesNotMatch(xml.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, ''), /&/, `${label} has an unescaped &`);
}

/* -------------------------------------------------------------------------- */
/* Server-rendered public pages                                               */
/* -------------------------------------------------------------------------- */

const PUBLIC_PAGES = [
  { path: '/', h1: /Raw pork sausages/i, label: 'home', minWords: 200 },
  { path: '/order', h1: /Order your packs/i, label: 'order', minWords: 120 },
  { path: '/about', h1: /About Perfect Bite 254/i, label: 'about', minWords: 80 },
  { path: '/faq', h1: /Questions, answered/i, label: 'faq', minWords: 120 },
  { path: '/contact', h1: /Talk to us/i, label: 'contact', minWords: 50 }
];

describe('server-rendered public pages', () => {
  for (const page of PUBLIC_PAGES) {
    test(`${page.label} is fully rendered for a crawler`, async () => {
      const { status, text, headers } = await get(page.path);
      assert.equal(status, 200, `${page.path} should be 200`);
      assert.match(headers.get('content-type') ?? '', /text\/html/);

      const h1 = tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/);
      assert.ok(h1, `${page.path} has no <h1> in the source`);
      assert.match(h1, page.h1, `${page.path} <h1> should match its heading`);

      const words = text
        .replace(/<script[\s\S]*?<\/script>/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .split(/\s+/)
        .filter(Boolean).length;
      assert.ok(words > page.minWords, `${page.path} has only ${words} words of crawlable copy`);

      const ogImage = tag(text, /<meta property="og:image" content="([^"]+)"/);
      assert.match(ogImage, /^https?:\/\//, `${page.path} og:image must be absolute`);

      const canonical = tag(text, /<link rel="canonical" href="([^"]+)"/);
      assert.ok(canonical.endsWith(page.path === '/' ? '/' : page.path), `${page.path} canonical points elsewhere: ${canonical}`);

      assert.equal((text.match(/<link rel="canonical"/g) ?? []).length, 1, `${page.path} has duplicate canonicals`);
      assert.equal((text.match(/<title>/g) ?? []).length, 1, `${page.path} has duplicate titles`);
      assert.doesNotMatch(text, /name="robots" content="noindex"/, `${page.path} must be indexable`);
    });
  }

  test('doorway landing pages and /merchant-feed.xml return 404', async () => {
    for (const removed of ['/pork-sausages-nairobi', '/cheese-sausages-kenya', '/choma-packs-nairobi', '/merchant-feed.xml']) {
      const { status } = await get(removed);
      assert.equal(status, 404, `${removed} must return 404`);
    }
  });

  test('structured data is valid and complete on the homepage', async () => {
    const { text } = await get('/');
    const blocks = jsonLdBlocks(text);
    const types = typesOf(blocks);

    assert.ok(types.includes('LocalBusiness'), 'LocalBusiness schema missing');
    assert.ok(types.includes('Product'), 'Product schema missing');
    assert.ok(types.includes('FAQPage'), 'FAQPage schema missing');

    const business = blocks.find(b => typesOf([b]).includes('LocalBusiness'));
    assert.equal(business['@context'], 'https://schema.org');
    assert.equal(business.address.addressLocality, 'Nairobi');
    assert.equal(business.address.addressCountry, 'KE');
    assert.equal(business.paymentAccepted, 'M-Pesa');
    assert.equal(business.aggregateRating, undefined, 'removed review system must not emit aggregateRating');
    assert.ok(Array.isArray(business.areaServed) && business.areaServed.length > 3, 'areaServed should list the estates');

    const products = blocks.filter(b => typesOf([b]).includes('Product'));
    assert.equal(products.length, 3, 'one Product block per flavour');
    for (const p of products) {
      assert.equal(p.offers.priceCurrency, 'KES');
      assert.ok(p.offers.price > 0, 'price must come from D1, not be zero');
      assert.match(p.offers.availability, /InStock|OutOfStock/);
      assert.ok(p.offers.url.startsWith('http'), 'offer url must be absolute');
      assert.ok(p.image[0].startsWith('http'), 'product image must be absolute');
      assert.equal(p.aggregateRating, undefined, 'removed review system must not attach ratings to products');
    }

    const faq = blocks.find(b => typesOf([b]).includes('FAQPage'));
    assert.ok(faq.mainEntity.length >= 5, 'the FAQ should answer the buyer questions');
    for (const q of faq.mainEntity) {
      assert.equal(q['@type'], 'Question');
      assert.equal(q.acceptedAnswer['@type'], 'Answer');
      assert.ok(q.name && q.acceptedAnswer.text);
    }

    assert.ok(text.includes(faq.mainEntity[0].name.split('?')[0].slice(0, 20)), 'FAQ schema must match visible copy');
  });

  test('a product page is server-rendered with its own offer', async () => {
    const { status, text } = await get('/product/cheese');
    assert.equal(status, 200);
    assert.match(tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/), /Cheese/i);
    const blocks = jsonLdBlocks(text);
    const product = blocks.find(b => typesOf([b]).includes('Product') && /Cheese/i.test(b.name));
    assert.ok(product, 'the product page needs its Product schema');
    assert.equal(product.offers.priceCurrency, 'KES');
    assert.match(tag(text, /<meta property="og:type" content="([^"]+)"/), /product/);
  });

  test('an unknown product is a real 404, not a soft 200', async () => {
    const { status, text } = await get('/product/this-does-not-exist');
    assert.equal(status, 404, 'a missing product must 404 so Google drops it');
    assert.match(text, /could not find/i);
  });
});

/* -------------------------------------------------------------------------- */
/* Clean homepage sales arc & private routes                                  */
/* -------------------------------------------------------------------------- */

describe('the streamlined sales page stands up without JavaScript', () => {
  test('every core section is in the server response and removed sections stay gone', async () => {
    const { text } = await get('/');
    for (const id of ['top-hero', 'in-the-pack', 'packs', 'cooking', 'faq', 'order-cta']) {
      assert.ok(text.includes(`id="${id}"`), `the server-rendered homepage is missing #${id}`);
    }
    assert.match(text, /class="hero hero-top/, 'the hero must use the same class the client renders');

    for (const removed of [
      'id="meats"',
      'id="reviews"',
      'id="share-h"',
      'id="demoBar"',
      'id="banner"',
      'Video coming soon',
      'data-form="lead"',
      'utm_source=whatsapp_share'
    ]) {
      assert.ok(!text.includes(removed), `homepage SSR must not contain removed feature: ${removed}`);
    }
  });
});

describe('private routes stay out of the index', () => {
  for (const path of ['/staff', '/admin', '/checkout', '/track', '/track/PB-1042']) {
    test(`${path} is noindex and uncacheable`, async () => {
      const { status, text, headers } = await get(path);
      assert.equal(status, 200, `${path} must still load for the person using it`);
      assert.match(text, /name="robots" content="noindex/, `${path} needs a robots noindex`);
      assert.match(headers.get('x-robots-tag') ?? '', /noindex/, `${path} needs an X-Robots-Tag`);
      assert.match(headers.get('cache-control') ?? '', /no-store/, `${path} must never be cached at the edge`);
    });
  }
});

/* -------------------------------------------------------------------------- */
/* Sitemap and robots                                                         */
/* -------------------------------------------------------------------------- */

describe('sitemap and robots.txt', () => {
  test('the sitemap lists every public page and excludes doorway and private pages', async () => {
    const { status, text, headers } = await get('/sitemap.xml');
    assert.equal(status, 200);
    assert.match(headers.get('content-type') ?? '', /xml/);
    assertWellFormedXml(text, 'sitemap');
    assert.match(text, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);

    const locs = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname).sort();
    for (const required of ['/', '/order', '/about', '/faq', '/contact']) {
      assert.ok(locs.includes(required), `sitemap is missing ${required}`);
    }
    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    for (const p of boot.products) {
      assert.ok(locs.includes(`/product/${p.id}`), `sitemap is missing /product/${p.id}`);
    }
    for (const loc of locs) {
      assert.doesNotMatch(loc, /^\/(staff|admin|checkout|track|pork-sausages-nairobi|cheese-sausages-kenya|choma-packs-nairobi)/, `sitemap must not list ${loc}`);
    }
    assert.equal(new Set(locs).size, locs.length, 'sitemap has duplicate URLs');
  });

  test('robots.txt points at the sitemap and closes the private doors', async () => {
    const { status, text } = await get('/robots.txt');
    assert.equal(status, 200);
    assert.match(text, /Sitemap: https?:\/\/\S+\/sitemap\.xml/);
    for (const path of ['/staff', '/admin', '/checkout', '/track', '/api/']) {
      assert.ok(text.includes(`Disallow: ${path}`), `robots.txt should disallow ${path}`);
    }
  });
});
