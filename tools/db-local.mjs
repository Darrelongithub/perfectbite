#!/usr/bin/env node
/**
 * Apply schema migrations + production catalogue seed to the local D1
 * SQLite store that `wrangler pages dev` uses. Tracks applied migrations
 * in `_schema_migrations` so repeated runs without `--reset` are idempotent,
 * and ensures `.dev.vars` has a random `SESSION_SECRET` for local dev.
 *
 * Flags:
 *   --reset     Drop all tables first and apply migrations from scratch.
 *   --no-seed   Apply schema migrations only (skip catalogue/areas seed).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', '.bin', 'wrangler');

const args = new Set(process.argv.slice(2));
const reset = args.has('--reset');
const skipSeed = args.has('--no-seed');
const demo = args.has('--demo');

const DROP_SQL = [
  'DROP TRIGGER IF EXISTS orders_coupon_limit',
  'DROP TABLE IF EXISTS _schema_migrations',
  'DROP TABLE IF EXISTS owner_credentials',
  'DROP TABLE IF EXISTS reviews',
  'DROP TABLE IF EXISTS order_items',
  'DROP TABLE IF EXISTS orders',
  'DROP TABLE IF EXISTS audit_log',
  'DROP TABLE IF EXISTS leads',
  'DROP TABLE IF EXISTS rate_limits',
  'DROP TABLE IF EXISTS media',
  'DROP TABLE IF EXISTS coupons_v2',
  'DROP TABLE IF EXISTS coupons',
  'DROP TABLE IF EXISTS staff',
  'DROP TABLE IF EXISTS areas',
  'DROP TABLE IF EXISTS meats',
  'DROP TABLE IF EXISTS products',
  'DROP TABLE IF EXISTS settings',
  'DROP TABLE IF EXISTS counters',
].join('; ');

function runFile(file) {
  execFileSync(wrangler, ['d1', 'execute', 'perfectbite', '--local', `--file=${file}`], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runCommand(sql) {
  return execFileSync(
    wrangler,
    ['d1', 'execute', 'perfectbite', '--local', '--json', `--command=${sql}`],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

function ensureDevVars() {
  const devVarsPath = join(root, '.dev.vars');
  if (!existsSync(devVarsPath)) {
    const secret = randomBytes(32).toString('hex');
    writeFileSync(
      devVarsPath,
      [
        '# Auto-generated local development secrets (gitignored).',
        `SESSION_SECRET=${secret}`,
        '',
      ].join('\n'),
    );
    console.log('· created .dev.vars with random SESSION_SECRET');
    return;
  }
  const existing = readFileSync(devVarsPath, 'utf8');
  if (!/^\s*SESSION_SECRET\s*=\s*\S{16,}/m.test(existing)) {
    const secret = randomBytes(32).toString('hex');
    const updated = `${existing.replace(/^\s*SESSION_SECRET\s*=.*$/gm, '').trimEnd()}\nSESSION_SECRET=${secret}\n`;
    writeFileSync(devVarsPath, updated);
    console.log('· populated SESSION_SECRET in .dev.vars');
  }
}

ensureDevVars();

if (reset) {
  runCommand(DROP_SQL);
  console.log('· dropped existing tables');
}

runCommand(
  'CREATE TABLE IF NOT EXISTS _schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
);

const appliedOut = JSON.parse(runCommand('SELECT name FROM _schema_migrations'));
const applied = new Set((appliedOut?.[0]?.results ?? []).map((r) => r.name));

const migDir = join(root, 'migrations');
const schemaFiles = readdirSync(migDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

for (const f of schemaFiles) {
  if (applied.has(f)) {
    console.log(`· migrations/${f} … already applied`);
    continue;
  }
  process.stdout.write(`· migrations/${f} … `);
  runFile(join(migDir, f));
  const safeName = f.replace(/'/g, "''");
  runCommand(
    `INSERT OR IGNORE INTO _schema_migrations (name, applied_at) VALUES ('${safeName}', ${Date.now()})`,
  );
  console.log('done');
}

if (!skipSeed) {
  const seedRel = demo ? 'migrations/seeds/0002_demo_seed.sql' : 'migrations/seeds/0002_prod_seed.sql';
  process.stdout.write(`· ${seedRel} … `);
  runFile(join(root, seedRel));
  console.log('done');
}

const parsed = JSON.parse(
  runCommand(
    'SELECT (SELECT COUNT(*) FROM products) AS products, ' +
      '(SELECT COUNT(*) FROM areas) AS areas, ' +
      '(SELECT COUNT(*) FROM orders) AS orders, ' +
      '(SELECT COUNT(*) FROM reviews) AS reviews, ' +
      '(SELECT COUNT(*) FROM settings) AS settings;',
  ),
);
const counts = parsed?.[0]?.results?.[0] ?? {};
console.log(
  `· local D1 ready → ${counts.products} products, ${counts.areas} areas, ` +
    `${counts.orders} orders, ${counts.reviews} reviews, ${counts.settings} settings`,
);
