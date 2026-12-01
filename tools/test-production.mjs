#!/usr/bin/env node
/**
 * Isolated `ENVIRONMENT=production` regression & smoke suite.
 *
 * Verifies against a real `wrangler pages dev` + local D1 instance:
 *   1. Upgrade migration `0008_remove_default_admin.sql` purges pre-existing
 *      default `admin / 0000` accounts (and demo hashes) while preserving
 *      legitimately provisioned or rotated accounts.
 *   2. Missing-owner configuration in production fails closed (`adminConfigured: false`,
 *      `POST /api/auth/login` rejects `admin / 0000` and any other login with `503`,
 *      never auto-provisions D1 rows, and never grants access to `/api/admin/*` or `/api/staff/*`).
 *   3. Known demo/default credentials and `DEMO_MODE=true` are strictly rejected
 *      whenever `ENVIRONMENT=production` (defense-in-depth).
 *   4. Deliberately provisioned owner credentials (both D1 CLI provisioning via
 *      `tools/provision-owner.mjs` and `OWNER_USERNAME` + `OWNER_PASSWORD_HASH`
 *      secrets) can log in, while `admin / 0000` continues to be rejected, weak
 *      password rotation is blocked, and strong password rotation revokes prior
 *      sessions immediately.
 *   5. Production CSP, exact-origin CSRF protection, and clean 0-order seed invariants hold.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const varsPath = join(root, '.dev.vars');
const hadVars = existsSync(varsPath);
const previousVars = hadVars ? readFileSync(varsPath) : null;

const wranglerBin = join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

const PROD_SECRET = 'production-audit-session-secret-with-32-bytes';
const PROD_PAYSTACK = 'sk_test_production_audit_only';

function writeDevVars(entries) {
  const content =
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n';
  writeFileSync(varsPath, content, { mode: 0o600 });
}

function restoreDevVars() {
  if (hadVars && previousVars) writeFileSync(varsPath, previousVars, { mode: 0o600 });
  else if (existsSync(varsPath)) unlinkSync(varsPath);
}

process.on('exit', restoreDevVars);

function runSync(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    ...opts,
  });
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

function d1Query(sql) {
  const raw = runSync(wranglerBin, [
    'd1',
    'execute',
    'perfectbite',
    '--local',
    '--json',
    `--command=${sql}`,
  ]);
  const parsed = JSON.parse(raw);
  return parsed?.[0]?.results ?? [];
}

const getPort = () =>
  new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

async function startProdServer(extraEnv = {}) {
  const envVars = {
    ENVIRONMENT: 'production',
    SESSION_SECRET: PROD_SECRET,
    PAYSTACK_SECRET_KEY: PROD_PAYSTACK,
    ...extraEnv,
  };
  writeDevVars(envVars);

  const port = await getPort();
  const base = `http://127.0.0.1:${port}`;
  let logs = '';
  const proc = spawn(
    'npx',
    ['wrangler', 'pages', 'dev', 'dist', '--port', String(port), '--ip', '127.0.0.1'],
    {
      cwd: root,
      env: { ...process.env, ...envVars },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    },
  );
  proc.stdout.on('data', (d) => {
    logs += d.toString();
  });
  proc.stderr.on('data', (d) => {
    logs += d.toString();
  });

  const stop = async () => {
    if (proc.exitCode !== null) return;
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      proc.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 300));
  };

  const until = Date.now() + 90_000;
  while (Date.now() < until && proc.exitCode === null) {
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return { base, stop };
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  await stop();
  throw new Error(`Production Pages dev did not become healthy.\n${logs.slice(-5000)}`);
}

let ipSeq = 1;
const nextIp = () => `10.95.${Math.floor(ipSeq / 250) % 250}.${(ipSeq++ % 250) + 1}`;

function hasAuthCookie(res) {
  const cookies = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  return cookies.some(
    (c) => /(?:^|\s)(pb_owner|pb_staff)=[^;\s]+/.test(c) && !/Max-Age=0/i.test(c),
  );
}

// Ensure dist/ is built before running standalone `npm run test:prod`
if (!existsSync(join(root, 'dist', 'index.html'))) {
  runSync(process.execPath, [join(root, 'tools', 'build.mjs')]);
}

after(() => {
  restoreDevVars();
});

describe('production owner credential security & upgrade remediation', () => {
  test('upgrade migration 0008 purges pre-existing default admin/0000 and demo accounts while preserving real accounts', () => {
    runSync(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset', '--no-seed']);

    // Simulate an existing deployment created before 0008 (and before _schema_migrations):
    // 1. Default admin/0000 row from legacy 0007
    // 2. Demo staff cook/1111 row
    // 3. A real owner who already rotated their password to a unique CSPRNG salt + hash
    const customSalt = randomBytes(8).toString('hex');
    const customHash = createHash('sha256')
      .update(`${customSalt}:RealRotated#2026!`, 'utf8')
      .digest('hex');

    d1Query(
      [
        'DROP TABLE IF EXISTS _schema_migrations;',
        'DROP TABLE IF EXISTS _security_migrations;',
        'DROP TABLE IF EXISTS owner_credentials;',
        `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
         VALUES ('admin', 'Administrator', 'Admin', 'admin', 'admin',
                 'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793',
                 'a1b2c3d4e5f60708', 1, 0, 1730000000000, 1);`,
        `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
         VALUES ('s1', 'Cook A', 'Kitchen', 'cook', 'staff',
                 '380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d',
                 '9f2c41d1a7b3e650', 1, 0, 1730000000000, 1);`,
        `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
         VALUES ('real_owner', 'Wanjiku Owner', 'Admin', 'wanjiku', 'admin',
                 '${customHash}', '${customSalt}', 1, 0, 1730000000000, 2);`,
      ].join(' '),
    );

    const upgradeOut = runSync(process.execPath, [join(root, 'tools', 'db-local.mjs')]);
    assert.match(upgradeOut, /0003_reviews_attribution\.sql … already applied/);
    assert.match(upgradeOut, /0006_production_features\.sql … done/);
    assert.match(upgradeOut, /0008_remove_default_admin\.sql … done/);

    const remaining = d1Query('SELECT id, username, account_role FROM staff ORDER BY id;');
    assert.deepEqual(
      remaining,
      [{ id: 'real_owner', username: 'wanjiku', account_role: 'admin' }],
      '0008 must purge default admin/0000 and demo s1 while preserving rotated real_owner',
    );
  });

  test('missing-owner production configuration fails closed, rejects admin/0000, and cannot grant access', async () => {
    runSync(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset']);

    // Fresh production seed must have 0 accounts
    const initialStaff = d1Query('SELECT COUNT(*) AS n FROM staff;');
    assert.equal(Number(initialStaff[0]?.n ?? -1), 0, 'clean production seed must have 0 accounts');

    const { base, stop } = await startProdServer({
      // Even if someone mistakenly sets DEMO_MODE=true in production, it MUST be ignored!
      DEMO_MODE: 'true',
    });
    try {
      // 1. /api/health reports adminConfigured: false and NEVER mutates D1
      const healthRes = await fetch(`${base}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.environment, 'production');
      assert.equal(health.adminConfigured, false, 'unprovisioned production must report adminConfigured: false');

      const afterHealthStaff = d1Query('SELECT COUNT(*) AS n FROM staff;');
      assert.equal(
        Number(afterHealthStaff[0]?.n ?? -1),
        0,
        '/api/health must never auto-create a default admin row',
      );

      // 2. /api/auth/session reports signedIn: false, ownerConfigured: false
      const sessRes = await fetch(`${base}/api/auth/session`);
      assert.equal(sessRes.status, 200);
      const sess = await sessRes.json();
      assert.equal(sess.signedIn, false);
      assert.equal(sess.ownerConfigured, false);

      // 3. POST /api/auth/login rejects admin / 0000 and fails closed (503 owner_not_configured)
      const defaultLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'admin', password: '0000' }),
      });
      assert.equal(defaultLogin.status, 503, 'missing-owner login must fail closed with 503');
      assert.equal(hasAuthCookie(defaultLogin), false, 'must never issue session cookie on rejected login');
      const defaultJson = await defaultLogin.json();
      assert.equal(defaultJson.ok, false);
      assert.equal(defaultJson.code, 'owner_not_configured');

      // 4. Protected admin & staff endpoints reject anonymous and forged-cookie requests
      const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
      const fakeBody = b64url(
        JSON.stringify({
          k: 'owner',
          id: 'admin',
          name: 'Administrator',
          role: 'Admin',
          username: 'admin',
          accountRole: 'admin',
          fp: 'forged',
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      );
      const validHmacSig = createHmac('sha256', PROD_SECRET)
        .update(fakeBody)
        .digest('hex')
        .slice(0, 32);
      const forgedOwnerCookie = `pb_owner=${encodeURIComponent(`${fakeBody}.${validHmacSig}`)}`;

      for (const path of ['/api/admin/overview', '/api/admin/orders', '/api/admin/staff', '/api/staff/board']) {
        const anon = await fetch(`${base}${path}`);
        assert.equal(anon.status, 401, `${path} must reject unauthenticated access when owner is missing`);
        const forged = await fetch(`${base}${path}`, { headers: { cookie: forgedOwnerCookie } });
        assert.equal(forged.status, 401, `${path} must fail closed even with a signed token when owner is missing`);
      }

      // 5. Defense-in-depth: even if default/demo rows (both fixed-salt and random-salt '0000')
      // are manually inserted into D1 while ENVIRONMENT=production + DEMO_MODE=true, runtime STILL blocks them!
      const randSalt = randomBytes(8).toString('hex');
      const randZeroHash = createHash('sha256').update(`${randSalt}:0000`, 'utf8').digest('hex');
      d1Query(
        [
          `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
           VALUES ('admin', 'Administrator', 'Admin', 'admin', 'admin',
                   'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793',
                   'a1b2c3d4e5f60708', 1, 0, 1730000000000, 1);`,
          `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
           VALUES ('legacy_zero', 'Legacy Zero', 'Admin', 'legacy_zero', 'admin',
                   '${randZeroHash}', '${randSalt}', 1, 0, 1730000000000, 1);`,
          `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
           VALUES ('s1', 'Cook A', 'Kitchen', 'cook', 'staff',
                   '380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d',
                   '9f2c41d1a7b3e650', 1, 0, 1730000000000, 1);`,
        ].join(' '),
      );
      await new Promise((r) => setTimeout(r, 400));

      const healthWithLeakedDemo = await (await fetch(`${base}/api/health`)).json();
      assert.equal(
        healthWithLeakedDemo.adminConfigured,
        false,
        'default/demo rows in D1 must NOT count as a provisioned production owner',
      );

      for (const [u, p] of [
        ['admin', '0000'],
        ['legacy_zero', '0000'],
        ['cook', '1111'],
      ]) {
        const res = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: {
            origin: base,
            'cf-connecting-ip': nextIp(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ username: u, password: p }),
        });
        assert.ok(res.status >= 400, `production must reject ${u} / ${p} (got ${res.status})`);
        assert.equal(hasAuthCookie(res), false, `production must not issue cookie for ${u}`);
      }
    } finally {
      await stop();
    }
  });

  test('deliberately provisioned owner logs in while admin/0000 stays rejected, and production CSP/CSRF/rotation hold', async () => {
    runSync(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset']);

    // Weak/default provisioning attempts must be rejected by tools/provision-owner.mjs
    for (const [badUser, badPw] of [
      ['admin', '0000'],
      ['pb_owner', '00000000'],
      ['pb_owner', 'short'],
      ['owner', 'StrongPass#2026!'],
    ]) {
      const bad = spawnSync(
        process.execPath,
        [join(root, 'tools', 'provision-owner.mjs'), '--username', badUser, '--password', badPw],
        { cwd: root, encoding: 'utf8' },
      );
      assert.notEqual(bad.status, 0, `provision-owner must reject ${badUser} / ${badPw}`);
    }

    // Deliberately provision a real owner account
    const ownerUser = 'pb_owner';
    const ownerPass = 'Nairobi-Sausage#2026!';
    runSync(process.execPath, [
      join(root, 'tools', 'provision-owner.mjs'),
      '--username',
      ownerUser,
      '--password',
      ownerPass,
      '--name',
      'Nairobi Owner',
    ]);

    const { base, stop } = await startProdServer();
    try {
      // Public & private route checks, CSP, and clean bootstrap
      const bootstrapRes = await fetch(`${base}/api/bootstrap`);
      assert.equal(bootstrapRes.status, 200);
      const bootstrap = await bootstrapRes.json();
      assert.equal(bootstrap.ok, true);
      assert.equal(bootstrap.demoMode, undefined);
      assert.equal(bootstrap.reviews, undefined);
      assert.equal(bootstrap.campaign, undefined);
      assert.equal(bootstrap.marketing, undefined);

      for (const route of [
        '/',
        '/order',
        '/product/classic',
        '/about',
        '/faq',
        '/contact',
        '/checkout',
        '/track/PB-1042',
        '/staff',
        '/admin',
      ]) {
        const res = await fetch(`${base}${route}`);
        assert.equal(res.status, 200, `${route} must return 200 in production`);
        const csp = res.headers.get('content-security-policy') ?? '';
        assert.ok(
          csp.includes("script-src 'self'") &&
            csp.includes("frame-src 'none'") &&
            csp.includes("frame-ancestors 'none'"),
          `${route} must serve strict self CSP in production`,
        );
        const html = await res.text();
        assert.doesNotMatch(
          html,
          /Pitch preview|Reset demo|Example order|Approve M-Pesa \(Demo\)|demoBar/i,
          `${route} leaked demo UI`,
        );
      }

      for (const removedRoute of [
        '/pork-sausages-nairobi',
        '/cheese-sausages-kenya',
        '/choma-packs-nairobi',
        '/merchant-feed.xml',
      ]) {
        const res = await fetch(`${base}${removedRoute}`);
        assert.equal(res.status, 404, `${removedRoute} must 404`);
      }

      for (const removedApi of [
        '/api/demo/reset',
        '/api/orders/PB-1042/approve',
        '/api/admin/login',
        '/api/admin/pin',
        '/api/staff/login',
      ]) {
        const res = await fetch(`${base}${removedApi}`, {
          method: 'POST',
          headers: { origin: base, 'content-type': 'application/json' },
          body: '{}',
        });
        assert.equal(res.status, 404, `${removedApi} must return 404`);
      }

      // Strict exact-origin enforcement in production
      for (const disallowedOrigin of [
        'http://localhost:5173',
        'https://8788-sandbox.e2b.app',
        'https://evil.example',
      ]) {
        const crossSite = await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: {
            origin: disallowedOrigin,
            'cf-connecting-ip': nextIp(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ username: ownerUser, password: ownerPass }),
        });
        assert.equal(crossSite.status, 403, `production must reject origin ${disallowedOrigin}`);
      }

      // Health now reports adminConfigured: true
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.adminConfigured, true);

      // Default admin / 0000 MUST still be rejected on a provisioned production system!
      const defaultAttempt = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'admin', password: '0000' }),
      });
      assert.equal(defaultAttempt.status, 400, 'POST /api/auth/login must reject admin / 0000');
      assert.equal(hasAuthCookie(defaultAttempt), false);

      // Deliberately provisioned owner authenticates cleanly
      const ownerLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: ownerUser, password: ownerPass }),
      });
      assert.equal(ownerLogin.status, 200, 'provisioned owner must sign in');
      const ownerLoginJson = await ownerLogin.json();
      assert.equal(ownerLoginJson.role, 'admin');
      assert.equal(ownerLoginJson.user.username, ownerUser);
      const ownerAccountId = ownerLoginJson.user.id;

      const rawCookie = ownerLogin.headers.get('set-cookie') ?? '';
      assert.match(rawCookie, /HttpOnly/i);
      assert.match(rawCookie, /SameSite=Strict/i);
      const ownerSessionCookie =
        (ownerLogin.headers.getSetCookie?.() ?? [rawCookie])[0]?.split(';')[0] ?? '';

      // Clean production seed has 0 orders and owner can access /api/admin/orders
      const prodOrders = await fetch(`${base}/api/admin/orders`, {
        headers: { cookie: ownerSessionCookie },
      });
      assert.equal(prodOrders.status, 200);
      const prodOrdersJson = await prodOrders.json();
      assert.equal((prodOrdersJson.orders ?? []).length, 0, 'production seed starts with 0 orders');

      // Rotating owner password to weak/default '0000' in production MUST be rejected (400)
      const weakRotate = await fetch(`${base}/api/admin/staff/${ownerAccountId}`, {
        method: 'PUT',
        headers: {
          origin: base,
          cookie: ownerSessionCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: '0000' }),
      });
      assert.equal(weakRotate.status, 400, 'rotating admin password to 0000 in production must fail');

      // Rotating owner password to a new strong secret succeeds and revokes prior cookies immediately
      const rotatedPassword = 'Kilimani-Grill#9482!';
      const rotateRes = await fetch(`${base}/api/admin/staff/${ownerAccountId}`, {
        method: 'PUT',
        headers: {
          origin: base,
          cookie: ownerSessionCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password: rotatedPassword }),
      });
      assert.equal(rotateRes.status, 200, 'strong admin password rotation must succeed');

      const staleCookieCheck = await fetch(`${base}/api/admin/orders`, {
        headers: { cookie: ownerSessionCookie },
      });
      assert.equal(
        staleCookieCheck.status,
        401,
        'rotating admin password must immediately invalidate prior session cookies',
      );

      const oldPwLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: ownerUser, password: ownerPass }),
      });
      assert.equal(oldPwLogin.status, 400, 'rotated-out owner password must no longer work');

      const newPwLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: ownerUser, password: rotatedPassword }),
      });
      assert.equal(newPwLogin.status, 200, 'newly rotated strong owner password must authenticate');
    } finally {
      await stop();
    }
  });

  test('environment-secret owner provisioning (OWNER_USERNAME + OWNER_PASSWORD_HASH) authenticates on an empty staff table', async () => {
    runSync(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset']);

    const secretOut = runSync(process.execPath, [
      join(root, 'tools', 'provision-owner.mjs'),
      '--username',
      'env_owner',
      '--password',
      'Westlands-Pack#2026!',
      '--print-secret',
    ]);
    const parsedEnv = Object.fromEntries(
      secretOut
        .trim()
        .split('\n')
        .map((line) => {
          const i = line.indexOf('=');
          return [line.slice(0, i), line.slice(i + 1)];
        }),
    );
    assert.equal(parsedEnv.OWNER_USERNAME, 'env_owner');
    assert.match(parsedEnv.OWNER_PASSWORD_HASH ?? '', /^[0-9a-f]{16}:[0-9a-f]{64}$/);

    const { base, stop } = await startProdServer({
      OWNER_USERNAME: parsedEnv.OWNER_USERNAME,
      OWNER_PASSWORD_HASH: parsedEnv.OWNER_PASSWORD_HASH,
    });
    try {
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.adminConfigured, true);

      const badDefault = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'admin', password: '0000' }),
      });
      assert.equal(badDefault.status, 400);

      const envOwnerLogin = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ username: 'env_owner', password: 'Westlands-Pack#2026!' }),
      });
      assert.equal(envOwnerLogin.status, 200, 'OWNER_USERNAME + OWNER_PASSWORD_HASH must sign in');
      const json = await envOwnerLogin.json();
      assert.equal(json.role, 'admin');
    } finally {
      await stop();
    }
  });
});

/* ========================================================================== */
/* Payments without a provider: manual fallback, honest customer messaging,   */
/* origin checks for a configured production origin, and owner verification.   */
/* ========================================================================== */

