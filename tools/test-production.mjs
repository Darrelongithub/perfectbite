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
