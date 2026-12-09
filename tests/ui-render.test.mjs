/**
 * Render smoke test for every route, without a browser engine.
 *
 * linkedom gives us a real HTML parser and DOM. We stub the handful of browser
 * APIs the app touches and drive the *built* bundle (dist/assets/app.*.js)
 * against the live `wrangler pages dev` server, then assert on the HTML that
 * would be painted: correct route, no exceptions, no console errors, prices
 * non-breaking, flavour pills present, and all removed bloat absent.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

const realFetch = globalThis.fetch;

function appBundle() {
  const assets = readdirSync(join(root, 'dist', 'assets'));
  const js = assets.filter(f => f.startsWith('app.') && f.endsWith('.js')).pop();
  if (!js) throw new Error('no app bundle in dist/assets — run `npm run build`');
  const css = assets.filter(f => f.startsWith('styles.') && f.endsWith('.css')).pop();
  return { js, css };
}

async function serverUp() {
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function renderRoute(path, { viewportWidth = 1280, hash = '', storageInit = {} } = {}) {
  const shell = await (await fetch(`${BASE}${path}`)).text();
  const { window, document } = parseHTML(shell);
  const errors = [];

  const storage = (seed = {}) => {
    const map = new Map(Object.entries(seed));
    return {
      getItem: k => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: k => map.delete(k),
      clear: () => map.clear()
    };
  };

  const url = new URL(`${BASE}${path}${hash}`);
  Object.assign(window, {
    location: url,
    localStorage: storage(storageInit),
    sessionStorage: storage(),
    scrollTo: () => {},
    scrollY: 0,
    innerHeight: 900,
    innerWidth: viewportWidth,
    matchMedia: query => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {}
    }),
    requestAnimationFrame: fn => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: id => clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    CSS: { escape: s => String(s).replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
    AudioContext: undefined,
    history: {
      pushState: (_a, _b, u) => (window.__nav ??= []).push('PUSH ' + u.slice(0, 4)),
      replaceState: (_a, _b, u) => (window.__nav ??= []).push('REPLACE ' + u.slice(0, 4))
    },
    fetch: (input, init) => realFetch(new URL(String(input), BASE), init)
  });

  const proto = window.Element.prototype;
  proto.scrollIntoView = function scrollIntoView() {};
  proto.setSelectionRange = function setSelectionRange() {};

  document.title = '';
  const realConsoleError = console.error;
  console.error = (...args) => errors.push(args.map(String).join(' '));

  try {
    const { js } = appBundle();
    const code = await (await fetch(`${BASE}/assets/${js}`)).text();
    const run = new Function(
      'window',
      'document',
      'globalThis',
      'fetch',
      'location',
      'history',
      'localStorage',
      'sessionStorage',
      'matchMedia',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'navigator',
      'addEventListener',
      'removeEventListener',
      'scrollTo',
      'scrollY',
      'innerWidth',
      'innerHeight',
      `${code}\n`
    );
    run(
      window,
      document,
      window,
      window.fetch,
      window.location,
      window.history,
      window.localStorage,
      window.sessionStorage,
      window.matchMedia,
      window.requestAnimationFrame,
      window.cancelAnimationFrame,
      { onLine: true },
      () => {},
      () => {},
      () => {},
      0,
      viewportWidth,
      900
    );
    await new Promise(resolve => setTimeout(resolve, 400));
  } finally {
    console.error = realConsoleError;
  }

  return {
    window,
    document,
    errors,
    html: () => document.getElementById('main')?.innerHTML ?? '',
    text: () => document.getElementById('main')?.textContent ?? ''
  };
}

const hasServer = await serverUp();

/** The live catalogue, so assertions follow admin edits instead of hardcoded names. */
async function liveProducts() {
  const boot = await (await fetch(`${BASE}/api/bootstrap`)).json();
  return boot.products ?? [];
}

