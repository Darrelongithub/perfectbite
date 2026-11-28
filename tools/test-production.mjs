#!/usr/bin/env node
/** Isolated production-mode smoke audit with test-only secrets and a clean D1 seed. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const varsPath = join(root, '.dev.vars');
const hadVars = existsSync(varsPath);
const previousVars = hadVars ? readFileSync(varsPath) : null;
const ownerPin = '7391';
const salt = 'production-audit-salt';
const ownerHash = createHash('sha256').update(`${salt}:${ownerPin}`).digest('hex');
const vars = [
  'ENVIRONMENT=production',
  'DEMO_MODE=false',
  'SESSION_SECRET=production-audit-session-secret-with-32-bytes',
  `OWNER_PIN_HASH=${salt}:${ownerHash}`,
  'PAYSTACK_SECRET_KEY=sk_test_production_audit_only'
].join('\n') + '\n';
writeFileSync(varsPath, vars, { mode: 0o600 });
const restore = () => {
  if (hadVars && previousVars) writeFileSync(varsPath, previousVars, { mode: 0o600 });
  else if (existsSync(varsPath)) unlinkSync(varsPath);
};

// Keep Wrangler's setup commands synchronous so a failed migration aborts clearly.
import { spawnSync } from 'node:child_process';
const runSync = (cmd, args) => {
  const result = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
};
const getPort = () => new Promise(resolve => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => resolve(address.port));
  });
});
const waitHealthy = async (base, server, logs) => {
  const until = Date.now() + 90_000;
  while (Date.now() < until && server.exitCode === null) {
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return;
    } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new Error(`Production-mode Pages dev did not become healthy.\n${logs()}`);
};

let server;
let logs = '';
try {
  // Regression guard: ensure `db:local` (used by `npm run dev`) cleanly upgrades
  // pre-existing local D1 databases that already have 0001/0003 columns (e.g.
  // `orders.utm_source`) without `_schema_migrations` rows.
  const wranglerBin = join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
  );
  runSync(process.execPath, [join(root, 'tools/db-local.mjs'), '--reset', '--no-seed']);
  runSync(wranglerBin, [
    'd1',
    'execute',
    'perfectbite',
    '--local',
    '--command',
    'DROP TABLE IF EXISTS _schema_migrations; DROP TABLE IF EXISTS owner_credentials;',
  ]);
  const legacyUpgradeOut = runSync(process.execPath, [join(root, 'tools/db-local.mjs')]);
  assert.match(legacyUpgradeOut, /0003_reviews_attribution\.sql … already applied/);
  assert.match(legacyUpgradeOut, /0006_production_features\.sql … done/);

  runSync(process.execPath, [join(root, 'tools/db-local.mjs'), '--reset', '--prod']);
  const port = await getPort();
  const base = `http://127.0.0.1:${port}`;
  server = spawn('npx', ['wrangler', 'pages', 'dev', 'dist', '--port', String(port), '--ip', '127.0.0.1'], {
    cwd: root,
    env: { ...process.env, ENVIRONMENT: 'production', DEMO_MODE: 'false', SESSION_SECRET: 'production-audit-session-secret-with-32-bytes', OWNER_PIN_HASH: `${salt}:${ownerHash}`, PAYSTACK_SECRET_KEY: 'sk_test_production_audit_only' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32'
  });
  server.stdout.on('data', data => { logs += data.toString(); });
  server.stderr.on('data', data => { logs += data.toString(); });
  await waitHealthy(base, server, () => logs.slice(-5000));

  const bootstrapResponse = await fetch(`${base}/api/bootstrap`);
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap = await bootstrapResponse.json();
  assert.equal(bootstrap.demoMode, false, 'the runtime must really be in production mode');
  assert.equal((bootstrap.reviews ?? []).length, 0, 'production seed must start with 0 sample reviews');

  for (const route of ['/', '/order', '/pork-sausages-nairobi', '/checkout', '/track/PB-1042', '/staff', '/admin']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, `${route} must be refreshable in production mode`);
    const csp = response.headers.get('content-security-policy') ?? '';
    assert.ok(csp.includes('https://www.googletagmanager.com') && csp.includes("frame-ancestors 'none'"), `${route} must serve scoped CSP in production`);
    const html = await response.text();
    assert.doesNotMatch(html, /Pitch preview|Reset demo|Example order|Approve M-Pesa \(Demo\)/i, `${route} leaked demo UI`);
  }

  for (const route of ['/api/demo/reset', '/api/orders/PB-1042/approve', '/api/orders/PB-1042/demo-approve']) {
    const response = await fetch(base + route, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 404, `${route} must be unavailable outside demo mode`);
  }

  // Strict exact-origin enforcement in production: localhost, .e2b.app and foreign origins must all 403
  for (const disallowedOrigin of ['http://localhost:5173', 'https://8788-sandbox.e2b.app', 'https://evil.example']) {
    const crossSite = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { origin: disallowedOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ pin: ownerPin })
    });
    assert.equal(crossSite.status, 403, `production assertSameOrigin must reject ${disallowedOrigin}`);
  }

  const defaultPin = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ pin: '2540' })
  });
  assert.equal(defaultPin.status, 400, 'demo owner PIN must be rejected in production');
  const configuredPin = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ pin: ownerPin })
  });
  assert.equal(configuredPin.status, 200, 'configured owner hash must authenticate');
  const cookie = configuredPin.headers.get('set-cookie') ?? '';
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  const ownerSessionCookie = cookie.split(';')[0];

  // Clean production seed has 0 orders
  const prodOrders = await fetch(`${base}/api/admin/orders`, { headers: { cookie: ownerSessionCookie } });
  assert.equal(prodOrders.status, 200);
  const prodOrdersJson = await prodOrders.json();
  assert.equal((prodOrdersJson.orders ?? []).length, 0, 'production seed must start with 0 orders');

  // Owner PIN rotation in D1 immediately revokes prior cookies and swaps active PIN
  const rotatedPin = '8462';
  const rotateRes = await fetch(`${base}/api/admin/pin`, {
    method: 'POST',
    headers: { origin: base, cookie: ownerSessionCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPin: ownerPin, newPin: rotatedPin, confirmPin: rotatedPin })
  });
  assert.equal(rotateRes.status, 200, 'owner PIN rotation must succeed');

  const staleCookieCheck = await fetch(`${base}/api/admin/orders`, { headers: { cookie: ownerSessionCookie } });
  assert.equal(staleCookieCheck.status, 401, 'rotating owner PIN must immediately invalidate prior session cookies');

  const oldPinLogin = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { origin: base, 'cf-connecting-ip': '10.90.0.2', 'content-type': 'application/json' }, body: JSON.stringify({ pin: ownerPin })
  });
  assert.equal(oldPinLogin.status, 400, 'rotated-out owner PIN must no longer work');

  const newPinLogin = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { origin: base, 'cf-connecting-ip': '10.90.0.3', 'content-type': 'application/json' }, body: JSON.stringify({ pin: rotatedPin })
  });
  assert.equal(newPinLogin.status, 200, 'newly rotated owner PIN must authenticate');

  console.log('✓ production-mode smoke audit passed: DEMO_MODE=false, strict exact-origin check, CSP verified, clean seed, PIN rotation & session revocation verified');
} finally {
  if (server) {
    try { process.kill(-server.pid, 'SIGTERM'); } catch { server.kill('SIGTERM'); }
  }
  restore();
}
