#!/usr/bin/env node
/**
 * Local D1 bootstrap: apply migrations/0001_init.sql then a seed against the
 * local Wrangler D1 database, so `npm run dev` and `npm test` always start from
 * a known-good state.
 *
 *   node tools/db-local.mjs            # demo seed (default, pitch preview)
 *   node tools/db-local.mjs --prod     # production seed, no sample orders
 *   node tools/db-local.mjs --reset    # wipe and rebuild from scratch
 *
 * The local D1 lives under .wrangler/state/v3/d1 — created automatically.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const prod = args.includes('--prod');
const reset = args.includes('--reset');
const seed = prod ? '0002_prod_seed.sql' : '0002_demo_seed.sql';
const state = join(root, '.wrangler', 'state');

const wrangler = join(root, 'node_modules', '.bin', 'wrangler');

/* A drop-and-recreate reset keeps the sqlite file handle valid, so a running
   `wrangler pages dev` does not end up pointing at a deleted database. */
if (reset) {
  const dir = mkdtempSync(join(tmpdir(), 'pb-reset-'));
  const file = join(dir, 'drop.sql');
  writeFileSync(
    file,
    [
      'DROP TABLE IF EXISTS reviews;',
      'DROP TABLE IF EXISTS order_items;',
      'DROP TABLE IF EXISTS orders;',
      'DROP TABLE IF EXISTS audit_log;',
      'DROP TABLE IF EXISTS rate_limits;',
      'DROP TABLE IF EXISTS leads;',
      'DROP TABLE IF EXISTS coupons;',
      'DROP TABLE IF EXISTS staff;',
      'DROP TABLE IF EXISTS areas;',
      'DROP TABLE IF EXISTS meats;',
      'DROP TABLE IF EXISTS products;',
      'DROP TABLE IF EXISTS settings;',
      'DROP TABLE IF EXISTS media;',
      'DROP TABLE IF EXISTS counters;',
      'DROP TABLE IF EXISTS d1_migrations;',
      ''
    ].join('\n')
  );
  try {
    execFileSync(wrangler, ['d1', 'execute', 'perfectbite', '--local', `--file=${file}`], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    console.log('· dropped existing tables');
  } catch {
    console.log('· no existing local database (fresh start)');
  }
  if (!existsSync(state)) console.log('· .wrangler/state will be created on first apply');
}
const run = (file, label) => {
  process.stdout.write(`· ${label} … `);
  execFileSync(wrangler, ['d1', 'execute', 'perfectbite', '--local', `--file=${file}`], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8'
  });
  console.log('done');
};

/**
 * Apply every schema migration in filename order, then the seed. Numbered
 * migrations are additive (`0003` only ALTERs and CREATEs), so replaying them
 * is safe and a developer never has to remember which ones are new.
 */
const schemaFiles = readdirSync(join(root, 'migrations'))
  .filter(f => /^\d{4}_.*\.sql$/.test(f))
  .sort()
  .map(f => [join(root, 'migrations', f), `migrations/${f}`]);

const seedFile = join(root, 'migrations', 'seeds', seed);

for (const [file, label] of [...schemaFiles, [seedFile, `migrations/seeds/${seed}`]]) {
  if (!existsSync(file)) {
    console.error(`missing ${file}`);
    process.exit(1);
  }
  run(file, label);
}

// A quick sanity read-back so a broken seed fails here, not in the browser.
const out = execFileSync(
  wrangler,
  ['d1', 'execute', 'perfectbite', '--local', '--json', '--command',
   'SELECT (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM areas) AS areas, (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM settings) AS settings, (SELECT COUNT(*) FROM reviews) AS reviews'],
  { cwd: root, encoding: 'utf8' }
);
try {
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  const row = parsed[0]?.results?.[0] ?? {};
  console.log(`· local D1 ready → ${row.products} products, ${row.areas} areas, ${row.orders} orders, ${row.reviews} reviews, ${row.settings} settings`);
  if (!row.products || !row.areas) {
    console.error('seed did not load expected rows');
    process.exit(1);
  }
  if (prod && row.orders > 0) {
    console.error('production seed should not contain sample orders');
    process.exit(1);
  }
} catch (e) {
  console.error('could not read back local D1:', out.slice(0, 400));
  process.exit(1);
}