describe('render smoke (DOM)', { skip: hasServer ? false : `no server on ${BASE} — run npm run dev` }, () => {
  test('the shell is small, hashed, free of inlined assets, and free of demo/banner bars', async () => {
    const html = await (await fetch(`${BASE}/checkout`)).text();
    const size = Buffer.byteLength(html);
    assert.ok(size < 25 * 1024, `shell is ${size} bytes, budget is 25 KB`);
    assert.match(html, /\/assets\/app\.[A-Z0-9]+\.js/);
    assert.match(html, /\/assets\/styles\.[A-Z0-9]+\.css/);
    assert.doesNotMatch(html, /data:font\/woff2/, 'fonts must be real files, not base64');
    assert.doesNotMatch(html, /data:image\/jpeg;base64/, 'photos must be real files, not base64');
    assert.doesNotMatch(html, /id="demoBar"|id="banner"/, 'demoBar and campaign banner must be removed');
  });

  test('the hashed bundle and stylesheet actually load', async () => {
    const { js, css } = appBundle();
    for (const asset of [`/assets/${js}`, `/assets/${css}`, '/fonts/zilla-slab-700.woff2', '/img/cheese.jpg']) {
      const res = await fetch(`${BASE}${asset}`);
      assert.equal(res.status, 200, `${asset} should be served`);
    }
    const cssBody = await (await fetch(`${BASE}/assets/${css}`)).text();
    assert.ok(cssBody.includes('/fonts/barlow-400.woff2'), 'stylesheet must reference the real font files');
  });

  test('home renders the wheel, three flavours and pills without removed bloat', async () => {
    const { document, html, errors } = await renderRoute('/');
    const markup = html();
    const products = await liveProducts();
    assert.ok(markup.includes('id="wheel"'), 'plate wheel missing');
    assert.equal(document.querySelectorAll('.plate').length, products.length, 'one plate per product');
    for (const p of products) {
      assert.ok(markup.includes(p.name) || markup.includes(p.short), `home should name ${p.name}`);
    }
    assert.equal(document.querySelectorAll('.flavour-pills button').length, 3, 'flavour pills missing');

    assert.equal(document.getElementById('demoBar'), null, 'demo bar must not exist');
    assert.equal(document.getElementById('banner'), null, 'campaign banner must not exist');
    assert.equal(document.querySelector('[data-act="open-search"]'), null, 'header search button must be removed');
    assert.equal(document.querySelector('#foot a[href="/staff"]'), null, 'customer footer must not advertise /staff');
    assert.equal(document.querySelector('.chooser'), null, 'chooser quiz must be removed');
    assert.equal(document.querySelector('.review-wall'), null, 'review wall must be removed');
    assert.equal(document.getElementById('meats'), null, 'meat waitlist must be removed');
    assert.ok(!markup.includes('Video coming soon'), 'video placeholder must be removed');
    assert.deepEqual(errors, [], 'no console errors');
  });

  test('every price is non-breaking', async () => {
    const { document } = await renderRoute('/');
    const nodes = [...document.querySelectorAll('.price, .num, .btn, .sum span')];
    const texts = nodes.map(el => el.textContent).filter(t => t && t.includes('KSh'));
    assert.ok(texts.length >= 3, `expected several prices on the home page, found ${texts.length}`);
    for (const text of texts) {
      assert.ok(text.includes('\u00A0'), `price ${JSON.stringify(text)} must join KSh and the amount with U+00A0`);
    }
    const css = readFileSync(join(root, 'src', 'app.css'), 'utf8');
    assert.match(css, /white-space:nowrap/, 'prices need white-space: nowrap as a second guard');
  });

  test('shop, product, about, faq and contact render cleanly', async () => {
    const products = await liveProducts();
    for (const [path, needle] of [
      ['/order', 'Order your packs'],
      [`/product/${products[1].id}`, products[1].name],
      ['/about', 'About Perfect Bite 254'],
      ['/faq', 'Questions, answered'],
      ['/contact', 'Talk to us']
    ]) {
      const { html, errors } = await renderRoute(path);
      assert.ok(html().includes(needle), `${path} should contain "${needle}"`);
      assert.ok(!html().includes('Video coming soon'), `${path} must not show video placeholder`);
      assert.deepEqual(errors, [], `${path} logged an error`);
    }
  });

  test('checkout offers 25 Nairobi areas without county/constituency or coupon clutter', async () => {
    const empty = await renderRoute('/checkout');
    assert.ok(empty.html().includes('Your bag is empty.'), 'fresh visitor with empty bag sees clean empty state');
    assert.deepEqual(empty.errors, []);

    const { document, html, errors } = await renderRoute('/checkout', {
      storageInit: { 'pb254-bag': JSON.stringify([{ id: 'classic', qty: 1, note: '' }]) }
    });
    const markup = html();
    assert.ok(markup.includes('Where is it going?'));
    for (const area of ['Kilimani', 'Karen', 'Rongai', 'Pickup Mtaani point', 'Syokimau / Mlolongo']) {
      assert.ok(markup.includes(area), `checkout should offer ${area}`);
    }
    assert.ok(markup.includes('Save my details on this phone'));
    assert.ok(markup.includes('Place order'), 'place order button missing');
    assert.equal(document.getElementById('c-county'), null, 'county selector must be removed');
    assert.equal(document.getElementById('c-constituency'), null, 'constituency selector must be removed');
    assert.equal(document.querySelector('[data-form="coupon"]'), null, 'coupon form must be removed');
    assert.deepEqual(errors, []);
  });

  test('tracking a token link shows live status and M-Pesa prompt without demo/review/share bloat', async () => {
    const { document, html, errors } = await renderRoute('/track/PB-1042?t=demo-token-1042');
    const markup = html();
    assert.ok(markup.includes('PB-1042'), 'order id missing');
    assert.ok(markup.includes('Your pack is ready'), 'status headline missing');
    assert.ok(/Resend M-Pesa prompt/.test(markup), 'payment action missing');
    assert.equal(document.querySelectorAll('.steps li').length, 6, 'six tracker steps expected');
    assert.equal(document.querySelector('[data-act="demo-pay"]'), null, 'demo approve button must be removed');
    assert.ok(!markup.includes('Share Perfect Bite on WhatsApp'), 'referral share box must be removed');
    assert.deepEqual(errors, []);

    const delivered = await renderRoute('/track/PB-1039?t=demo-token-1039');
    assert.equal(delivered.document.querySelector('[data-form="review"]'), null, 'review form must be removed');
    assert.deepEqual(delivered.errors, []);
  });

  test('the tracker price is non-breaking on the resend button', async () => {
    const { document } = await renderRoute('/track/PB-1042?t=demo-token-1042');
    const button = [...document.querySelectorAll('.status .btn')].find(b => /M-Pesa prompt/.test(b.textContent));
    assert.ok(button, 'resend button missing');
    assert.ok(button.textContent.includes('\u00A0'), 'resend label must use a non-breaking space before the amount');
    assert.match(button.textContent, /KSh\u00A02,550/);
    assert.equal(button.classList.contains('wide'), true, 'resend button should be full width on mobile');
  });

  test('tracking without a capability falls back to the lookup form', async () => {
    const { html } = await renderRoute('/track/PB-1042');
    const markup = html();
    assert.ok(markup.includes('Phone number'), 'lookup form should be shown');
    assert.ok(!markup.includes('Your pack is ready'), 'order detail must not leak');
  });

  test('staff route shows the unified username sign in', async () => {
    const { html, document, errors } = await renderRoute('/staff');
    const markup = html();
    assert.ok(markup.includes('Owner &amp; staff') || markup.includes('Owner & staff'));
    assert.ok(markup.includes('Sign in'));
    assert.ok(markup.includes('Username'));
    assert.ok(!markup.includes('Kitchen sign in'), 'the kitchen-era login is gone');
    assert.equal(document.getElementById('top').hidden, true, 'storefront header should be hidden in the portal');
    assert.deepEqual(errors, []);
  });

  test('admin route shows the unified sign in', async () => {
    const { html, errors } = await renderRoute('/admin');
    const markup = html();
    assert.ok(markup.includes('Sign in'));
    assert.ok(markup.includes('Password'));
    assert.deepEqual(errors, []);
  });

  test('legacy hash links and consolidated admin paths resolve cleanly', async () => {
    const { hashToPath, parsePath } = await import('../src/router.js');
    const cases = [
      ['#kitchen', '/staff'],
      ['#staff', '/staff'],
      ['#admin', '/admin'],
      ['#admin-menu', '/admin/menu'],
      ['#admin-delivery', '/admin/pricing'],
      ['#packs', '/order'],
      ['#shop', '/order'],
      ['#checkout', '/checkout'],
      ['#track', '/track'],
      ['#track/PB-1042', '/track/PB-1042'],
      ['#track-PB-1042', '/track/PB-1042'],
      ['#product-classic', '/product/classic'],
      ['#about', '/about'],
      ['#faq', '/faq'],
      ['#contact', '/contact'],
      ['#how', '/#how']
    ];
    for (const [hash, expected] of cases) {
      assert.equal(hashToPath(hash), expected, `${hash} → ${expected}`);
    }
    assert.equal(hashToPath('#nonsense'), null);

    const deliveryRoute = parsePath('/admin/delivery');
    assert.equal(deliveryRoute.tab, 'pricing');
    assert.equal(deliveryRoute.path, '/admin/pricing');

    for (const removedTab of ['/admin/campaign', '/admin/reviews', '/admin/marketing', '/admin/leads']) {
      assert.equal(parsePath(removedTab).name, 'notFound', `${removedTab} should no longer be a valid admin tab`);
    }

    const { window } = await renderRoute('/', { hash: '#kitchen' });
    const nav = window.__nav ?? [];
    assert.ok(
      nav.some(entry => entry === 'REPLACE /sta' || entry === 'PUSH /sta' || entry === 'REPLACE /staff'),
      `#kitchen should rewrite to /staff, saw: ${JSON.stringify(nav)}`
    );
  });

  test('the landing page carries the streamlined sales arc', async () => {
    const { document, html, errors } = await renderRoute('/');
    const markup = html();

    for (const [id, label] of [
      ['in-the-pack', 'the pack facts list'],
      ['packs', 'the flavour showcase'],
      ['cooking', 'the cooking guide'],
      ['faq', 'the buyer FAQ'],
      ['order-cta', 'the closing call to action']
    ]) {
      assert.ok(document.getElementById(id), `${label} (#${id}) is missing from the landing page`);
    }

    assert.ok(document.querySelectorAll('.pack-facts div').length >= 4, 'the pack facts need their rows');
    assert.ok(markup.includes('What is in a pack'));
    assert.ok(markup.includes('Order your packs'), 'primary CTA missing');
    assert.ok(markup.includes('href="/order"'), 'the landing page must link to the fast order menu');
    assert.deepEqual(errors, []);
  });

  test('/order is the fast repeat-buyer menu with no pitch above the packs', async () => {
    const { document, html, errors } = await renderRoute('/order');
    const markup = html();
    assert.ok(markup.includes('Order your packs'));
    assert.equal(document.querySelectorAll('.order-card').length, (await liveProducts()).length, 'one card per pack');
    assert.ok(markup.includes('data-act="add"'), 'each card needs an add control');
    assert.ok(!document.querySelector('.compare'), 'the pitch belongs on /, not here');
    assert.deepEqual(errors, []);
  });

  test('the mobile flavour pills are a real above-the-fold control', async () => {
    const { document } = await renderRoute('/', { viewportWidth: 390 });
    const pills = document.querySelector('.hero .flavour-pills');
    assert.ok(pills, 'pills must live inside the hero');
    assert.equal(pills.querySelectorAll('button').length, 3, 'one pill per flavour');
    assert.equal(pills.getAttribute('role'), 'group');
    assert.equal(pills.querySelector('button').getAttribute('data-act'), 'slide', 'pills drive the wheel');

    const css = readFileSync(join(root, 'src', 'app.css'), 'utf8');
    assert.match(css, /@media \(max-width:600px\)/, 'mobile breakpoint required');
    assert.match(
      css,
      /grid-template-areas:\s*"wheel"\s*"pills"\s*"info"/,
      'hero must place pills between the wheel and the copy on mobile'
    );
    assert.match(css, /\.flavour-pills\{display:none\}/, 'pills stay hidden on desktop');
  });
});

after(() => {
  if (!hasServer) console.log(`skipped: start \`npm run dev\` to exercise ${BASE}`);
});
