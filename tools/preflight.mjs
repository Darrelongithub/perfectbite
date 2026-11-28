#!/usr/bin/env node
/**
 * Deployment & configuration preflight gate.
 *
 *   node tools/preflight.mjs          validates repo config, Node >= 22.12, CSP & assets
 *   node tools/preflight.mjs --prod   also enforces non-placeholder production D1 UUID
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const strictProd = process.argv.includes('--prod') || process.argv.includes('--production');

const errors = [];
const warnings = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
}

/* 1. Node.js runtime >= 22.12.0 (required by Wrangler 4) */
const [maj, min] = process.versions.node.split('.').map(Number);
check(
  maj > 22 || (maj === 22 && min >= 12),
  `Node.js >= 22.12.0 is required by Wrangler 4 (found ${process.version}).`,
);

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
check(
  pkg.engines?.node === '>=22.12.0',
  `package.json engines.node must be ">=22.12.0" (found "${pkg.engines?.node}").`,
);

/* 2. wrangler.toml environment isolation (Demo vs Preview vs Production) */
const toml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
check(toml.includes('[env.demo]'), 'wrangler.toml is missing [env.demo] pitch configuration.');
check(
  toml.includes('[env.production]'),
  'wrangler.toml is missing [env.production] configuration.',
);

const prodSection = toml.split('[env.production]')[1] ?? '';
check(
  /ENVIRONMENT\s*=\s*"production"/.test(prodSection),
  '[env.production.vars] must set ENVIRONMENT = "production".',
);
check(
  /DEMO_MODE\s*=\s*"false"/.test(prodSection),
  '[env.production.vars] must set DEMO_MODE = "false".',
);
check(
  !/DEMO_MODE\s*=\s*"true"/.test(prodSection),
  '[env.production] must NEVER set DEMO_MODE = "true".',
);
check(
  /database_name\s*=\s*"perfectbite-prod"/.test(prodSection),
  '[env.production] must bind dedicated D1 database "perfectbite-prod".',
);
check(
  /SITE_URL\s*=\s*"https:\/\/[^"]+"/.test(prodSection),
  '[env.production.vars] must set SITE_URL to an https:// origin.',
);

const prodDbIdMatch = prodSection.match(/database_id\s*=\s*"([^"]+)"/);
const prodDbId = prodDbIdMatch?.[1] ?? '';
const isPlaceholderUuid =
  !prodDbId ||
  /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(prodDbId) ||
  prodDbId.includes('REPLACE_WITH');

if (strictProd) {
  check(
    !isPlaceholderUuid,
    `[env.production] database_id is still a placeholder ("${prodDbId}"). Run \`npx wrangler d1 create perfectbite-prod\` and paste the real UUID before deploying to production.`,
  );
} else if (isPlaceholderUuid) {
  warnings.push(
    '[env.production] database_id is currently a placeholder — replace with real UUID from `wrangler d1 create perfectbite-prod` before running `npm run deploy:prod`.',
  );
}

/* 3. Content-Security-Policy & security headers in public/_headers */
const headersPath = join(root, 'public', '_headers');
check(existsSync(headersPath), 'public/_headers is missing.');
if (existsSync(headersPath)) {
  const h = readFileSync(headersPath, 'utf8');
  check(/Content-Security-Policy:/i.test(h), 'public/_headers must define Content-Security-Policy.');
  check(!/unsafe-eval/i.test(h), 'CSP must not allow unsafe-eval.');
  check(/frame-ancestors 'none'/i.test(h), "CSP must enforce frame-ancestors 'none'.");
  for (const domain of [
    'https://www.googletagmanager.com',
    'https://connect.facebook.net',
    'https://analytics.tiktok.com',
    'https://www.youtube-nocookie.com',
    'https://player.vimeo.com',
    'https://www.tiktok.com',
  ]) {
    check(h.includes(domain), `CSP in public/_headers is missing scoped allowlist entry ${domain}.`);
  }
}

/* 4. Required static assets */
for (const asset of [
  'public/img/classic.jpg',
  'public/img/chilli.jpg',
  'public/img/cheese.jpg',
  'public/img/logo.png',
  'public/fonts/zilla-slab-700.woff2',
  'public/fonts/barlow-400.woff2',
]) {
  const full = join(root, asset);
  check(
    existsSync(full) && statSync(full).size > 0,
    `Missing or empty static asset: ${asset}`,
  );
}

if (warnings.length) {
  for (const w of warnings) console.warn(`⚠ ${w}`);
}

if (errors.length) {
  console.error('\nPreflight failed:');
  for (const e of errors) console.error(`  ✗ ${e}`);
  process.exit(1);
}

console.log(
  `✓ Preflight passed (${strictProd ? 'production gate' : 'repository check'}, Node ${process.version}).`,
);
