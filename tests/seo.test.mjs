/**
 * Search, discovery and traction.
 *
 * The whole acquisition strategy for this shop rests on being found and being
 * shared for free, so the things that make that work are tested like any other
 * business rule rather than trusted to a manual check:
 *
 *   - every public page is server-rendered with a real <h1>, canonical, OG tags
 *     and valid JSON-LD (Googlebot, WhatsApp, Instagram, TikTok all read this);
 *   - private pages never leak into an index (noindex, and absent from the map);
 *   - the Merchant feed and sitemap are valid XML built from live D1 prices;
 *   - a UTM tag lands on the order and shows up in the owner's channel report;
 *   - a review needs a delivered order, and stays invisible until approved.
 *
 * Everything runs against the live server, like the other suites.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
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

async function call(method, path, { body, ip, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip ?? nextIp(), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'manual'
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text, headers: res.headers };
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

/** Pull every JSON-LD block out of a document and parse it. */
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
const findType = (blocks, type) => blocks.find(b => typesOf([b]).includes(type));

const tag = (html, re) => re.exec(html)?.[1] ?? '';

function assertWellFormedXml(xml, label) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/, `${label} must start with the XML declaration`);
  // Balanced tags is enough to catch the mistakes that actually happen here
  // (an unescaped & or a stray < from a product name).
  const opens = xml.match(/<([a-zA-Z][\w:.-]*)(?:\s[^>]*)?>/g) ?? [];
  const closes = xml.match(/<\/([a-zA-Z][\w:.-]*)>/g) ?? [];
  const name = s => s.replace(/^<\/?/, '').replace(/[\s>].*$/, '');
  const selfClosing = opens.filter(o => o.endsWith('/>')).length;
  assert.equal(
    opens.length - selfClosing,
    closes.length,
    `${label} has unbalanced tags (${opens.length} open, ${closes.length} close)`
  );
  // no bare ampersands outside of entities
  assert.doesNotMatch(xml.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, ''), /&/, `${label} has an unescaped &`);
  void name;
}

/* -------------------------------------------------------------------------- */
/* Server-rendered landing pages                                              */
/* -------------------------------------------------------------------------- */

const PUBLIC_PAGES = [
  { path: '/', h1: /Gourmet Sausages in Nairobi/i, label: 'home' },
  { path: '/order', h1: /Order your packs/i, label: 'order' },
  { path: '/pork-sausages-nairobi', h1: /Fresh Pork Sausages in Nairobi/i, label: 'pork landing' },
  { path: '/cheese-sausages-kenya', h1: /Cheese.*Gourmet Sausages/i, label: 'cheese landing' },
  { path: '/choma-packs-nairobi', h1: /Choma Packs/i, label: 'choma landing' }
];

