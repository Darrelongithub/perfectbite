#!/usr/bin/env node
/**
 * Apply schema migrations + catalogue seed to the local D1 SQLite store that
 * `wrangler pages dev` uses.
 *
 * Safe and fast across every local database state:
 *   • Fresh checkout (empty `.wrangler/state/v3/d1`)
 *   • Repeated `npm run dev` / `npm run db:local` runs (`_schema_migrations`)
 *   • Databases migrated via `wrangler d1 migrations apply` (`d1_migrations`)
 *   • Pre-existing / partially-migrated local D1 databases created before
 *     `_schema_migrations` existed (single-query `sqlite_master` +
 *     `pragma_table_info` introspection so existing `ALTER TABLE … ADD COLUMN`
 *     columns never fail with `SQLITE_ERROR: duplicate column name`).
 *
 * Flags:
 *   --reset     Drop all tables first and apply migrations from scratch.
 *   --demo      Seed pitch/demo dataset (`0002_demo_seed.sql`) instead of clean prod seed.
 *   --no-seed   Apply schema migrations only (skip catalogue/areas seed).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

if (!existsSync(wrangler)) {
  console.error('✗ Missing local dependencies (`wrangler` not found). Run `npm install` first.');
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const reset = args.has('--reset');
const skipSeed = args.has('--no-seed');
const demo = args.has('--demo');

const DROP_SQL = [
  'DROP TRIGGER IF EXISTS orders_coupon_limit',
  'DROP TABLE IF EXISTS _security_migrations',
  'DROP TABLE IF EXISTS _schema_migrations',
  'DROP TABLE IF EXISTS d1_migrations',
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

function formatExecError(err, context) {
  const stderr = typeof err?.stderr === 'string'
    ? err.stderr
    : Buffer.isBuffer(err?.stderr)
      ? err.stderr.toString('utf8')
      : '';
  const stdout = typeof err?.stdout === 'string'
    ? err.stdout
    : Buffer.isBuffer(err?.stdout)
      ? err.stdout.toString('utf8')
      : '';
  const detail = (stderr || stdout || err?.message || String(err)).trim();
  return new Error(`D1 execution failed (${context}):\n${detail}`);
}

function runFile(file) {
  try {
    execFileSync(wrangler, ['d1', 'execute', 'perfectbite', '--local', `--file=${file}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw formatExecError(err, file);
  }
}

function queryRows(sql) {
  let raw;
  try {
    raw = execFileSync(
      wrangler,
      ['d1', 'execute', 'perfectbite', '--local', '--json', `--command=${sql}`],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    throw formatExecError(err, sql);
  }
  const parsed = JSON.parse(raw);
  return parsed?.[0]?.results ?? [];
}

/**
 * Introspect all user tables, triggers, and columns in a SINGLE D1 query using
 * SQLite's `pragma_table_info()` table-valued function.
 */
function inspectSchema() {
  const rows = queryRows(
    `SELECT m.type AS obj_type, m.name AS obj_name, p.name AS col_name
       FROM sqlite_master m
       LEFT JOIN pragma_table_info(m.name) p ON m.type = 'table'
      WHERE m.type IN ('table', 'trigger')
        AND m.name NOT LIKE 'sqlite_%'
        AND m.name NOT LIKE '_cf_%';`,
  );

  const tables = new Set();
  const triggers = new Set();
  const columns = new Map();

  for (const r of rows) {
    const type = String(r.obj_type ?? '');
    const name = String(r.obj_name ?? '');
    if (!name) continue;
    if (type === 'trigger') {
      triggers.add(name);
      continue;
    }
    if (type === 'table') {
      tables.add(name);
      const lower = name.toLowerCase();
      if (!columns.has(lower)) columns.set(lower, new Set());
      if (r.col_name) columns.get(lower).add(String(r.col_name).toLowerCase());
    }
  }

  const hasTable = (t) => tables.has(t);
  const hasTrigger = (tr) => triggers.has(tr);
  const hasCols = (t, list) => {
    const set = columns.get(t.toLowerCase());
    if (!set) return false;
    return list.every((c) => set.has(c.toLowerCase()));
  };
  const hasCol = (t, c) => Boolean(columns.get(t.toLowerCase())?.has(c.toLowerCase()));

  return { tables, triggers, columns, hasTable, hasTrigger, hasCols, hasCol };
}

/**
 * Detect whether a migration's full schema effect is already present in SQLite
 * (e.g., on a local `.wrangler` DB created before `_schema_migrations` existed).
 */
