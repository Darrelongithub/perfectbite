/**
 * Render smoke test for every route, without a browser engine.
 *
 * linkedom gives us a real HTML parser and DOM. We stub the handful of browser
 * APIs the app touches and drive the *built* bundle (dist/assets/app.*.js)
 * against the live `wrangler pages dev` server, then assert on the HTML that
 * would be painted: correct route, no exceptions, no console errors, prices
 * non-breaking, flavour pills present, campaign theming applied.
 *
 * For a real-pixel check use tests/browser.mjs (Playwright, if installed).
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.PB_BASE ?? 'http://127.0.0.1:8788';

/** captured before any window stub can shadow the global */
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

/**
 * Run the real bundle inside a linkedom document.
 *
 * linkedom's `document.defaultView` is its own proxy-backed window object, so we
 * patch THAT in place (assigning a new object breaks the proxy), then evaluate
 * the bundle with the globals rebound to it — which is what a <script> tag does.
 */
async function renderRoute(path, { viewportWidth = 1280, hash = '', cookies = '' } = {}) {
  const shell = await (await fetch(`${BASE}${path}`)).text();
  const { window, document } = parseHTML(shell);
  const errors = [];

  const storage = () => {
    const map = new Map();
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
    localStorage: storage(),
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
    fetch: (input, init = {}) => {
      const target = new URL(String(input), BASE);
      if (cookies && target.origin === new URL(BASE).origin) {
        init = { ...init, headers: { ...(init.headers ?? {}), cookie: cookies } };
      }
      return realFetch(target, init);
    }
  });
  // `navigator` is passed to the bundle as a plain argument below: redefining it
  // on linkedom's window proxy recurses forever.

  // Elements need a couple of layout methods the router calls.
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

/** Sign in against the live server and return the session cookie header. */
const sessionCookies = new Map();
async function sessionCookie(username, password) {
  if (sessionCookies.has(username)) return sessionCookies.get(username);
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  assert.equal(res.status, 200, `login failed for ${username}`);
  const raw = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  // Sign-in also clears the other role's cookie; keep only the live one.
  const cookie = raw
    .map(part => part.split(';')[0])
    .filter(pair => pair && !pair.endsWith('='))
    .join('; ');
  sessionCookies.set(username, cookie);
  return cookie;
}

const hasServer = await serverUp();

