#!/usr/bin/env node
/**
 * Generate a salted hash for the OWNER_PIN_HASH secret.
 *
 *   node tools/pin-hash.mjs 845219
 *   → 3fa9c1d8b2e4:9c1f4e...     (salt:sha256hex — paste this whole string)
 *
 * The owner panel accepts three shapes, so whatever you have works:
 *   "<salt>:<hex>"    hash of "<salt>:<pin>"   ← what this script prints
 *   "sha256:<hex>"    hash of the bare PIN
 *   "<hex>"           hash of the bare PIN
 *
 * Nothing here touches the database or the network: it is a pure local
 * calculation, and the PIN itself is never stored anywhere.
 */
import { createHash, randomBytes } from 'node:crypto';

const pin = process.argv[2];

if (!pin) {
  console.error('Usage: node tools/pin-hash.mjs <your-pin>');
  console.error('Pick 6+ digits that are not a birthday, and do not reuse your M-Pesa PIN.');
  process.exit(1);
}
if (pin.length < 4) {
  console.error('Refusing: use at least 4 characters. 6+ digits is safer.');
  process.exit(1);
}

const salt = randomBytes(6).toString('hex');
const hash = createHash('sha256').update(`${salt}:${pin}`).digest('hex');

console.log(`${salt}:${hash}`);
console.error('\nStore it with:');
console.error(`  npx wrangler pages secret put OWNER_PIN_HASH --project-name perfectbite`);
console.error('\nThen redeploy. The old PIN stops working immediately.\n');
