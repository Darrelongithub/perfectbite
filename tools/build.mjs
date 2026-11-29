#!/usr/bin/env node
/**
 * Frontend build: src/ → dist/, plus public/ assets copied verbatim.
 *
 *   node tools/build.mjs            one-shot production build
 *   node tools/build.mjs --watch    rebuild on change (used by `npm run dev`)
 *
 * The shell HTML stays tiny: markup + hashed CSS/JS references only. Fonts and
 * images live in /fonts and /img and are served with immutable caching headers
 * from public/_headers.
 */
import { build, context } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { spawn } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const watch = process.argv.includes('--watch');
const PORT = Number(process.env.PORT ?? 8789);

const read = p => readFileSync(join(root, p), 'utf8');
const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 10);
const kb = n => `${(n / 1024).toFixed(1)} KB`;

/* -------------------------------------------------------------------------- */
/* HTML shell                                                                 */
/* -------------------------------------------------------------------------- */
function shell(css, js) {
  return `<!doctype html>
<html lang="en" data-campaign="standard">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#5C1F1A">
<!--
  This is the app shell: the shared head and the empty containers that the
  client bundle fills. Public page routes never ship it raw — the edge renderer
  (functions/lib/render.ts) replaces the metadata and the content of the main
  container with the real page, so crawlers get finished HTML.
  Private routes (/staff, /admin, /checkout, /track/*) do ship it raw, which is
  why they are noindex: their content belongs to one logged-in session and must
  never be cached at the edge or listed in a search result.
-->
<meta name="description" content="Small-batch pork sausages, made fresh in Nairobi. Order online, pay by M-Pesa when your pack is ready.">
<title>Perfect Bite 254 · Fresh sausages in Nairobi</title>
<noscript></noscript>
<link rel="preload" href="/fonts/zilla-slab-700.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/barlow-400.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/${css}">
<link rel="icon" href="/img/logo.png" type="image/png">
<link rel="apple-touch-icon" href="/img/logo.png">
<meta property="og:title" content="Perfect Bite 254">
<meta property="og:description" content="Order now, we cook it fresh, and you pay by M-Pesa when your pack is ready.">
<meta property="og:image" content="/img/classic.jpg">
<meta property="og:type" content="website">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="demo-bar" id="demoBar" hidden></div>
<div class="banner" id="banner" hidden></div>
<header class="top" id="top"></header>
<main id="main" tabindex="-1"></main>
<footer class="foot" id="foot"></footer>
<dialog id="dialog"></dialog>
<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
<noscript><p style="padding:24px">Perfect Bite 254 needs JavaScript to take an order. Call or WhatsApp us instead.</p></noscript>
<script type="module" src="/assets/${js}"></script>
</body>
</html>
`;
}

/* -------------------------------------------------------------------------- */
/* Build                                                                      */
/* -------------------------------------------------------------------------- */
const options = {
  entryPoints: { app: join(root, 'src', 'main.js'), styles: join(root, 'src', 'app.css') },
  bundle: true,
  format: 'esm',
  target: ['es2022', 'safari15', 'chrome100', 'firefox100'],
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  // /fonts and /img are served from public/ at runtime, never bundled.
  external: ['/fonts/*', '/img/*'],
  write: false,
  loader: { '.woff2': 'file', '.jpg': 'file', '.png': 'file', '.svg': 'file' },
  outdir: join(dist, 'assets'),
  entryNames: '[name].[hash]',
  assetNames: 'assets/[name].[hash]'
};