describe('server-rendered landing pages', () => {
  for (const page of PUBLIC_PAGES) {
    test(`${page.label} is fully rendered for a crawler`, async () => {
      const { status, text, headers } = await get(page.path);
      assert.equal(status, 200, `${page.path} should be 200`);
      assert.match(headers.get('content-type') ?? '', /text\/html/);

      /* A real <h1> in the HTML source, not injected by JS afterwards. */
      const h1 = tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/);
      assert.ok(h1, `${page.path} has no <h1> in the source`);
      assert.match(h1, page.h1, `${page.path} <h1> should target its search intent`);

      /* Enough copy to rank: not a thin placeholder. */
      const words = text
        .replace(/<script[\s\S]*?<\/script>/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .split(/\s+/)
        .filter(Boolean).length;
      assert.ok(words > 250, `${page.path} has only ${words} words of crawlable copy`);

      /* Social previews need absolute image URLs. */
      const ogImage = tag(text, /<meta property="og:image" content="([^"]+)"/);
      assert.match(ogImage, /^https?:\/\//, `${page.path} og:image must be absolute`);

      const canonical = tag(text, /<link rel="canonical" href="([^"]+)"/);
      assert.ok(canonical.endsWith(page.path === '/' ? '/' : page.path), `${page.path} canonical points elsewhere: ${canonical}`);

      /* Exactly one set of head tags: duplicates mean conflicting canonicals. */
      assert.equal((text.match(/<link rel="canonical"/g) ?? []).length, 1, `${page.path} has duplicate canonicals`);
      assert.equal((text.match(/<title>/g) ?? []).length, 1, `${page.path} has duplicate titles`);

      assert.doesNotMatch(text, /name="robots" content="noindex"/, `${page.path} must be indexable`);
    });
  }

  test('the three landing pages have distinct titles, descriptions and copy', async () => {
    const seen = { title: new Set(), description: new Set(), h1: new Set() };
    for (const path of ['/pork-sausages-nairobi', '/cheese-sausages-kenya', '/choma-packs-nairobi']) {
      const { text } = await get(path);
      const title = tag(text, /<title>([^<]*)<\/title>/);
      const description = tag(text, /<meta name="description" content="([^"]*)"/);
      const h1 = tag(text, /<h1[^>]*>([\s\S]*?)<\/h1>/);
      for (const [key, value] of Object.entries({ title, description, h1 })) {
        assert.ok(value, `${path} is missing ${key}`);
        assert.ok(!seen[key].has(value), `${path} duplicates the ${key} of another landing page`);
        seen[key].add(value);
      }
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
    assert.ok(Array.isArray(business.areaServed) && business.areaServed.length > 3, 'areaServed should list the estates');

    const products = blocks.filter(b => typesOf([b]).includes('Product'));
    assert.equal(products.length, 3, 'one Product block per flavour');
    for (const p of products) {
      assert.equal(p.offers.priceCurrency, 'KES');
      assert.ok(p.offers.price > 0, 'price must come from D1, not be zero');
      assert.match(p.offers.availability, /InStock|OutOfStock/);
      assert.ok(p.offers.url.startsWith('http'), 'offer url must be absolute');
      assert.ok(p.image[0].startsWith('http'), 'product image must be absolute');
    }

    const faq = blocks.find(b => typesOf([b]).includes('FAQPage'));
    assert.ok(faq.mainEntity.length >= 5, 'the FAQ should answer the buyer questions');
    for (const q of faq.mainEntity) {
      assert.equal(q['@type'], 'Question');
      assert.equal(q.acceptedAnswer['@type'], 'Answer');
      assert.ok(q.name && q.acceptedAnswer.text);
    }

    /* The schema must not drift from the visible page. */
    assert.ok(text.includes(faq.mainEntity[0].name.split('?')[0].slice(0, 20)), 'FAQ schema must match visible copy');
  });

  test('aggregateRating appears only because approved reviews exist', async () => {
    const { text } = await get('/');
    const blocks = jsonLdBlocks(text);
    const business = blocks.find(b => typesOf([b]).includes('LocalBusiness'));
    const approved = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    const count = approved.reviewsSummary?.count ?? 0;

    if (count > 0) {
      assert.ok(business.aggregateRating, 'rating must be emitted when approved reviews exist');
      assert.equal(business.aggregateRating.reviewCount, count);
      assert.ok(business.aggregateRating.ratingValue >= 1 && business.aggregateRating.ratingValue <= 5);
    } else {
      assert.equal(business.aggregateRating, undefined, 'no rating may be invented without reviews');
    }
  });

  test('a flavour carries only the reviews written about that flavour', async () => {
    /*
     * The bug this locks: the site-wide average was attached to every Product,
     * so a Classic pack advertised the cheese reviews. Google treats that as
     * misleading, and a customer would too.
     */
    const { text } = await get('/');
    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    const reviews = boot.reviews ?? [];
    if (!reviews.length) return; /* nothing approved, nothing to attribute */

    const products = jsonLdBlocks(text).filter(b => typesOf([b]).includes('Product'));
    assert.ok(products.length, 'the homepage needs its Product schema');

    for (const p of products) {
      const mine = reviews.filter(r => r.productId === p.sku.replace(/^PB254-/, '').toLowerCase());
      const rating = p.aggregateRating;
      if (mine.length) {
        assert.ok(rating, `${p.name} has ${mine.length} review(s) and must show a rating`);
        assert.equal(rating.reviewCount, mine.length, `${p.name} must count only its own reviews`);
        const avg = mine.reduce((n, r) => n + r.rating, 0) / mine.length;
        assert.equal(rating.ratingValue, Math.round(avg * 10) / 10);
      } else {
        assert.equal(rating, undefined, `${p.name} has no reviews of its own and must not borrow the shop's`);
      }
    }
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
/* Private routes                                                             */
/* -------------------------------------------------------------------------- */

describe('the sales page stands up without JavaScript', () => {
  /*
   * Cold traffic arrives from a search result or a WhatsApp forward, often on a
   * cheap phone and a slow connection. Every persuasive section, the waiting
   * list and the referral link must already be in the HTML the crawler and the
   * first paint receive — not something the bundle adds afterwards.
   */
  test('every section of the sales arc is in the server response', async () => {
    const { text } = await get('/');
    for (const id of ['top-hero', 'difference', 'packs', 'cooking', 'meats', 'faq', 'order-cta', 'share-h']) {
      assert.ok(text.includes(`id="${id}"`), `the server-rendered homepage is missing #${id}`);
    }
    assert.match(text, /class="hero hero-top/, 'the hero must use the same class the client renders');
  });

  test('a no-JS signup is told it worked', async () => {
    /* A form that appears to do nothing gets submitted again, or abandoned. */
    const { text } = await get('/?notified=1&meat=Beef');
    assert.match(text, /notice ok/, 'the confirmation must be server-rendered');
    assert.match(text, /on the list for Beef/);
    const clean = await get('/');
    assert.doesNotMatch(clean.text, /notice ok/, 'a normal visit must not show it');
  });

  test('the waiting list is a real form that works with JavaScript off', async () => {
    const { text } = await get('/');
    assert.match(text, /<form[^>]*data-form="lead"[^>]*method="post"[^>]*action="\/api\/leads"/);
    assert.match(text, /name="phone"/, 'the form needs a real input name for a native submit');
    assert.match(text, /name="meat"/);

    /* A native (urlencoded) submit redirects back to the page instead of JSON. */
    const res = await fetch(`${BASE}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' },
      body: 'phone=0733111222&meat=Lamb',
      redirect: 'manual'
    });
    assert.equal(res.status, 303, 'a no-JS form submit must redirect, not dump JSON');
    assert.ok(res.headers.get('cache-control')?.includes('no-store'), 'a personalised redirect must not be cached');
    assert.match(res.headers.get('location') ?? '', /\/\?notified=1/);
  });

  test('the WhatsApp referral link is absolute and carries its attribution', async () => {
    const { text } = await get('/');
    const link = tag(text, /href="(https:\/\/wa\.me\/\?text=[^"]+)"/);
    assert.ok(link, 'the homepage needs its share button');
    const message = decodeURIComponent(link.replace(/&amp;/g, '&'));
    /* A relative link in a chat is a dead link, which is the bug this locks. */
    assert.match(message, /https?:\/\/[^\s]+\/\?utm_source=whatsapp_share/, 'the shared URL must be absolute');
    assert.match(message, /800g|800 g|800\u00a0g/, 'the message must say what is being sold');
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
/* Feeds and sitemap                                                          */
/* -------------------------------------------------------------------------- */

describe('feeds and sitemap', () => {
  test('the merchant feed is valid Google Merchant XML built from live prices', async () => {
    const { status, text, headers } = await get('/merchant-feed.xml');
    assert.equal(status, 200);
    assert.match(headers.get('content-type') ?? '', /xml/);
    assertWellFormedXml(text, 'merchant feed');

    assert.match(text, /<rss version="2\.0" xmlns:g="http:\/\/base\.google\.com\/ns\/1\.0">/);
    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    const items = [...text.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => m[1]);
    assert.equal(items.length, boot.products.length, 'one feed item per product');

    for (const item of items) {
      for (const field of ['g:id', 'g:title', 'g:description', 'g:link', 'g:image_link', 'g:price', 'g:availability', 'g:brand']) {
        assert.match(item, new RegExp(`<${field}>[^<]+</${field}>`), `feed item missing ${field}`);
      }
      /* Merchant Center rejects a price without a currency. */
      const price = /<g:price>([\d.]+) KES<\/g:price>/.exec(item);
      assert.ok(price, 'g:price must be "amount KES"');
      assert.match(/<g:availability>(in_stock|out_of_stock)<\/g:availability>/.test(item) ? 'ok' : '', /ok/);
      assert.match(item, /<g:brand>Perfect Bite 254<\/g:brand>/);
      assert.match(/<g:link>(https?:\/\/[^<]+)<\/g:link>/.exec(item)?.[1] ?? '', /^https?:/);
    }

    /* Prices in the feed must match D1, not a hardcoded list. */
    const cheese = boot.products.find(p => p.id === 'cheese');
    const cheeseItem = items.find(i => i.includes('<g:id>PB254-CHEESE</g:id>'));
    assert.ok(cheeseItem, 'cheese must be in the feed');
    assert.ok(cheeseItem.includes(`<g:price>${cheese.price}.00 KES</g:price>`), 'feed price must equal the live price');
  });

  test('the sitemap lists every public page and no private one', async () => {
    const { status, text, headers } = await get('/sitemap.xml');
    assert.equal(status, 200);
    assert.match(headers.get('content-type') ?? '', /xml/);
    assertWellFormedXml(text, 'sitemap');
    assert.match(text, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);

    const locs = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => new URL(m[1]).pathname).sort();
    for (const required of ['/', '/order', '/pork-sausages-nairobi', '/cheese-sausages-kenya', '/choma-packs-nairobi']) {
      assert.ok(locs.includes(required), `sitemap is missing ${required}`);
    }
    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    for (const p of boot.products) {
      assert.ok(locs.includes(`/product/${p.id}`), `sitemap is missing /product/${p.id}`);
    }
    for (const loc of locs) {
      assert.doesNotMatch(loc, /^\/(staff|admin|checkout|track)/, `sitemap must not list ${loc}`);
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

/* -------------------------------------------------------------------------- */
/* Attribution                                                                */
/* -------------------------------------------------------------------------- */

let ownerCookie = '';

async function ownerLogin() {
  const res = await call('POST', '/api/admin/login', { body: { pin: '2540' } });
  assert.equal(res.status, 200, `owner login failed: ${res.text}`);
  ownerCookie = (res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '';
  return ownerCookie;
}

async function placeOrder(extra = {}, ip) {
  const res = await call('POST', '/api/orders', {
    ip,
    body: {
      items: [{ id: 'classic', qty: 1 }],
      customer: { name: 'Seo Tester', phone: '0712345678', area: 'Kilimani', street: 'Test Street', landmark: 'Blue gate' },
      ...extra
    }
  });
  assert.equal(res.status, 200, `order failed: ${res.text}`);
  return res.data.order;
}

describe('marketing attribution', () => {
  test('utm parameters are stored on the order, normalised', async () => {
    const order = await placeOrder({
      source: { utmSource: 'TikTok', utmMedium: 'Social', utmCampaign: 'Nyama Drop!!', referrer: 'tiktok' }
    });

    await ownerLogin();
    const board = await call('GET', '/api/admin/orders', { headers: { cookie: ownerCookie } });
    const row = board.data.orders.find(o => o.id === order.id);
    assert.ok(row, 'the order should be in the owner list');
    assert.equal(row.utm_source, 'tiktok', 'source is lowercased and stored');
    assert.equal(row.utm_medium, 'social');
    assert.equal(row.utm_campaign, 'nyamadrop', 'punctuation is stripped so the report does not fragment');
  });

  test('an order with no source is recorded as unattributed, not invented', async () => {
    const order = await placeOrder({});
    const board = await call('GET', '/api/admin/orders', { headers: { cookie: ownerCookie } });
    const row = board.data.orders.find(o => o.id === order.id);
    assert.equal(row.utm_source, null, 'no source must stay NULL rather than a fake channel');
  });

  test('the owner channel breakdown adds up and exposes shares', async () => {
    const res = await call('GET', '/api/admin/traction?days=30', { headers: { cookie: ownerCookie } });
    assert.equal(res.status, 200, res.text);
    const { channels, totalOrders } = res.data;
    assert.ok(Array.isArray(channels) && channels.length > 0, 'there should be at least one channel');
    assert.ok(totalOrders > 0);

    const sum = channels.reduce((n, c) => n + c.orders, 0);
    assert.equal(sum, totalOrders, 'channel counts must add up to the total');
    assert.equal(channels.reduce((n, c) => n + c.share, 0), 100, 'shares must total 100%');

    const tiktok = channels.find(c => c.source === 'tiktok');
    assert.ok(tiktok, 'the tiktok order placed above should appear');
    assert.ok(tiktok.orders >= 1);
    assert.ok(tiktok.revenue > 0, 'revenue per channel must be reported');
  });

  test('the breakdown is owner-only', async () => {
    const res = await call('GET', '/api/admin/traction');
    assert.equal(res.status, 401, 'a stranger must not read the shop’s revenue by channel');
  });
});

/* -------------------------------------------------------------------------- */
/* Reviews                                                                    */
/* -------------------------------------------------------------------------- */

async function staffLogin() {
  const jar = [];
  const res = await call('POST', '/api/staff/login', { body: { staffId: 's1', pin: '1111' } });
  assert.equal(res.status, 200, `staff login failed: ${res.text}`);
  jar.push((res.headers.getSetCookie?.() ?? [])[0]?.split(';')[0] ?? '');
  return jar[0];
}

/** Walk a fresh order all the way to delivered, using the real endpoints. */
async function deliverOrder(ip) {
  const staffCookie = await staffLogin();
  const order = await placeOrder({}, ip);
  /* Headers must arrive inside `headers`; a flat object here would silently
     drop the staff cookie and every advance would 401. */
  const auth = {
    ip: `10.45.${Math.floor(ipCounter / 250) % 250}.${(ipCounter++ % 250) + 1}`,
    headers: { cookie: staffCookie, origin: BASE }
  };

  const step = async (to, extra = {}) => {
    const res = await call('POST', `/api/staff/orders/${order.id}/advance`, { ...auth, body: { to, ...extra } });
    assert.equal(res.status, 200, `advance to ${to} failed: ${res.text}`);
    return res;
  };
  await step(1);
  await step(2);
  /* Pay it as the customer would: the demo approve carries the customer's own
     tracking token, never the staff session, exactly like the browser does. */
  const paid = await call('POST', `/api/orders/${order.id}/approve?t=${order.trackingToken}`, {
    ip: auth.ip,
    headers: { origin: BASE },
    body: {}
  });
  assert.equal(paid.status, 200, `demo approve failed: ${paid.text}`);
  await step(4, { riderName: 'Test Rider', riderPhone: '0700111222' });
  await step(5);
  return order;
}

describe('customer reviews', () => {
  test('a review needs a delivered order', async () => {
    const order = await placeOrder({});
    const res = await call('POST', `/api/orders/${order.id}/review?t=${order.trackingToken}`, {
      body: { rating: 5, body: 'Ordered before it even arrived.' }
    });
    assert.equal(res.status, 409, 'reviewing an undelivered order must be refused');
  });

  test('a review needs the order capability, not just the order number', async () => {
    const order = await deliverOrder();
    const res = await call('POST', `/api/orders/${order.id}/review`, { body: { rating: 5, body: 'No token here.' } });
    assert.ok(res.status === 403 || res.status === 404, `expected refusal, got ${res.status}`);
  });

  test('a delivered customer can review exactly once', async () => {
    const order = await deliverOrder();
    const first = await call('POST', `/api/orders/${order.id}/review?t=${order.trackingToken}`, {
      body: { rating: 5, body: 'The chilli honey one is the best sausage in Nairobi.', productId: 'chilli' }
    });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.pending, true, 'it must be pending, never auto-published');

    const second = await call('POST', `/api/orders/${order.id}/review?t=${order.trackingToken}`, {
      body: { rating: 1, body: 'Trying again.' }
    });
    assert.equal(second.status, 409, 'one review per order is a database guarantee');
  });

  test('a review is invisible publicly until the owner approves it', async () => {
    const order = await deliverOrder();
    const unique = `Unapproved-${Date.now()} sausage verdict`;
    const submitted = await call('POST', `/api/orders/${order.id}/review?t=${order.trackingToken}`, {
      body: { rating: 4, body: unique }
    });
    assert.equal(submitted.status, 200);

    const homepage = await get('/');
    assert.ok(!homepage.text.includes(unique), 'an unapproved review must not appear on the home page');

    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    assert.ok(!JSON.stringify(boot).includes(unique), 'an unapproved review must not reach the public payload');
    for (const path of ['/pork-sausages-nairobi', '/cheese-sausages-kenya', '/choma-packs-nairobi']) {
      const { text } = await get(path);
      assert.ok(!text.includes(unique), `an unapproved review must not appear on ${path}`);
    }

    await ownerLogin();
    const list = await call('GET', '/api/admin/reviews', { headers: { cookie: ownerCookie } });
    const mine = list.data.reviews.find(r => r.body === unique);
    assert.ok(mine, 'the owner must be able to see the pending review');
    assert.equal(mine.approved, 0);

    const approvedRes = await call('POST', `/api/admin/reviews/${mine.id}?action=approve`, {
      headers: { cookie: ownerCookie, origin: BASE }
    });
    assert.equal(approvedRes.status, 200, approvedRes.text);

    const after = await get('/');
    assert.ok(after.text.includes(unique), 'an approved review must appear on the home page');

    /* And hiding it again takes it straight back down. */
    await call('POST', `/api/admin/reviews/${mine.id}?action=hide`, { headers: { cookie: ownerCookie, origin: BASE } });
    const hidden = await get('/');
    assert.ok(!hidden.text.includes(unique), 'hiding must remove it from the page again');
  });

  test('moderation is owner-only', async () => {
    const res = await call('POST', '/api/admin/reviews/1?action=approve');
    assert.equal(res.status, 401);
    const list = await call('GET', '/api/admin/reviews');
    assert.equal(list.status, 401);
  });

  test('the public payload carries only approved reviews', async () => {
    const boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    const list = boot.reviews ?? [];
    for (const r of list) {
      assert.ok(r.rating >= 1 && r.rating <= 5);
      assert.ok(typeof r.body === 'string' && r.body.length > 0);
      assert.equal(r.approved, undefined, 'approval state is internal and must not ship');
      assert.equal(r.orderId, undefined, 'the reviewer’s order id must not ship');
    }
    if (list.length) {
      assert.ok(boot.reviewsSummary.count > 0);
      assert.ok(boot.reviewsSummary.average >= 1 && boot.reviewsSummary.average <= 5);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Marketing settings: zero-code pixels, validated rather than trusted        */
/* -------------------------------------------------------------------------- */

describe('owner marketing settings', () => {
  test('pixel IDs are saved, and a malformed ID is refused', async () => {
    await ownerLogin();
    const save = (body) =>
      call('PUT', '/api/admin/settings', { headers: { cookie: ownerCookie, origin: BASE }, body });

    // A copied "ID..." prefix must be stripped, then the bare ID accepted.
    let res = await save({ tiktokPixelId: 'ID:CC1234567890ABCDE' });
    assert.equal(res.status, 200, res.text);

    res = await save({ metaPixelId: '123456789012345' });
    assert.equal(res.status, 200, res.text);

    let boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    assert.equal(boot.marketing.tiktokPixelId, 'CC1234567890ABCDE');
    assert.equal(boot.marketing.metaPixelId, '123456789012345');

    // An ID that would break the script URL is refused, with the hint attached.
    res = await save({ ga4Id: '"><script>alert(1)</script>' });
    assert.equal(res.status, 400, 'a hostile pixel ID must be refused');
    boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    assert.equal(boot.marketing.ga4Id, '', 'a refused ID must not be stored');

    // Clearing the field is allowed and means "no pixel at all".
    res = await save({ tiktokPixelId: '', metaPixelId: '' });
    assert.equal(res.status, 200, res.text);
    boot = await fetch(`${BASE}/api/bootstrap`).then(r => r.json());
    assert.equal(boot.marketing.tiktokPixelId, '');
    assert.equal(boot.marketing.metaPixelId, '');
  });

  test('a visitor cannot change marketing settings', async () => {
    const res = await call('PUT', '/api/admin/settings', {
      headers: { origin: BASE },
      body: { ga4Id: 'G-ABCDEF1234' }
    });
    assert.equal(res.status, 401);
  });
});
