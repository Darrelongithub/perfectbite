-- Perfect Bite 254 — PRODUCTION seed
-- Run this INSTEAD of 0002_demo_seed.sql on the live database.
-- No fake orders, no demo receipts, no demo PINs, no live coupon.
--
--   npx wrangler d1 execute perfectbite --remote --file=migrations/seeds/0002_prod_seed.sql
--
-- Then, before going live:
--   npx wrangler pages secret put OWNER_PIN_HASH     # SHA-256 of "<salt>:<pin>" (see OPERATIONS.md)
--   npx wrangler pages secret put SESSION_SECRET     # 32+ random bytes, hex
--   npx wrangler pages secret put PAYSTACK_SECRET_KEY
--   wrangler.toml → [vars] DEMO_MODE = "false"

-- ===========================================================================
-- Catalogue — real prices, real copy. Owner edits these in /admin.
-- ===========================================================================
INSERT OR REPLACE INTO products (id, name, short, meat, price, description, img, stock, tone, position, created_at, updated_at) VALUES
  ('classic', 'Classic Pork Sausage', 'Classic', 'Pork', 1100,
   'Our house recipe with our own spice mix. Good on the grill, in the pan or in the oven.',
   '/img/classic.jpg', 1, '#5C1F1A', 0, unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('chilli', 'Chilli Honey Pork Sausage', 'Chilli Honey', 'Pork', 1100,
   'Sticky honey sweetness with a chilli kick at the finish.',
   '/img/chilli.jpg', 1, '#701B12', 1, unixepoch('now') * 1000, unixepoch('now') * 1000),
  ('cheese', 'Cheese Pork Sausage', 'Cheese', 'Pork', 1200,
   'Melty cheese in every bite.',
   '/img/cheese.jpg', 1, '#66290F', 2, unixepoch('now') * 1000, unixepoch('now') * 1000);

INSERT OR REPLACE INTO meats (name, live, position, updated_at) VALUES
  ('Pork', 1, 0, unixepoch('now') * 1000),
  ('Beef', 0, 1, unixepoch('now') * 1000),
  ('Chicken', 0, 2, unixepoch('now') * 1000),
  ('Goat', 0, 3, unixepoch('now') * 1000),
  ('Lamb', 0, 4, unixepoch('now') * 1000);

-- ===========================================================================
-- Delivery — 25 real Nairobi zones. Fees are starting points the owner can
-- tune from /admin → Delivery after the first week of real rider costs.
-- ===========================================================================
INSERT OR REPLACE INTO areas (name, fee, kind, position, active, updated_at) VALUES
  ('Kilimani', 250, 'rider', 1, 1, unixepoch('now') * 1000),
  ('Kileleshwa', 250, 'rider', 2, 1, unixepoch('now') * 1000),
  ('Lavington', 300, 'rider', 3, 1, unixepoch('now') * 1000),
  ('Westlands', 250, 'rider', 4, 1, unixepoch('now') * 1000),
  ('Parklands', 250, 'rider', 5, 1, unixepoch('now') * 1000),
  ('CBD / Upper Hill', 200, 'rider', 6, 1, unixepoch('now') * 1000),
  ('South B', 200, 'rider', 7, 1, unixepoch('now') * 1000),
  ('South C', 200, 'rider', 8, 1, unixepoch('now') * 1000),
  ('Lang''ata', 250, 'rider', 9, 1, unixepoch('now') * 1000),
  ('Karen', 400, 'rider', 10, 1, unixepoch('now') * 1000),
  ('Ngong Road / Adams', 250, 'rider', 11, 1, unixepoch('now') * 1000),
  ('Hurlingham', 250, 'rider', 12, 1, unixepoch('now') * 1000),
  ('Roysambu / TRM', 300, 'rider', 13, 1, unixepoch('now') * 1000),
  ('Kasarani', 300, 'rider', 14, 1, unixepoch('now') * 1000),
  ('Kahawa Sukari / Wendani', 350, 'rider', 15, 1, unixepoch('now') * 1000),
  ('Ruaka', 350, 'rider', 16, 1, unixepoch('now') * 1000),
  ('Kiambu Road', 300, 'rider', 17, 1, unixepoch('now') * 1000),
  ('Pangani / Muthaiga', 250, 'rider', 18, 1, unixepoch('now') * 1000),
  ('Eastleigh', 250, 'rider', 19, 1, unixepoch('now') * 1000),
  ('Buruburu', 250, 'rider', 20, 1, unixepoch('now') * 1000),
  ('Donholm / Fedha', 300, 'rider', 21, 1, unixepoch('now') * 1000),
  ('Embakasi / Nyayo', 300, 'rider', 22, 1, unixepoch('now') * 1000),
  ('Syokimau / Mlolongo', 400, 'rider', 23, 1, unixepoch('now') * 1000),
  ('Rongai', 450, 'rider', 24, 1, unixepoch('now') * 1000),
  ('Pickup Mtaani point', 150, 'pickup', 25, 1, unixepoch('now') * 1000);

-- ===========================================================================
-- Owner-created coupons. The table starts EMPTY on purpose: run
--   npx wrangler d1 execute perfectbite --remote \
--     --command "INSERT INTO coupons (code,pct,active,created_at) VALUES ('OPENING10',10,1,unixepoch('now')*1000)"
-- when you want one. Nothing is invented for you.
-- ===========================================================================

-- ===========================================================================
-- Staff logins: none. The owner creates the first worker in /admin → Staff,
-- which generates the salted hash server-side.
-- ===========================================================================

-- ===========================================================================
-- Settings.
--   offline = '0'  → staff can never type a receipt to mark an order paid.
--                    Only the verified Paystack webhook / charge verify can.
--   offline = '1'  → owner has explicitly enabled manual M-Pesa receipt entry
--                    as a fallback (still uniqueness-enforced).
-- ===========================================================================
INSERT OR REPLACE INTO settings (key, value, is_public, updated_at) VALUES
  ('whatsapp', '', 1, unixepoch('now') * 1000),
  ('phone', '', 1, unixepoch('now') * 1000),
  ('offline', '0', 0, unixepoch('now') * 1000),
  ('campaign', 'standard', 1, unixepoch('now') * 1000),
  ('campaign_headline', '', 1, unixepoch('now') * 1000),
  ('videos.grill', '', 1, unixepoch('now') * 1000),
  ('videos.pan', '', 1, unixepoch('now') * 1000),
  ('videos.bake', '', 1, unixepoch('now') * 1000),
  ('delivery_note', 'We deliver across Nairobi only for now.', 1, unixepoch('now') * 1000);

INSERT OR IGNORE INTO counters (name, value) VALUES ('order_seq', 1043);

INSERT OR REPLACE INTO audit_log (at, actor, action, subject, detail, ip) VALUES
  (unixepoch('now') * 1000, 'system', 'seed.production', '', 'production seed applied — no sample orders', '');
