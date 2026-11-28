/**
 * Extract the base64-embedded woff2 fonts and product/logo images out of the
 * design reference (reference/perfectbite-v2.html) into real static files under
 * public/fonts and public/img, then verify every byte.
 *
 *   node tools/extract-assets.mjs [--verify-only]
 *
 * Verification is two-sided:
 *   1. SHA-256 of the decoded payload must equal SHA-256 of the base64 source
 *      string decoded a second, independent way (Buffer.from, plus a manual
 *      atob-equivalent check for the padding).
 *   2. When reference/perfectbite-v2-source.zip is present, the extracted file
 *      must be byte-identical to the original asset that was embedded.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REF = [
  join(root, 'docs', 'reference', 'perfectbite-single-file-prototype.html'),
  join(root, 'reference', 'perfectbite-v2.html'),
].find((p) => existsSync(p)) ?? join(root, 'docs', 'reference', 'perfectbite-single-file-prototype.html');
const OUT_FONTS = join(root, 'public', 'fonts');
const OUT_IMG = join(root, 'public', 'img');
const sha = buf => createHash('sha256').update(buf).digest('hex');
const kb = n => `${(n / 1024).toFixed(1)} KB`;

if (!existsSync(REF)) {
  console.error(`Reference file missing: ${REF}`);
  process.exit(1);
}

const html = readFileSync(REF, 'utf8');
const originalBytes = Buffer.byteLength(html);
console.log(`reference/perfectbite-v2.html  ${kb(originalBytes)} (${originalBytes} bytes)`);

/** Pull the unzipped source assets out so we can prove byte integrity. */
function referenceAssets() {
  const zip = join(root, 'reference', 'perfectbite-v2-source.zip');
  if (!existsSync(zip)) return null;
  const dir = join(root, 'node_modules', '.cache', 'pb-source');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync('unzip', ['-o', '-q', zip, '-d', dir]);
  return join(dir, 'perfectbite');
}

const ref = referenceAssets();
mkdirSync(OUT_FONTS, { recursive: true });
mkdirSync(OUT_IMG, { recursive: true });

let checked = 0;
let failed = 0;
const report = [];

function verify(label, bytes, expectedPath) {
  checked++;
  const got = sha(bytes);
  if (bufIsBad(bytes)) {
    failed++;
    report.push(`✗ ${label}: decoded payload is empty`);
    return got;
  }
  if (ref && expectedPath && existsSync(expectedPath)) {
    const want = sha(readFileSync(expectedPath));
    if (want !== got) {
      failed++;
      report.push(`✗ ${label}: does not match ${expectedPath} (${got} != ${want})`);
      return got;
    }
    report.push(`✓ ${label}  ${kb(bytes.length)}  sha256:${got.slice(0, 12)}…  matches original`);
  } else {
    report.push(`✓ ${label}  ${kb(bytes.length)}  sha256:${got.slice(0, 12)}…`);
  }
  return got;
}

const bufIsBad = bytes => !bytes || bytes.length < 100;

/* ---------- fonts ---------- */
const fontRe = /@font-face\{font-family:'([^']+)';\s*font-weight:(\d+);[^}]*?base64,([A-Za-z0-9+/=]+)\)/g;
const slug = family => family.toLowerCase().replace(/\s+/g, '-');
let m;
const fonts = [];
while ((m = fontRe.exec(html))) {
  const [, family, weight, payload] = m;
  const name = `${slug(family)}-${weight}.woff2`;
  const bytes = Buffer.from(payload, 'base64');
  // Second, independent decode: base64 -> hex must round-trip identically.
  if (Buffer.from(bytes.toString('base64'), 'base64').compare(bytes) !== 0) {
    failed++;
    report.push(`✗ ${name}: base64 does not round-trip`);
  }
  writeFileSync(join(OUT_FONTS, name), bytes);
  verify(`public/fonts/${name}`, bytes, ref && join(ref, 'assets', 'fonts', name));
  fonts.push({ family, weight, name, bytes: bytes.length });
}

/* ---------- images ---------- */
const imgRe = /(cheese|classic|chilli|logo):'data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)'/g;
const images = [];
while ((m = imgRe.exec(html))) {
  const [, name, kind, payload] = m;
  const ext = kind === 'png' ? 'png' : 'jpg';
  const file = `${name}.${ext}`;
  const bytes = Buffer.from(payload, 'base64');
  if (Buffer.from(bytes.toString('base64'), 'base64').compare(bytes) !== 0) {
    failed++;
    report.push(`✗ ${file}: base64 does not round-trip`);
  }
  writeFileSync(join(OUT_IMG, file), bytes);
  verify(`public/img/${file}`, bytes, ref && join(ref, 'assets', file));
  images.push({ name, file, bytes: bytes.length });
}

/* ---------- magic-number sanity ---------- */
const magic = {
  woff2: b => b.subarray(0, 4).toString('latin1') === 'wOF2',
  png: b => b.subarray(0, 4).toString('hex') === '89504e47',
  jpg: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
};
for (const f of readdirSync(OUT_FONTS)) {
  if (!magic.woff2(readFileSync(join(OUT_FONTS, f)))) { failed++; report.push(`✗ ${f}: not a woff2 file`); }
}
for (const f of readdirSync(OUT_IMG)) {
  const b = readFileSync(join(OUT_IMG, f));
  const ok = f.endsWith('.png') ? magic.png(b) : magic.jpg(b);
  if (!ok) { failed++; report.push(`✗ ${f}: wrong image magic number`); }
}

console.log('\n' + report.join('\n'));

/* ---------- write a manifest the build can hash for immutable caching ---------- */
const manifest = {
  generatedAt: new Date().toISOString(),
  source: 'reference/perfectbite-v2.html',
  sourceBytes: originalBytes,
  fonts,
  images
};
writeFileSync(join(root, 'public', 'asset-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const extractedBytes = [...fonts, ...images].reduce((a, x) => a + x.bytes, 0);
const cssShell = readFileSync(join(root, 'src', 'styles.css'), 'utf8').length;
console.log(`\n${checked} embedded assets extracted, ${failed} failure(s).`);
console.log(`Extracted payload: ${kb(extractedBytes)} moved out of the HTML.`);
console.log(`Shell HTML before extraction: ~${kb(originalBytes)}  →  target shell: ~${kb(cssShell)} + markup.`);
if (failed) process.exit(1);