describe('render smoke (DOM)', { skip: hasServer ? false : `no server on ${BASE} — run npm run dev` }, () => {
  test('the shell is small, hashed, and free of inlined assets', async () => {
    /* The homepage is server-rendered, so the thing to measure is the app
       shell itself — the file every private route and the client fallback use. */
    const html = await (await fetch(`${BASE}/checkout`)).text();
    const size = Buffer.byteLength(html);
    assert.ok(size < 25 * 1024, `shell is ${size} bytes, budget is 25 KB`);
    assert.match(html, /\/assets\/app\.[A-Z0-9]+\.js/);
    assert.match(html, /\/assets\/styles\.[A-Z0-9]+\.css/);
    assert.doesNotMatch(html, /data:font\/woff2/, 'fonts must be real files, not base64');
    assert.doesNotMatch(html, /data:image\/jpeg;base64/, 'photos must be real files, not base64');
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

  test('home renders the wheel, three flavours, pills and the demo bar', async () => {
    const { document, html, errors } = await renderRoute('/');
    const markup = html();
    assert.ok(markup.includes('id="wheel"'), 'plate wheel missing');
    assert.equal(document.querySelectorAll('.plate').length, 3, 'three plates expected');
    assert.ok(markup.includes('Classic Pork Sausage'));
    assert.equal(document.querySelectorAll('.flavour-pills button').length, 3, 'Upgrade A pills missing');

    const demo = document.getElementById('demoBar');
    assert.equal(demo.hidden, false, 'demo bar should show while DEMO_MODE=true');
    assert.ok(demo.innerHTML.includes('/staff'));
    assert.ok(demo.innerHTML.includes('/admin'));
    assert.ok(demo.innerHTML.includes('Reset demo data'));
    assert.deepEqual(errors, [], 'no console errors');
  });

  test('every price is non-breaking (Upgrade D)', async () => {
    const { document } = await renderRoute('/');
    const nodes = [...document.querySelectorAll('.price, .num, .btn, .sum span')];
    const texts = nodes.map(el => el.textContent).filter(t => t && t.includes('KSh'));
    assert.ok(texts.length >= 3, `expected several prices on the home page, found ${texts.length}`);
    for (const text of texts) {
      assert.ok(text.includes('\u00A0'), `price ${JSON.stringify(text)} must join KSh and the amount with U+00A0`);
    }
    // and the helper itself never emits a breakable space
    const css = readFileSync(join(root, 'src', 'app.css'), 'utf8');
    assert.match(css, /white-space:nowrap/, 'prices need white-space: nowrap as a second guard');
  });

  test('shop, product, about, faq and contact render', async () => {
    for (const [path, needle] of [
      ['/order', 'Order your packs'],
      ['/product/chilli', 'Chilli Honey Pork Sausage'],
      ['/about', 'Made by hand'],
      ['/faq', 'Questions, answered'],
      ['/contact', 'Talk to us']
    ]) {
      const { html, errors } = await renderRoute(path);
      assert.ok(html().includes(needle), `${path} should contain "${needle}"`);
      assert.deepEqual(errors, [], `${path} logged an error`);
    }
  });

  test('the tracker offers 25 Nairobi areas and the saved-details toggle', async () => {
    const { html, errors } = await renderRoute('/checkout');
    const markup = html();
    assert.ok(markup.includes('Where is it going?'));
    for (const area of ['Kilimani', 'Karen', 'Rongai', 'Pickup Mtaani point', 'Syokimau / Mlolongo']) {
      assert.ok(markup.includes(area), `checkout should offer ${area}`);
    }
    assert.ok(markup.includes('Save my details on this phone'));
    assert.ok(markup.includes('Place order'), 'place order button missing');
    assert.deepEqual(errors, []);
  });

  test('tracking a token link shows the live status and the pay step', async () => {
    const { document, html, errors } = await renderRoute('/track/PB-1042?t=demo-token-1042');
    const markup = html();
    assert.ok(markup.includes('PB-1042'), 'order id missing');
    assert.ok(markup.includes('Your pack is ready'), 'status headline missing');
    assert.ok(/Resend M-Pesa prompt/.test(markup), 'payment action missing');
    assert.equal(document.querySelectorAll('.steps li').length, 6, 'six tracker steps expected');
    assert.deepEqual(errors, []);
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

  test('admin route shows the same unified sign in', async () => {
    const { html, errors } = await renderRoute('/admin');
    const markup = html();
    assert.ok(markup.includes('Sign in'));
    assert.ok(markup.includes('Password or PIN'));
    assert.deepEqual(errors, []);
  });

  test('signed-in admin sees consolidated pricing, not the removed Growth tabs', async () => {
    const cookies = await sessionCookie('admin', '0000');
    const { html, document, errors } = await renderRoute('/admin/pricing', { cookies });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !html().includes('Save pricing')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const markup = html();
    assert.ok(markup.includes('Save pricing'), 'pricing save control should render');
    assert.ok(markup.includes('Menu prices'), 'menu prices section missing');
    assert.ok(document.querySelectorAll('[data-bind^="zone-name-"]').length >= 20, 'every zone needs a fee row');
    assert.ok(markup.includes('data-form="newarea"'), 'add-zone form missing');
    assert.ok(markup.includes('data-form="newcoupon"'), 'create-coupon form missing');
    assert.ok(markup.includes('Get Help') === false, 'pricing tab must not borrow settings copy');
    const nav = document.querySelector('.dash-side')?.textContent ?? '';
    assert.ok(nav.includes('Pricing & delivery'));
    for (const gone of ['Campaign', 'Marketing', 'Delivery & coupons']) {
      assert.ok(!nav.includes(gone), `${gone} must be gone from admin navigation`);
    }
    assert.deepEqual(errors, []);
  });

  test('the pricing form saves a changed menu price through the real handler', async () => {
    const cookies = await sessionCookie('admin', '0000');
    const before = await (await fetch(`${BASE}/api/admin/pricing`, { headers: { cookie: cookies } })).json();
    const original = before.products.find(p => p.id === 'classic').price;
    const { window, document, errors } = await renderRoute('/admin/pricing', { cookies });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !document.querySelector('form[data-form="pricing"]')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const form = document.querySelector('form[data-form="pricing"]');
    assert.ok(form, 'pricing form missing');
    const input = form.querySelector('[data-bind="price-classic"]');
    assert.ok(input, 'classic price input missing');
    input.value = String(original + 5);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 700));
    const after = await (await fetch(`${BASE}/api/admin/pricing`, { headers: { cookie: cookies } })).json();
    const saved = after.products.find(p => p.id === 'classic').price;
    try {
      assert.equal(saved, original + 5, 'the edited price should reach D1');
    } finally {
      await fetch(`${BASE}/api/admin/pricing`, {
        method: 'PUT',
        headers: { cookie: cookies, 'content-type': 'application/json' },
        body: JSON.stringify({ prices: [{ id: 'classic', price: original }] })
      });
    }
    assert.deepEqual(errors, []);
  });

  test('settings owns the Get Help number and analytics, not Growth tabs', async () => {
    const cookies = await sessionCookie('admin', '0000');
    const { html, document, errors } = await renderRoute('/admin/settings', { cookies });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !document.getElementById('i-k-support-phone')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(document.getElementById('i-k-support-phone'), 'Get Help number field missing');
    assert.ok(document.querySelector('form[data-form="marketing"]'), 'analytics form missing');
    assert.ok(html().includes('Get Help contact number'));
    assert.ok(!html().includes('Campaign theme'), 'campaign controls belong to the removed Growth section');
    assert.deepEqual(errors, []);
  });

  test('saving an untouched prefilled product keeps every field', async () => {
    const cookies = await sessionCookie('admin', '0000');
    const before = await (await fetch(`${BASE}/api/admin/products`, { headers: { cookie: cookies } })).json();
    const product = before.products[0];
    const { window, document, errors } = await renderRoute('/admin/menu', { cookies });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !document.querySelector('form[data-form="product"]')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const form = document.querySelector('form[data-form="product"]');
    assert.ok(form, 'product form missing');
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 600));
    const after = await (await fetch(`${BASE}/api/admin/products`, { headers: { cookie: cookies } })).json();
    const saved = after.products.find(p => p.id === product.id);
    assert.ok(saved, 'product disappeared');
    for (const key of ['name', 'short', 'price', 'description', 'meat', 'tone', 'position']) {
      assert.equal(saved[key], product[key], `${key} changed when the form was only opened and saved`);
    }
    assert.deepEqual(errors, []);
  });

  test('signed-in staff sees the live board with actionable orders', async () => {
    const cookies = await sessionCookie('cook', '1111');
    const { window, html, document, errors } = await renderRoute('/staff', { cookies });
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && !document.querySelector('[data-act="staff-open"]')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const markup = html();
    assert.ok(markup.includes('Live orders'), 'staff board missing');
    assert.ok(document.querySelectorAll('[data-act="staff-filter"]').length >= 4, 'filters missing');
    /* The demo board opens on incoming orders, which may legitimately be empty.
       Switch to Active and prove the filtered list is actionable. */
    document.querySelector('[data-act="staff-filter"][data-arg="active"]')?.click();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(document.querySelectorAll('[data-act="staff-open"]').length > 0, 'orders need an open action');
    assert.ok(html().includes('Update status') === false, 'board itself is not a dialog');

    /* Open one order and submit the untouched status select. It must submit the
       visible current status, not an empty value. */
    document.querySelector('[data-act="staff-open"]').click();
    const dialogDeadline = Date.now() + 2000;
    while (Date.now() < dialogDeadline && !document.querySelector('form[data-form="staffstatus"]')) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const statusForm = document.querySelector('form[data-form="staffstatus"]');
    assert.ok(statusForm, 'order dialog missing');
    const statusSelect = statusForm.querySelector('select');
    assert.ok(statusSelect?.value !== '', 'status select must carry the current status');
    statusForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.ok(!(document.getElementById('toast')?.className ?? '').includes('err'), 'status submit failed');
    assert.deepEqual(errors, []);
  });

  test('old Growth URLs land on their consolidated replacement', async () => {
    const cookies = await sessionCookie('admin', '0000');
    const { window, document } = await renderRoute('/admin/marketing', { cookies });
    await new Promise(resolve => setTimeout(resolve, 400));
    const nav = window.__nav ?? [];
    assert.ok(
      nav.some(entry => entry.includes('/adm')),
      `marketing should redirect, saw ${JSON.stringify(nav)}`
    );
  });

  test('legacy hash links are rewritten to clean paths', async () => {
    // Pure mapping first: every legacy alias the reference used.
    const { hashToPath } = await import('../src/router.js');
    const cases = [
      ['#kitchen', '/staff'],
      ['#staff', '/staff'],
      ['#admin', '/admin'],
      ['#admin-menu', '/admin/menu'],
      /* #packs and #shop were the old "jump to the flavours" link; the fast
         repeat-buyer menu at /order is where returning customers belong now. */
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

    // And end to end: opening #kitchen in the browser lands on /staff.
    const { window } = await renderRoute('/', { hash: '#kitchen' });
    const nav = window.__nav ?? [];
    assert.ok(
      nav.some(entry => entry === 'REPLACE /sta' || entry === 'PUSH /sta' || entry === 'REPLACE /staff'),
      `#kitchen should rewrite to /staff, saw: ${JSON.stringify(nav)}`
    );
  });

  test('the landing page carries the full sales arc, not just a menu', async () => {
    const { document, html, errors } = await renderRoute('/');
    const markup = html();

    /* Desire → proof → objection handling → the ask. Each section is real copy
       in the client render too, so a hydrated page never flashes a stub. */
    for (const [id, label] of [
      ['difference', 'the supermarket contrast table'],
      ['packs', 'the flavour showcase'],
      ['reviews', 'the review wall'],
      ['cooking', 'the cooking guide'],
      ['faq', 'the buyer FAQ'],
      ['order-cta', 'the closing call to action']
    ]) {
      assert.ok(document.getElementById(id), `${label} (#${id}) is missing from the landing page`);
    }

    /* The contrast table has both columns and a real number of rows. */
    assert.ok(document.querySelectorAll('table.compare tbody tr').length >= 5, 'the comparison needs its rows');
    assert.ok(markup.includes('Not supermarket sausages'));

    /* Approved reviews only: the seeded wall appears, and the pending one does not. */
    assert.equal(document.querySelectorAll('.review-wall .review').length > 0, true, 'approved reviews should show');
    assert.ok(!markup.includes('hotter version of the cheese one'), 'an unapproved review must never render');

    /* Two ways to buy: the landing CTA and the fast menu. */
    assert.ok(markup.includes('Order Your Pack'), 'primary CTA missing');
    assert.ok(markup.includes('href="/order"'), 'the landing page must link to the fast order menu');

    assert.deepEqual(errors, []);
  });

  test('/order is the fast repeat-buyer menu with no pitch above the packs', async () => {
    const { document, html, errors } = await renderRoute('/order');
    const markup = html();
    assert.ok(markup.includes('Order your packs'));
    assert.equal(document.querySelectorAll('.order-card').length, 3, 'one card per flavour');
    assert.ok(markup.includes('data-act="add"'), 'each card needs an add control');
    assert.ok(!document.querySelector('.compare'), 'the pitch belongs on /, not here');
    assert.deepEqual(errors, []);
  });

  test('the three landing routes render their own headline', async () => {
    for (const [path, needle] of [
      ['/pork-sausages-nairobi', 'Fresh Pork Sausages in Nairobi'],
      /* read from the DOM: linkedom escapes the ampersand in raw innerHTML */
      ['/cheese-sausages-kenya', 'Cheese'],
      ['/choma-packs-nairobi', 'Choma Packs']
    ]) {
      const { html, document, errors } = await renderRoute(path);
      const h1 = document.querySelector('h1')?.textContent ?? '';
      assert.ok(h1.includes(needle), `${path} should carry its own headline, got "${h1}"`);
      assert.ok(html().includes('class="deep"'), `${path} needs its deep copy sections`);
      assert.deepEqual(errors, [], `${path} logged an error`);
    }
  });

  test('the review form appears only for a delivered order', async () => {
    /* PB-1042 is status 2 in the seed: nothing to review yet. */
    const early = await renderRoute('/track/PB-1042?t=demo-token-1042');
    assert.equal(early.document.querySelector('[data-form=review]'), null, 'no review form before delivery');

    /* PB-1039 is status 5 and delivered. */
    const done = await renderRoute('/track/PB-1039?t=demo-token-1039');
    assert.ok(done.document.querySelector('[data-form=review]'), 'a delivered order must offer a review');
  });

  test('the tracker offers sharing while the order is still moving', async () => {
    /* PB-1042 is status 2: the customer is waiting, which is exactly when a
       group order is being planned. */
    const { document, html } = await renderRoute('/track/PB-1042?t=demo-token-1042');
    assert.ok(html().includes('Share Perfect Bite on WhatsApp'), 'the referral loop should be offered');

    /* The share link must carry the attribution tag, or the referral is
       invisible in the owner's channel report. */
    const share = decodeURIComponent(document.querySelector('a[href*="wa.me"]')?.getAttribute('href') ?? '');
    assert.ok(share.includes('utm_source=whatsapp_share'), `share link needs utm_source=whatsapp_share, got: ${share.slice(0, 120)}`);
    /* And it must point at the fast order menu, not the long sales page. */
    assert.ok(share.includes('/order?') || share.includes('/order'), 'the share should land on the order menu');
  });

  test('the mobile flavour pills are a real above-the-fold control (Upgrade A)', async () => {
    const { document } = await renderRoute('/', { viewportWidth: 390 });
    const pills = document.querySelector('.hero .flavour-pills');
    assert.ok(pills, 'pills must live inside the hero');
    assert.equal(pills.querySelectorAll('button').length, 3, 'one pill per flavour');
    assert.equal(pills.getAttribute('role'), 'group');
    assert.equal(pills.querySelector('button').getAttribute('data-act'), 'slide', 'pills drive the wheel');

    // On <=600px the hero becomes a grid whose area order is wheel → pills → info,
    // which is what puts the pills directly under the wheel and above the <h1>.
    const css = readFileSync(join(root, 'src', 'app.css'), 'utf8');
    assert.match(css, /@media \(max-width:600px\)/, 'mobile breakpoint required');
    assert.match(
      css,
      /grid-template-areas:\s*"wheel"\s*"pills"\s*"info"/,
      'hero must place pills between the wheel and the copy on mobile'
    );
    assert.match(css, /\.flavour-pills\{display:none\}/, 'pills stay hidden on desktop');
  });

  test('seasonal campaign themes repaint the document', async () => {
    const res = await fetch(`${BASE}/api/bootstrap`);
    const boot = await res.json();
    const { document } = await renderRoute('/');
    assert.equal(document.documentElement.dataset.campaign, boot.campaign);
    const banner = document.getElementById('banner');
    if (boot.campaign === 'standard') {
      assert.equal(banner.hidden, true, 'standard campaign shows no banner');
    } else {
      assert.equal(banner.hidden, false);
      assert.ok(banner.textContent.length > 10);
    }
  });
});

after(() => {
  if (!hasServer) console.log(`skipped: start \`npm run dev\` to exercise ${BASE}`);
});