describe('production with no payment provider configured', () => {
  test('unconfigured Paystack never promises a prompt, manual fallback works, and no order is stranded', async () => {
    runSync(process.execPath, [join(root, 'tools', 'db-local.mjs'), '--reset']);

    const ownerUser = 'mpesa_owner';
    const ownerPass = 'Westlands-Butchery#7731!';
    runSync(process.execPath, [
      join(root, 'tools', 'provision-owner.mjs'),
      '--username', ownerUser,
      '--password', ownerPass,
      '--name', 'M-Pesa Owner',
    ]);

    // No PAYSTACK_SECRET_KEY at all, and a real (future) production origin.
    const { base, stop } = await startProdServer({
      PAYSTACK_SECRET_KEY: '',
      SITE_URL: 'https://perfectbite254.com',
    });

    const post = (path, body, headers = {}) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          origin: base,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    try {
      /* 1. Health separates "owner has not configured it" from "broken build". */
      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.environment, 'production');
      assert.equal(health.ok, true, 'infrastructure is healthy: db reachable + session secret set');
      assert.equal(health.db, 'ok');
      assert.equal(health.adminConfigured, true);
      assert.equal(health.paystackLive, false);
      assert.equal(health.paystackMode, 'unconfigured');
      assert.equal(health.readiness.ready, false, 'owner configuration is incomplete');
      assert.equal(health.readiness.payments.state, 'awaiting');
      assert.equal(health.readiness.payments.customerCanPay, false);
      assert.equal(health.readiness.contact.configured, false);
      const issues = health.readiness.issues;
      assert.ok(
        issues.some((i) => i.key === 'payments.unconfigured' && i.kind === 'owner-config' && i.severity === 'blocking'),
        'missing payment configuration must be reported as owner-config, blocking',
      );
      assert.ok(issues.some((i) => i.key === 'contact.missing' && i.kind === 'owner-config'));
      assert.ok(!issues.some((i) => i.kind === 'deployment'), 'no deployment defect may be invented');

      /* 2. The storefront never promises an automatic prompt. */
      const boot = await (await fetch(`${base}/api/bootstrap`)).json();
      assert.equal(boot.paystackLive, false);
      assert.equal(boot.settings.manualPaymentEnabled, false);
      assert.equal(boot.settings.paymentState, 'awaiting');
      assert.equal(boot.settings.customerCanPay, false);
      assert.doesNotMatch(boot.pricing.paymentShort, /prompt/i);
      assert.doesNotMatch(boot.pricing.paymentSentence, /M-Pesa prompt/i);
      assert.doesNotMatch(boot.pricing.paymentPromise, /M-Pesa prompt/i);
      assert.match(boot.pricing.paymentShort, /after confirmation|when ready/i);
      assert.equal(boot.settings.whatsapp, '');
      assert.equal(boot.settings.whatsappLink, '');
      assert.equal(boot.settings.contactConfigured, false);

      /* 3. Sign in as the provisioned owner (default admin/0000 stays rejected). */
      const defaultLogin = await post('/api/auth/login', { username: 'admin', password: '0000' });
      assert.equal(defaultLogin.status, 400, 'admin/0000 must stay rejected in production');
      assert.equal(hasAuthCookie(defaultLogin), false);

      const ownerLogin = await post('/api/auth/login', { username: ownerUser, password: ownerPass });
      const ownerLoginText = await ownerLogin.text();
      assert.equal(ownerLogin.status, 200, `owner login failed: ${ownerLoginText}`);
      const ownerCookie = (ownerLogin.headers.getSetCookie?.() ?? [''])[0]?.split(';')[0] ?? '';
      assert.ok(ownerCookie.startsWith('pb_owner='), 'owner session cookie missing');

      /* 4. A real order that reaches "pack ready" with nothing configured. */
      const created = await post('/api/orders', {
        items: [{ id: 'classic', qty: 2 }],
        customer: {
          name: 'Akinyi Otieno',
          phone: '0722555666',
          area: 'Kilimani',
          street: 'Argwings Kodhek Rd',
          landmark: 'Opposite Yaya Centre',
        },
      });
      const createdText = await created.text();
      assert.equal(created.status, 200, `order creation failed: ${createdText}`);
      const order = JSON.parse(createdText).order;
      const { id, trackingToken } = order;

      for (const to of [1, 2]) {
        const moved = await fetch(`${base}/api/admin/orders/${id}/status`, {
          method: 'POST',
          headers: {
            origin: base,
            cookie: ownerCookie,
            'cf-connecting-ip': nextIp(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ status: to }),
        });
        assert.equal(moved.status, 200, `owner could not move the order to ${to}: ${await moved.text()}`);
      }

      /* 5. Asking for a prompt is refused with an honest, actionable message. */
      const pay = await fetch(`${base}/api/orders/${id}/pay?t=${trackingToken}`, {
        method: 'POST',
        headers: { origin: base, 'cf-connecting-ip': nextIp(), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(pay.status, 409, 'an unconfigured provider must not pretend to send a prompt');
      const payJson = await pay.json();
      assert.equal(payJson.ok, false);
      assert.equal(payJson.code, 'payments_not_configured');
      assert.doesNotMatch(payJson.error, /we (will|'ll) send|send you an? M-Pesa prompt|check your phone/i);
      assert.match(payJson.error, /call you|Lipa na M-Pesa|payment details/i);

      /* 5b. The legacy "resend prompt" endpoint refuses too — it must never
                answer "prompt sent" or count a prompt that was not sent. */
      const prompt = await fetch(`${base}/api/orders/${id}/prompt?t=${trackingToken}`, {
        method: 'POST',
        headers: { origin: base, 'cf-connecting-ip': nextIp(), 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(prompt.status, 409, 'an unconfigured provider must not report a sent prompt');
      const promptJson = await prompt.json();
      assert.equal(promptJson.code, 'payments_not_configured');
      assert.match(promptJson.error, /No prompt was sent/);
      assert.equal(
        (await (await fetch(`${base}/api/orders/${id}?t=${trackingToken}`)).json()).order.promptsSent,
        0,
        'a refused prompt must not be counted',
      );

      const verify = await fetch(`${base}/api/orders/${id}/pay/verify?t=${trackingToken}`, {
        method: 'POST',
        headers: { origin: base, 'cf-connecting-ip': nextIp(), 'content-type': 'application/json' },
        body: JSON.stringify({ reference: 'PSK-NOPE-1' }),
      });
      assert.equal(verify.status, 409);
      assert.equal((await verify.json()).code, 'payments_not_configured');

      /* 6. The tracker tells the customer the truth and keeps a route to pay. */
      const tracked = await (await fetch(`${base}/api/orders/${id}?t=${trackingToken}`)).json();
      assert.equal(tracked.payment.state, 'awaiting');
      assert.equal(tracked.payment.stkLive, false);
      assert.equal(tracked.payment.customerCanPay, false);
      assert.equal(tracked.payment.customerCanClaim, true, 'a customer must still be able to prove they paid');
      assert.equal(tracked.contact.configured, false);
      assert.equal(tracked.contact.helpLink, '');
      assert.equal(tracked.order.status, 2);

      const code = 'MK' + String(Date.now()).slice(-8);
      const claim = await post(`/api/orders/${id}/claim-receipt?t=${trackingToken}`, { receipt: code });
      const claimText = await claim.text();
      assert.equal(claim.status, 200, `claim failed: ${claimText}`);
      const claimJson = JSON.parse(claimText);
      assert.equal(claimJson.claimedReceipt, code.toUpperCase());
      assert.equal(claimJson.status, 2, 'a customer claim must never mark an order paid');

      /* 7. Staff cannot confirm payment until the owner switches receipt entry on. */
      const staffCreate = await fetch(`${base}/api/admin/staff`, {
        method: 'POST',
        headers: {
          origin: base,
          cookie: ownerCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Order Desk', username: 'desk_clerk', password: '4477', accountRole: 'staff' }),
      });
      assert.equal(staffCreate.status, 200, `staff creation failed: ${await staffCreate.text()}`);

      const staffLogin = await post('/api/auth/login', { username: 'desk_clerk', password: '4477' });
      const staffLoginText = await staffLogin.text();
      assert.equal(staffLogin.status, 200, `staff login failed: ${staffLoginText}`);
      const staffCookie = (staffLogin.headers.getSetCookie?.() ?? [''])[0]?.split(';')[0] ?? '';

      const blockedReceipt = await fetch(`${base}/api/staff/orders/${id}/receipt`, {
        method: 'POST',
        headers: {
          origin: base,
          cookie: staffCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ receipt: code }),
      });
      assert.equal(blockedReceipt.status, 403, 'staff receipt entry must stay off until the owner enables it');

      const staffBoard = await (await fetch(`${base}/api/staff/board`, { headers: { cookie: staffCookie } })).json();
      assert.equal(staffBoard.payments.receiptEntryEnabled, false);
      assert.equal(staffBoard.payments.manualDetailsConfigured, false);
      assert.equal(staffBoard.manualMpesaConfigured, false);

      /* 8. Publishing a Lipa na M-Pesa option unblocks customers immediately. */
      const publish = await fetch(`${base}/api/admin/settings`, {
        method: 'PUT',
        headers: {
          origin: base,
          cookie: ownerCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ mpesaPochi: '0712345678', mpesaTill: '5432100' }),
      });
      const publishText = await publish.text();
      assert.equal(publish.status, 200, `publishing M-Pesa details failed: ${publishText}`);
      const publishJson = JSON.parse(publishText);
      assert.equal(publishJson.readiness.payments.state, 'manual');
      assert.equal(publishJson.readiness.payments.customerCanPay, true);

      const boot2 = await (await fetch(`${base}/api/bootstrap`)).json();
      assert.equal(boot2.settings.paymentState, 'manual');
      assert.equal(boot2.settings.manualPaymentEnabled, true);
      assert.equal(boot2.settings.customerCanPay, true);
      assert.equal(boot2.settings.mpesaPochi, '0712345678');
      assert.doesNotMatch(boot2.pricing.paymentShort, /prompt/i);
      assert.match(boot2.pricing.paymentSentence, /Lipa na M-Pesa/);
      assert.match(boot2.pricing.paymentSentence, /0712345678|5432100/);

      const tracked2 = await (await fetch(`${base}/api/orders/${id}?t=${trackingToken}`)).json();
      assert.equal(tracked2.payment.state, 'manual');
      assert.equal(tracked2.payment.manualDetailsConfigured, true);
      assert.equal(tracked2.mpesa.pochi, '0712345678');

      const health2 = await (await fetch(`${base}/api/health`)).json();
      assert.ok(
        !health2.readiness.issues.some((i) => i.key === 'payments.unconfigured'),
        'publishing M-Pesa details clears the blocking payment issue',
      );
      assert.equal(health2.readiness.ready, false, 'contact is still missing, so the shop is not ready');

      /* 9. Owner verification is what marks the order paid — never the claim. */
      const ownerReceipt = await fetch(`${base}/api/admin/orders/${id}/receipt`, {
        method: 'POST',
        headers: {
          origin: base,
          cookie: ownerCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ receipt: code }),
      });
      assert.equal(ownerReceipt.status, 200, `owner verification failed: ${await ownerReceipt.text()}`);
      const paid = await (await fetch(`${base}/api/orders/${id}?t=${trackingToken}`)).json();
      assert.equal(paid.order.paid, true);
      assert.equal(paid.order.status, 3);
      assert.equal(paid.order.receipt, code.toUpperCase());

      // Replaying the same receipt on another order must fail (globally unique).
      const other = await post('/api/orders', {
        items: [{ id: 'chilli', qty: 1 }],
        customer: {
          name: 'Brian Kiprop',
          phone: '0733444555',
          area: 'Westlands',
          street: 'Ring Road',
          landmark: 'Near the mall',
        },
      });
      const otherId = (await other.json()).order.id;
      for (const to of [1, 2]) {
        await fetch(`${base}/api/admin/orders/${otherId}/status`, {
          method: 'POST',
          headers: {
            origin: base,
            cookie: ownerCookie,
            'cf-connecting-ip': nextIp(),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ status: to }),
        });
      }
      const replay = await fetch(`${base}/api/admin/orders/${otherId}/receipt`, {
        method: 'POST',
        headers: {
          origin: base,
          cookie: ownerCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ receipt: code }),
      });
      assert.equal(replay.status, 409, 'a receipt code must never pay two orders');

      /* 10. A support contact clears the last blocking issue. */
      const contactSave = await fetch(`${base}/api/admin/settings`, {
        method: 'PUT',
        headers: {
          origin: base,
          cookie: ownerCookie,
          'cf-connecting-ip': nextIp(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ whatsapp: '+254 712 345 678', phone: '0700111222' }),
      });
      const contactText = await contactSave.text();
      assert.equal(contactSave.status, 200, `contact save failed: ${contactText}`);
      const health3 = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health3.readiness.ready, true, 'payments + contact configured ⇒ ready');
      assert.deepEqual(health3.readiness.blocking, []);
      assert.equal(health3.readiness.contact.configured, true);
      assert.ok(!JSON.stringify(health3.readiness).includes('0712345678'), 'health must not publish phone numbers');

      const boot3 = await (await fetch(`${base}/api/bootstrap`)).json();
      assert.equal(boot3.settings.whatsapp, '0712345678');
      assert.equal(boot3.settings.whatsappLink, 'https://wa.me/254712345678');
      assert.equal(boot3.settings.phoneLink, 'tel:+254700111222');
      assert.equal(boot3.settings.helpPhone, '0700111222');
      assert.equal(boot3.settings.contactConfigured, true);

      /* 11. Origin/CSRF: the configured production origin is allowed, others are not. */
      const orderBody = JSON.stringify({
        items: [{ id: 'classic', qty: 1 }],
        customer: {
          name: 'Grace Wanjiru',
          phone: '0711222333',
          area: 'Lavington',
          street: 'James Gichuru Rd',
          landmark: 'Blue gate',
        },
      });
      for (const [origin, expected, why] of [
        ['https://perfectbite254.com', 200, 'the configured production origin must be accepted'],
        ['https://perfectbite.co.ke', 403, 'an unowned origin must stay rejected'],
        ['https://evil.example', 403, 'a foreign origin must stay rejected'],
        ['http://localhost:5173', 403, 'a local dev origin must stay rejected in production'],
        ['null', 403, 'an opaque origin must stay rejected'],
      ]) {
        const res = await fetch(`${base}/api/orders`, {
          method: 'POST',
          headers: {
            origin,
            'cf-connecting-ip': nextIp(),
            'content-type': 'application/json',
          },
          body: orderBody,
        });
        assert.equal(res.status, expected, `${origin}: ${why} (got ${res.status} ${await res.text()})`);
      }

      // Same-origin requests (no Origin header at all, or the request origin) still work.
      const sameOrigin = await fetch(`${base}/api/orders`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': nextIp(), 'content-type': 'application/json' },
        body: orderBody,
      });
      assert.equal(sameOrigin.status, 200, 'requests without an Origin header must keep working');
    } finally {
      await stop();
    }
  });
});
