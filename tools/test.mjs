#!/usr/bin/env node
/**
 * One test entry point: `npm test`.
 *
 * Brings up a throwaway `wrangler pages dev` on a free port, resets the local
 * D1 to the demo seed, runs every suite in order against it, and always shuts
 * the server down. Because the API suite deliberately writes (orders, staff,
 * receipts, settings) and the UI suite asserts on the pristine demo data, each
 * suite gets its own freshly seeded database: the suites must never depend on
 * the order they happen to run in.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const devVarsPath = join(root, '.dev.vars');
const hadDevVars = existsSync(devVarsPath);
const originalDevVars = hadDevVars ? readFileSync(devVarsPath) : null;
const testSecrets = {
  ENVIRONMENT: 'demo',
  DEMO_MODE: 'true',
  SESSION_SECRET: 'perfectbite-test-session-secret-only',
  OWNER_PIN_HASH: '',
  OWNER_PIN: '2540',
  PAYSTACK_SECRET_KEY: 'sk_test_perfectbite_local_only'
};
writeFileSync(devVarsPath, Object.entries(testSecrets).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
const restoreDevVars = () => {
  if (hadDevVars && originalDevVars) writeFileSync(devVarsPath, originalDevVars, { mode: 0o600 });
  else if (existsSync(devVarsPath)) unlinkSync(devVarsPath);
};
process.on('exit', restoreDevVars);

const freePort = () =>
  new Promise(resolve => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32', ...opts });

function fatal(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

async function waitForServer(port, timeoutMs = 90_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

/* ------------------------------------------------------------------ setup --- */
console.log('▸ build');
if (run(process.execPath, [join(root, 'tools', 'build.mjs')]).status !== 0) fatal('build failed');

console.log('▸ typecheck');
if (run('npx', ['tsc', '-p', 'tsconfig.json', '--noEmit']).status !== 0) fatal('typecheck failed');

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
console.log(`▸ starting wrangler pages dev on ${port}`);

const server = spawn('npx', ['wrangler', 'pages', 'dev', 'dist', '--port', String(port), '--ip', '127.0.0.1'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DEMO_MODE: 'true', SESSION_SECRET: testSecrets.SESSION_SECRET, PAYSTACK_SECRET_KEY: testSecrets.PAYSTACK_SECRET_KEY },
  detached: process.platform !== 'win32',
  shell: process.platform === 'win32'
});
let logs = '';
server.stdout.on('data', d => (logs += d));
server.stderr.on('data', d => (logs += d));

let stopped = false;
const stop = () => {
  if (stopped) return;
  stopped = true;
  // SIGTERM to the npx wrapper can leave the real wrangler/esbuild children
  // alive, and they keep Node's event loop open after the suites finish.
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    /* not a process group leader; fall back */
  }
  try {
    server.kill('SIGTERM');
  } catch {
    /* already gone */
  }
};
process.on('exit', stop);
process.on('SIGINT', () => {
  stop();
  process.exit(130);
});

if (!(await waitForServer(port))) {
  console.error(logs.slice(-4000));
  stop();
  fatal(`server did not become healthy on ${port}`);
}

/* ------------------------------------------------------------------ suites --- */
const suites = [
  { name: 'api (contract, security, money)', file: 'tests/api.test.mjs' },
  { name: 'seo (rendering, feeds, attribution)', file: 'tests/seo.test.mjs' },
  { name: 'ui (rendered DOM, every route)', file: 'tests/ui-render.test.mjs' },
  { name: 'production readiness (CSP, analytics, coupons, lifecycle)', file: 'tests/production-readiness.test.mjs' },
  // Last: it deliberately exhausts rate limits, toggles settings and stock,
  // rotates PINs and writes hostile rows, which would break a later suite.
  { name: 'audit (attack surface, regressions)', file: 'tests/audit.test.mjs' }
];

let failed = 0;
for (const suite of suites) {
  const reset = run(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset', '--demo'], { stdio: 'pipe' });
  if (reset.status !== 0) {
    console.error(String(reset.stderr));
    stop();
    fatal('could not reseed the local database');
  }
  // give the worker a beat to see the new database file
  await new Promise(r => setTimeout(r, 1200));

  console.log(`\n▸ ${suite.name}`);
  const res = run(process.execPath, ['--test', '--test-force-exit', suite.file], {
    env: { ...process.env, PB_BASE: base, DEMO_MODE: 'true', PAYSTACK_SECRET_KEY_TEST: testSecrets.PAYSTACK_SECRET_KEY }
  });
  if (res.status !== 0) {
    failed++;
    console.error(`✗ ${suite.name} failed`);
  }
}

stop();
if (failed) fatal(`${failed} suite(s) failed`);
console.log('\n✓ all suites passed');
// Detached children can hold the loop open; the result is already known.
process.exit(0);