function isMigrationSchemaPresent(fileName, schema) {
  switch (fileName) {
    case '0001_init.sql':
      return (
        schema.hasTable('products') &&
        schema.hasTable('meats') &&
        schema.hasTable('areas') &&
        schema.hasTable('staff') &&
        schema.hasTable('coupons') &&
        schema.hasTable('orders') &&
        schema.hasTable('order_items') &&
        schema.hasTable('settings') &&
        schema.hasTable('counters')
      );
    case '0003_reviews_attribution.sql':
      return (
        schema.hasTable('reviews') &&
        schema.hasCols('orders', ['utm_source', 'utm_medium', 'utm_campaign', 'referrer'])
      );
    case '0004_staff_session_epoch.sql':
      return schema.hasCols('staff', ['session_epoch']);
    case '0005_coupon_atomic_use.sql':
      return schema.hasTrigger('orders_coupon_limit') || schema.hasCols('coupons', ['kind']);
    case '0006_production_features.sql':
      return (
        schema.hasTable('owner_credentials') &&
        schema.hasCols('orders', [
          'claimed_receipt',
          'cancelled_at',
          'cancel_reason',
          'refunded_at',
          'refund_amount',
          'refund_ref',
          'refund_reason',
          'support_note',
        ]) &&
        schema.hasCols('coupons', ['kind', 'amount', 'min_spend', 'expires_at']) &&
        schema.hasTrigger('orders_coupon_limit')
      );
    case '0007_owner_staff_accounts.sql':
      return (
        schema.hasCols('staff', ['username', 'account_role']) &&
        schema.hasCols('orders', ['expected_at'])
      );
    case '0008_remove_default_admin.sql':
      return schema.hasTable('_security_migrations');
    default:
      return false;
  }
}

/**
 * Strip `ALTER TABLE <tbl> ADD COLUMN <col> ...;` statements for columns that
 * already exist in SQLite so partially-applied local migrations finish cleanly
 * without `SQLITE_ERROR: duplicate column name`.
 */
function makeSafeMigrationSql(fileName, rawSql, schema) {
  let sql = rawSql.replace(
    /^\s*ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+ADD\s+(?:COLUMN\s+)?["`]?(\w+)["`]?[^;]*;\s*$/gim,
    (stmt, tableName, colName) => {
      if (schema.hasCol(tableName, colName)) {
        return `-- skipped existing column ${tableName}.${colName}\n`;
      }
      return stmt;
    },
  );

  if (
    fileName === '0006_production_features.sql' &&
    schema.hasCols('coupons', ['kind', 'amount', 'min_spend', 'expires_at'])
  ) {
    sql = sql.replace(
      /DROP TRIGGER IF EXISTS orders_coupon_limit;[\s\S]*?ALTER TABLE coupons_v2 RENAME TO coupons;/i,
      'DROP TRIGGER IF EXISTS orders_coupon_limit;',
    );
  }

  return sql;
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
  queryRows(DROP_SQL);
  console.log('· dropped existing tables');
}

queryRows(
  'CREATE TABLE IF NOT EXISTS _schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
);

const applied = new Set(queryRows('SELECT name FROM _schema_migrations').map((r) => String(r.name)));

const migDir = join(root, 'migrations');
const schemaFiles = readdirSync(migDir)
  .filter((f) => f.endsWith('.sql'))
  .sort();

const pendingCheck = schemaFiles.some((f) => !applied.has(f));
let schema = pendingCheck ? inspectSchema() : null;

if (schema && schema.hasTable('d1_migrations')) {
  for (const r of queryRows('SELECT name FROM d1_migrations')) {
    if (r?.name) applied.add(String(r.name));
  }
}

const newlyRecorded = [];

for (const f of schemaFiles) {
  if (applied.has(f)) {
    console.log(`· migrations/${f} … already applied`);
    continue;
  }

  if (schema && isMigrationSchemaPresent(f, schema)) {
    newlyRecorded.push(f);
    applied.add(f);
    console.log(`· migrations/${f} … already applied (detected existing schema)`);
    continue;
  }

  process.stdout.write(`· migrations/${f} … `);
  const fullPath = join(migDir, f);
  const rawSql = readFileSync(fullPath, 'utf8');
  const safeSql = schema ? makeSafeMigrationSql(f, rawSql, schema) : rawSql;

  if (safeSql === rawSql) {
    runFile(fullPath);
  } else {
    const tmpDir = join(root, '.wrangler', 'tmp-migrations');
    mkdirSync(tmpDir, { recursive: true });
    const tmpFile = join(tmpDir, f);
    try {
      writeFileSync(tmpFile, safeSql);
      runFile(tmpFile);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  newlyRecorded.push(f);
  applied.add(f);
  schema = inspectSchema();
  console.log('done');
}

if (newlyRecorded.length > 0) {
  const now = Date.now();
  const values = newlyRecorded
    .map((f) => `('${f.replace(/'/g, "''")}', ${now})`)
    .join(', ');
  queryRows(`INSERT OR IGNORE INTO _schema_migrations (name, applied_at) VALUES ${values}`);
}

if (!skipSeed) {
  const seedRel = demo
    ? 'migrations/seeds/0002_demo_seed.sql'
    : 'migrations/seeds/0002_prod_seed.sql';
  process.stdout.write(`· ${seedRel} … `);
  runFile(join(root, seedRel));
  console.log('done');
}

const counts =
  queryRows(
    'SELECT (SELECT COUNT(*) FROM products) AS products, ' +
      '(SELECT COUNT(*) FROM areas) AS areas, ' +
      '(SELECT COUNT(*) FROM orders) AS orders, ' +
      '(SELECT COUNT(*) FROM staff) AS staff, ' +
      '(SELECT COUNT(*) FROM settings) AS settings;',
  )[0] ?? {};

console.log(
  `· local D1 ready → ${counts.products} products, ${counts.areas} areas, ` +
    `${counts.orders} orders, ${counts.staff} accounts, ${counts.settings} settings`,
);
