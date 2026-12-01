#!/usr/bin/env node
/**
 * Deployment & configuration preflight gate.
 *
 *   node tools/preflight.mjs                        validates repo config, Node >= 22.12, CSP & assets
 *   node tools/preflight.mjs --prod                 also enforces the production D1 binding gate
 *   node tools/preflight.mjs --prod --dashboard-bindings
 *                                                    skips ONLY the committed-UUID check, for
 *                                                    projects whose production D1 binding lives in
 *                                                    the Cloudflare Pages dashboard
 *
 * The gate exists so a development, demo or preview configuration can never be
 * deployed as production by accident. It never reads secrets and never touches
 * a remote database.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const strictProd = argv.includes('--prod') || argv.includes('--production');
/* `npm run deploy:prod -- --flag` would hand the flag to wrangler, not to this
   gate, so the same opt-out is accepted as an environment variable. */
const dashboardBindings =
  argv.includes('--dashboard-bindings') || /^(1|true|yes)$/i.test(process.env.PB_DASHBOARD_BINDINGS ?? '');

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

/* 2. wrangler.toml environment isolation */
const toml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
check(
  toml.includes('[env.production]'),
  'wrangler.toml is missing [env.production] configuration.',
);

/**
 * One `[env.<name>]` region including its `[[env.<name>.d1_databases]]` and
 * `[env.<name>.vars]` sub-tables, stopping at the next *different* environment.
 */