async function emit(result) {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(join(dist, 'assets'), { recursive: true });

  const files = result.outputFiles ?? [];
  let cssName = '';
  let jsName = '';

  for (const f of files) {
    const rel = 'assets/' + (f.path.split('/').pop() ?? 'bundle');
    mkdirSync(dirname(join(dist, rel)), { recursive: true });
    writeFileSync(join(dist, rel), f.contents);
    const base = rel.split('/').pop() ?? '';
    if (base.startsWith('styles') && base.endsWith('.css')) cssName = base;
    if (base.startsWith('app') && base.endsWith('.js')) jsName = base;
  }

  // public/ → dist/ (fonts, img, _redirects, _headers, manifest)
  if (existsSync(join(root, 'public'))) {
    cpSync(join(root, 'public'), dist, { recursive: true });
  }

  const html = shell(cssName, jsName);
  writeFileSync(join(dist, 'index.html'), html);

  /**
   * Cloudflare Pages normalises trailing slashes before matching _redirects,
   * which makes an explicit `/shop → 200` rule fight its own 308. The reliable
   * answer is to ship a real file per top-level route, exactly as a static host
   * expects. Deep links (/product/:id, /track/:id, /admin/:tab) are handled by
   * the three catch-all rules in public/_redirects.
   */
  // `<route>.html` is what Pages' auto trailing-slash handling serves for
  // `/route` and `/route/`. Deep links (/product/:id, /track/:id, /admin/:tab)
  // fall through to the SPA rule in public/_redirects, which is why NO real
  // single-segment directory exists for product, track or admin.
  for (const route of ['order', 'shop', 'checkout', 'staff', 'admin', 'about', 'faq', 'contact']) {
    writeFileSync(join(dist, `${route}.html`), html);
  }

  const sizes = {
    html: Buffer.byteLength(html),
    css: files.find(f => f.path.endsWith('.css'))?.contents.length ?? 0,
    js: files.find(f => f.path.endsWith('.js'))?.contents.length ?? 0
  };

  console.log(
    `built → dist/  index.html ${kb(sizes.html)} · ${cssName} ${kb(sizes.css)} · ${jsName} ${kb(sizes.js)}`
  );
  if (sizes.html > 25 * 1024) {
    console.error(`shell HTML is ${kb(sizes.html)} — over the 25 KB budget`);
    process.exitCode = 1;
  }
}

/* -------------------------------------------------------------------------- */
/* Static dev server (only used by --watch; production is Pages)               */
/* -------------------------------------------------------------------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function devServer(apiPort) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Proxy /api to wrangler so preview is a single origin.
    if (url.pathname.startsWith('/api/')) {
      try {
        const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : req;
        const upstream = await fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, {
          method: req.method,
          headers: req.headers,
          body,
          duplex: 'half'
        });
        res.writeHead(upstream.status, Object.fromEntries(upstream.headers));
        res.end(Buffer.from(await upstream.arrayBuffer()));
      } catch {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'API not running. Start `wrangler pages dev`.' }));
      }
      return;
    }

    let file = join(dist, url.pathname);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      file = join(dist, 'index.html'); // SPA fallback
    }
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  });
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`dev server → http://0.0.0.0:${PORT} (proxying /api → :${apiPort})`);
  });
  return server;
}

function isPortOpen(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/* -------------------------------------------------------------------------- */
if (watch) {
  const apiPort = Number(process.env.API_PORT ?? 8788);
  const ctx = await context(options);
  const result = await ctx.rebuild();
  await emit(result);

  let wranglerChild = null;
  if (!process.argv.includes('--no-api') && !(await isPortOpen(apiPort))) {
    const wranglerBin = join(root, 'node_modules', '.bin', 'wrangler');
    wranglerChild = spawn(
      wranglerBin,
      ['pages', 'dev', 'dist', '--port', String(apiPort), '--ip', '127.0.0.1'],
      { cwd: root, stdio: 'inherit' },
    );
    const cleanup = () => {
      if (wranglerChild && !wranglerChild.killed) {
        wranglerChild.kill('SIGTERM');
      }
    };
    process.once('exit', cleanup);
    process.once('SIGINT', () => {
      cleanup();
      process.exit(0);
    });
    process.once('SIGTERM', () => {
      cleanup();
      process.exit(0);
    });
  }

  devServer(apiPort);
  await ctx.watch();
  console.log('watching src/ …');
} else {
  const result = await build(options);
  await emit(result);
}
