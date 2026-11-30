#!/usr/bin/env node
/**
 * Securely provision or rotate an owner (administrator) account without
 * storing plaintext passwords or default hashes in SQL migrations.
 *
 * Examples:
 *   # Provision owner in local D1 (.wrangler):
 *   node tools/provision-owner.mjs --username pb_owner --password "<strong-password>"
 *
 *   # Provision owner in remote production Cloudflare D1:
 *   OWNER_PASSWORD="<strong-password>" node tools/provision-owner.mjs \
 *     --username pb_owner --remote --env production
 *
 *   # Print OWNER_USERNAME + OWNER_PASSWORD_HASH for Cloudflare Pages secrets:
 *   OWNER_PASSWORD="<strong-password>" node tools/provision-owner.mjs \
 *     --username pb_owner --print-secret
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

const WEAK_ADMIN_PASSWORDS = new Set([
  '0000',
  '00000000',
  '1111',
  '11111111',
  '1234',
  '12345678',
  '2540',
  'admin',
  'admin123',
  'administrator',
  'password',
  'password123',
  'perfectbite',
  'qwertyui',
]);

function parseArgs(argv) {
  const out = {
    username: process.env.OWNER_USERNAME ?? '',
    password: process.env.OWNER_PASSWORD ?? '',
    name: 'Administrator',
    env: '',
    db: '',
    remote: false,
    printSecret: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--username' && argv[i + 1]) {
      out.username = argv[++i];
    } else if (a.startsWith('--username=')) {
      out.username = a.slice('--username='.length);
    } else if (a === '--password' && argv[i + 1]) {
      out.password = argv[++i];
    } else if (a.startsWith('--password=')) {
      out.password = a.slice('--password='.length);
    } else if (a === '--name' && argv[i + 1]) {
      out.name = argv[++i];
    } else if (a.startsWith('--name=')) {
      out.name = a.slice('--name='.length);
    } else if (a === '--env' && argv[i + 1]) {
      out.env = argv[++i];
    } else if (a.startsWith('--env=')) {
      out.env = a.slice('--env='.length);
    } else if (a === '--db' && argv[i + 1]) {
      out.db = argv[++i];
    } else if (a.startsWith('--db=')) {
      out.db = a.slice('--db='.length);
    } else if (a === '--remote') {
      out.remote = true;
    } else if (a === '--local') {
      out.remote = false;
    } else if (a === '--print-secret') {
      out.printSecret = true;
    }
  }
  return out;
}

function validate(usernameRaw, passwordRaw) {
  const username = String(usernameRaw ?? '').trim().toLowerCase();
  const password = String(passwordRaw ?? '');
  if (!username || !/^[a-z0-9_.-]{3,32}$/i.test(username)) {
    throw new Error('Username must be 3 to 32 letters, numbers, dots, dashes or underscores.');
  }
  if (username === 'owner') {
    throw new Error('Username "owner" is reserved. Choose a dedicated username.');
  }
  if (!password || !/^\S{8,64}$/.test(password)) {
    throw new Error('Administrator password must be 8 to 64 characters with no spaces.');
  }
  if (WEAK_ADMIN_PASSWORDS.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    throw new Error('Choose a stronger, non-default administrator password.');
  }
  return { username, password };
}

function sqlLiteral(val) {
  return `'${String(val).replace(/'/g, "''")}'`;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const { username, password } = validate(opts.username, opts.password);
  const displayName = String(opts.name ?? 'Administrator').trim().slice(0, 60) || 'Administrator';

  const salt = randomBytes(8).toString('hex');
  const hash = createHash('sha256').update(`${salt}:${password}`, 'utf8').digest('hex');

  if (opts.printSecret) {
    console.log(`OWNER_USERNAME=${username}`);
    console.log(`OWNER_PASSWORD_HASH=${salt}:${hash}`);
    process.exit(0);
  }

  if (!existsSync(wrangler)) {
    throw new Error('Missing local dependencies (`wrangler` not found). Run `npm install` first.');
  }

  const dbName =
    opts.db ||
    (opts.env === 'production'
      ? 'perfectbite-prod'
      : opts.env === 'preview'
        ? 'perfectbite-preview'
        : 'perfectbite');

  const id = `owner_${randomBytes(4).toString('hex')}`;
  const now = Date.now();
  const sql = [
    // Purge any residual known default/demo admin hash first.
    `DELETE FROM staff WHERE lower(pin_hash) = 'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793' OR lower(pin_salt) = 'a1b2c3d4e5f60708';`,
    `UPDATE staff SET name = ${sqlLiteral(displayName)}, role = 'Admin', username = ${sqlLiteral(username)}, account_role = 'admin', pin_hash = ${sqlLiteral(hash)}, pin_salt = ${sqlLiteral(salt)}, active = 1, revoked = 0, session_epoch = COALESCE(session_epoch, 0) + 1 WHERE lower(username) = ${sqlLiteral(username)};`,
    `INSERT INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch) SELECT ${sqlLiteral(id)}, ${sqlLiteral(displayName)}, 'Admin', ${sqlLiteral(username)}, 'admin', ${sqlLiteral(hash)}, ${sqlLiteral(salt)}, 1, 0, ${now}, 1 WHERE NOT EXISTS (SELECT 1 FROM staff WHERE lower(username) = ${sqlLiteral(username)});`,
  ].join(' ');

  const cmdArgs = ['d1', 'execute', dbName, opts.remote ? '--remote' : '--local'];
  if (opts.env) cmdArgs.push('--env', opts.env);
  cmdArgs.push(`--command=${sql}`);

  execFileSync(wrangler, cmdArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  console.log(
    `✓ Provisioned administrator "${username}" in ${opts.remote ? 'remote' : 'local'} D1 (${dbName}).`,
  );
} catch (err) {
  console.error(`✗ Owner provisioning failed: ${err?.message ?? err}`);
  process.exit(1);
}