const region = (name) => {
  const start = toml.indexOf(`[env.${name}]`);
  if (start < 0) return '';
  const lines = toml.slice(start).split('\n');
  const out = [lines[0]];
  for (const line of lines.slice(1)) {
    if (/^\[+env\./.test(line) && !line.startsWith(`[env.${name}`) && !line.startsWith(`[[env.${name}`)) {
      break;
    }
    out.push(line);
  }
  return out.join('\n');
};
/* Everything before the first environment block = the default/local context. */
const firstEnv = toml.search(/^\[+env\./m);
const topLevel = firstEnv < 0 ? toml : toml.slice(0, firstEnv);
const prodSection = region('production');
const previewSection = region('preview');

const varValue = (text, key) => {
  const m = text.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm'));
  return m ? m[1] : null;
};

check(
  /ENVIRONMENT\s*=\s*"production"/.test(prodSection),
  '[env.production.vars] must set ENVIRONMENT = "production".',
);
check(
  /database_name\s*=\s*"perfectbite-prod"/.test(prodSection),
  '[env.production] must bind dedicated D1 database "perfectbite-prod".',
);
check(
  /SITE_URL\s*=\s*"https:\/\/[^"]+"/.test(prodSection),
  '[env.production.vars] must set SITE_URL to an https:// origin.',
);
check(
  !/DEMO_MODE\s*=\s*"true"/i.test(prodSection),
  '[env.production.vars] must NEVER enable DEMO_MODE = "true".',
);
check(
  !/PREVIEW_FRAME_ALLOW\s*=\s*"true"/i.test(prodSection),
  '[env.production.vars] must NEVER enable PREVIEW_FRAME_ALLOW = "true" (it would relax frame-ancestors in production).',
);

/*
 * 2a. Dev / demo / preview must not be able to pose as production.
 *     - the default (no --env) context is what `wrangler pages dev` and the
 *       plain `npm run dev`/`preview` scripts use, so it must stay non-production;
 *     - preview must stay preview;
 *     - the three D1 bindings must be three different databases.
 */
const defaultEnv = varValue(topLevel, 'ENVIRONMENT');
check(
  defaultEnv !== null && defaultEnv !== 'production',
  `Top-level [vars] ENVIRONMENT must stay non-production for local development (found "${defaultEnv}").`,
);
check(
  varValue(previewSection, 'ENVIRONMENT') === 'preview',
  '[env.preview.vars] must set ENVIRONMENT = "preview".',
);
check(
  !/DEMO_MODE\s*=\s*"true"/i.test(topLevel) || defaultEnv === 'demo',
  'DEMO_MODE = "true" is only allowed together with ENVIRONMENT = "demo".',
);

const dbId = (text) => {
  const m = text.match(/database_id\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
};
const localDbId = dbId(topLevel);
const previewDbId = dbId(previewSection);
const prodDbId = dbId(prodSection);
const PLACEHOLDER = /^0{8}-0{4}-0{4}-0{4}-0{12}$|REPLACE_WITH/;

if (prodDbId && localDbId && prodDbId === localDbId && !PLACEHOLDER.test(prodDbId)) {
  errors.push(
    '[env.production] database_id is identical to the default (local) binding — production and local development must use different D1 databases.',
  );
}
if (prodDbId && previewDbId && prodDbId === previewDbId && !PLACEHOLDER.test(prodDbId)) {
  errors.push(
    '[env.production] database_id is identical to the preview binding — preview and production must use different D1 databases.',
  );
}

const isPlaceholderUuid = !prodDbId || PLACEHOLDER.test(prodDbId);

if (strictProd) {
  if (dashboardBindings) {
    if (isPlaceholderUuid) {
      warnings.push(
        'Production D1 binding gate SKIPPED by --dashboard-bindings: confirm Settings → Functions → D1 database bindings points at "perfectbite-prod" in the Cloudflare Pages dashboard for BOTH production and preview before this deploy serves customers.',
      );
    } else {
      warnings.push(
        '--dashboard-bindings was passed but wrangler.toml already carries a real production database_id; the committed binding will be used.',
      );
    }
  } else {
    check(
      !isPlaceholderUuid,
      `[env.production] database_id is still a placeholder ("${prodDbId}"). Either paste the real UUID from \`npx wrangler d1 create perfectbite-prod\`, or — if the production binding is configured in the Cloudflare Pages dashboard — rerun with --dashboard-bindings after verifying it there.`,
    );
  }
} else if (isPlaceholderUuid) {
  warnings.push(
    '[env.production] database_id is currently a placeholder — paste the real UUID from `wrangler d1 create perfectbite-prod`, or use `--prod --dashboard-bindings` if the binding lives in the Pages dashboard.',
  );
}

/*
 * 2b. Public origin sanity.
 *     SITE_URL is what canonical URLs, Open Graph images, the sitemap and the
 *     Paystack webhook URL are built from, and it is an extra origin the CSRF
 *     check accepts — so it must be an origin this project actually controls.
 */
const UNOWNED_OR_INACTIVE_HOSTS = [
  // Checked 2026-12-01: perfectbite.co.ke does not resolve for this project and
  // perfectbite.com is a parked page. Neither may be published as the canonical
  // origin until the domain is registered and attached in Cloudflare Pages.
  { host: 'perfectbite.co.ke', why: 'domain is not available to this project' },
  { host: 'perfectbite.com', why: 'domain is parked and not owned by this project' },
  { host: 'www.perfectbite.com', why: 'domain is parked and not owned by this project' },
];
for (const [label, text] of [
  ['[env.production.vars]', prodSection],
  ['[env.preview.vars]', previewSection],
]) {
  const siteUrl = varValue(text, 'SITE_URL');
  if (!siteUrl) continue;
  let host = '';
  try {
    const u = new URL(siteUrl);
    host = u.hostname.toLowerCase();
    check(u.protocol === 'https:', `${label} SITE_URL must be https:// (found "${siteUrl}").`);
    check(u.pathname === '/' && !u.search && !u.hash, `${label} SITE_URL must be a bare origin (found "${siteUrl}").`);
  } catch {
    errors.push(`${label} SITE_URL is not a valid absolute URL: "${siteUrl}".`);
    continue;
  }
  for (const bad of UNOWNED_OR_INACTIVE_HOSTS) {
    check(
      host !== bad.host,
      `${label} SITE_URL points at ${bad.host}, which ${bad.why}. Use the origin the site is actually served from (today: https://perfectbite.pages.dev).`,
    );
  }
}

/* 2c. Default credential prohibition across production migrations & seeds */
const upgradeMigPath = join(root, 'migrations', '0008_remove_default_admin.sql');
check(
  existsSync(upgradeMigPath),
  'migrations/0008_remove_default_admin.sql is required to remediate legacy default accounts.',
);
for (const sqlRel of [
  'migrations/0007_owner_staff_accounts.sql',
  'migrations/seeds/0002_prod_seed.sql',
]) {
  const sqlPath = join(root, sqlRel);
  if (existsSync(sqlPath)) {
    const sqlText = readFileSync(sqlPath, 'utf8');
    check(
      !sqlText.includes('fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793') &&
        !sqlText.includes('a1b2c3d4e5f60708'),
      `${sqlRel} must not contain known default administrator credential hashes or salts.`,
    );
  }
}

/*
 * 2d. Remote operations must be explicit.
 *     Any npm script that can reach a remote D1 database has to name the
 *     production environment in the same command, so `npm run <something>` can
 *     never silently hit production, and no local-only script may be named as
 *     if it did.
 */
for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
  if (typeof cmd !== 'string') continue;
  if (cmd.includes('--remote')) {
    check(
      cmd.includes('--env production'),
      `npm script "${name}" uses --remote without --env production — remote commands must name the target environment explicitly.`,
    );
  }
  if (/^db:prod\b/.test(name) && !cmd.includes('--remote')) {
    warnings.push(
      `npm script "${name}" only touches the LOCAL D1 store (${cmd}); it is named like a production command. Prefer \`npm run db:reset\`.`,
    );
  }
}

/* 2e. No secret material in the repository */
const gitignore = existsSync(join(root, '.gitignore')) ? readFileSync(join(root, '.gitignore'), 'utf8') : '';
check(
  /^\.dev\.vars\s*$/m.test(gitignore),
  '.gitignore must ignore .dev.vars (local secrets).',
);
check(
  /^\.env(\.\*)?\s*$/m.test(gitignore),
  '.gitignore must ignore .env files.',
);
check(
  !/(^|\n)\s*(SESSION_SECRET|PAYSTACK_SECRET_KEY|OWNER_PASSWORD_HASH|OWNER_PASSWORD)\s*=\s*\S/.test(toml),
  'wrangler.toml must not carry secret values (SESSION_SECRET, PAYSTACK_SECRET_KEY, OWNER_PASSWORD*).',
);
try {
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
  for (const rel of ['.dev.vars', '.env', 'backups']) {
    check(
      !tracked.split('\n').some((f) => f === rel || f.startsWith(`${rel}/`)),
      `${rel} must never be committed (it holds local secrets and/or customer data).`,
    );
  }
} catch {
  warnings.push('Could not run `git ls-files` — skipped the "no secrets committed" check.');
}
const exampleVars = join(root, '.dev.vars.example');
if (existsSync(exampleVars)) {
  const example = readFileSync(exampleVars, 'utf8');
  check(
    !/^(SESSION_SECRET|PAYSTACK_SECRET_KEY|OWNER_PASSWORD_HASH|OWNER_PASSWORD)=\S+/m.test(example),
    '.dev.vars.example must ship empty values for every secret.',
  );
}

/* 3. Content-Security-Policy & security headers in public/_headers */
const headersPath = join(root, 'public', '_headers');
check(existsSync(headersPath), 'public/_headers is missing.');
if (existsSync(headersPath)) {
  const h = readFileSync(headersPath, 'utf8');
  check(/Content-Security-Policy:/i.test(h), 'public/_headers must define Content-Security-Policy.');
  check(!/unsafe-eval/i.test(h), 'CSP must not allow unsafe-eval.');
  check(/script-src 'self'/i.test(h), "CSP must enforce script-src 'self'.");
  check(/frame-ancestors 'none'/i.test(h), "CSP must enforce frame-ancestors 'none'.");
}

/* 4. Required static assets */
for (const asset of [
  'public/favicon.png',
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
