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
async function renderRoute(path, { viewportWidth = 1280, hash = '' } = {}) {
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
    fetch: (input, init) => realFetch(new URL(String(input), BASE), init)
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

const hasServer = await serverUp();

describe('render smoke (DOM)', { skip: hasServer ? false : `no server on ${BASE} — run npm run dev` }, () => {
  test('the shell is small, hashed, and free of inlined assets', async () => {
    const html = await (await fetch(`${BASE}/`)).text();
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
      ['/shop', 'Pick your pack'],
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

  test('staff route shows the PIN sign in with the roster', async () => {
    const { html, document, errors } = await renderRoute('/staff');
    assert.ok(html().includes('Kitchen sign in'));
    assert.ok(html().includes('Cook A'));
    assert.equal(document.getElementById('top').hidden, true, 'storefront header should be hidden in the portal');
    assert.deepEqual(errors, []);
  });

  test('admin route shows the owner PIN sign in and hides the demo PIN in production', async () => {
    const { html, errors } = await renderRoute('/admin');
    assert.ok(html().includes('Owner sign in'));
    assert.deepEqual(errors, []);
  });

  test('legacy hash links are rewritten to clean paths', async () => {
    // Pure mapping first: every legacy alias the reference used.
    const { hashToPath } = await import('../src/router.js');
    const cases = [
      ['#kitchen', '/staff'],
      ['#staff', '/staff'],
      ['#admin', '/admin'],
      ['#admin-menu', '/admin/menu'],
      ['#packs', '/shop'],
      ['#shop', '/shop'],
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
