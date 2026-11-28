#!/usr/bin/env node
/**
 * D1 database backup & recovery utility.
 *
 * Usage:
 *   npm run db:backup                                     # local D1 → backups/perfectbite-local-<ts>.sql
 *   node tools/db-backup.mjs backup --remote --env production
 *   node tools/db-backup.mjs restore <file.sql> --yes     # restore into local D1
 *   node tools/db-backup.mjs restore <file.sql> --remote --env production --yes
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', '.bin', 'wrangler');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'backup';
const isRemote = argv.includes('--remote');
const confirmed = argv.includes('--yes');

function flagValue(name, fallback = '') {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : fallback;
}

const envName = flagValue('--env', isRemote ? 'production' : '');
const dbName =
  flagValue('--db') ||
  (envName === 'production'
    ? 'perfectbite-prod'
    : envName === 'preview'
      ? 'perfectbite-preview'
      : envName === 'demo'
        ? 'perfectbite-demo'
        : 'perfectbite');

const TABLES = [
  'counters',
  'settings',
  'meats',
  'products',
  'areas',
  'coupons',
  'staff',
  'owner_credentials',
  'orders',
  'order_items',
  'reviews',
  'leads',
  'audit_log',
];

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
}

function d1Args(extra) {
  const args = ['d1', ...extra];
  if (envName) args.push('--env', envName);
  args.push(isRemote ? '--remote' : '--local');
  return args;
}

function queryRows(sql) {
  const raw = execFileSync(
    wrangler,
    d1Args(['execute', dbName, '--json', `--command=${sql}`]),
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const parsed = JSON.parse(raw);
  return parsed?.[0]?.results ?? [];
}

function exportFallbackSql() {
  const lines = [
    `-- Perfect Bite 254 D1 logical SQL backup`,
    `-- Database: ${dbName} (${isRemote ? 'remote' : 'local'})`,
    `-- Exported: ${new Date().toISOString()}`,
    '',
  ];
  for (const table of TABLES) {
    let rows = [];
    try {
      rows = queryRows(`SELECT * FROM ${table}`);
    } catch {
      continue;
    }
    lines.push(`-- Table: ${table} (${rows.length} rows)`);
    lines.push(`DELETE FROM ${table};`);
    for (const row of rows) {
      const cols = Object.keys(row);
      const vals = cols.map((c) => sqlLiteral(row[c]));
      lines.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

if (cmd === 'backup') {
  const outDir = join(root, 'backups');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = resolve(
    root,
    flagValue('--out', join('backups', `${dbName}-${isRemote ? 'remote' : 'local'}-${stamp}.sql`)),
  );

  let usedNative = false;
  try {
    execFileSync(wrangler, d1Args(['export', dbName, `--output=${outPath}`]), {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    usedNative = existsSync(outPath) && statSync(outPath).size > 0;
  } catch {
    usedNative = false;
  }

  if (!usedNative) {
    const sql = exportFallbackSql();
    writeFileSync(outPath, sql, 'utf8');
  }

  const bytes = readFileSync(outPath);
  const sha = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(`${outPath}.sha256`, `${sha}  ${outPath}\n`, 'utf8');
  console.log(
    `✓ Backup written → ${outPath} (${(bytes.length / 1024).toFixed(1)} KB, sha256:${sha.slice(0, 12)})`,
  );
} else if (cmd === 'restore') {
  const fileArg = argv.find((a, i) => i > 0 && !a.startsWith('--'));
  if (!fileArg) {
    console.error('Usage: node tools/db-backup.mjs restore <backup.sql> [--remote --env production] --yes');
    process.exit(1);
  }
  const filePath = resolve(root, fileArg);
  if (!existsSync(filePath)) {
    console.error(`Backup file not found: ${filePath}`);
    process.exit(1);
  }
  if (!confirmed) {
    console.error(
      `Refusing to overwrite ${dbName} (${isRemote ? 'REMOTE' : 'local'}) without --yes flag.`,
    );
    process.exit(1);
  }
  execFileSync(wrangler, d1Args(['execute', dbName, `--file=${filePath}`]), {
    cwd: root,
    stdio: 'inherit',
  });
  console.log(`✓ Restored ${filePath} → ${dbName} (${isRemote ? 'remote' : 'local'})`);
} else {
  console.error(`Unknown subcommand "${cmd}". Expected "backup" or "restore".`);
  process.exit(1);
}
