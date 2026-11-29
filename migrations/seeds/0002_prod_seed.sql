-- =====================================================================
-- Perfect Bite · Production seed
--   Seeds the live pork sausage catalogue, coming-soon meat lines,
--   Nairobi delivery zones + Pickup Mtaani, default storefront settings,
--   and order counter. Contains NO fake orders, reviews, leads, coupons,
--   or staff accounts. Safe to re-run (INSERT OR IGNORE).
-- =====================================================================

-- 1. Products
INSERT OR IGNORE INTO products
  (id, name, short, meat, price, description, img, stock, tone, position, created_at, updated_at)
VALUES
  ('classic', 'Classic Pork',       'Classic', 'Pork', 1100, 'Clean pork cut, cracked black pepper, sea salt and warm nutmeg. Easy on every plate.',       '/img/classic.jpg', 1, '#5C1F1A', 0, 1730000000000, 1730000000000),
  ('chilli',  'Spicy Chilli Pork',  'Chilli',  'Pork', 1150, 'Bird''s eye chilli folded into coarse-cut pork. Slow, steady warmth — built for the grill.', '/img/chilli.jpg',  1, '#8C2F1C', 1, 1730000000000, 1730000000000),
  ('cheese',  'Cheese & Herb Pork', 'Cheese',  'Pork', 1250, 'Pockets of aged cheddar, fresh thyme and cracked pepper. Melts cleanly from the inside.',    '/img/cheese.jpg',  1, '#B8832A', 2, 1730000000000, 1730000000000);

-- 2. Meats (Pork live; others coming soon — lead capture active)
INSERT OR IGNORE INTO meats (name, live, position, updated_at) VALUES
  ('Pork',    1, 0, 1730000000000),
  ('Beef',    0, 1, 1730000000000),
  ('Chicken', 0, 2, 1730000000000),
  ('Goat',    0, 3, 1730000000000),
  ('Lamb',    0, 4, 1730000000000);

-- 3. Nairobi delivery areas + Pickup Mtaani
INSERT OR IGNORE INTO areas (name, fee, kind, position, active, updated_at) VALUES
  ('Kilimani',            200, 'rider',   1, 1, 1730000000000),
  ('Kileleshwa',          220, 'rider',   2, 1, 1730000000000),
  ('Lavington',           240, 'rider',   3, 1, 1730000000000),
  ('Westlands',           250, 'rider',   4, 1, 1730000000000),
  ('Parklands',           250, 'rider',   5, 1, 1730000000000),
  ('Hurlingham',          200, 'rider',   6, 1, 1730000000000),
  ('Upper Hill',          200, 'rider',   7, 1, 1730000000000),
  ('Nairobi CBD',         220, 'rider',   8, 1, 1730000000000),
  ('South B',             250, 'rider',   9, 1, 1730000000000),
  ('South C',             260, 'rider',  10, 1, 1730000000000),
  ('Lang''ata',           300, 'rider',  11, 1, 1730000000000),
  ('Karen',               380, 'rider',  12, 1, 1730000000000),
  ('Ngong Road',          240, 'rider',  13, 1, 1730000000000),
  ('Runda',               380, 'rider',  14, 1, 1730000000000),
  ('Gigiri',              340, 'rider',  15, 1, 1730000000000),
  ('Muthaiga',            320, 'rider',  16, 1, 1730000000000),
  ('Kasarani',            340, 'rider',  17, 1, 1730000000000),
  ('Roysambu',            340, 'rider',  18, 1, 1730000000000),
  ('Ruaka',               380, 'rider',  19, 1, 1730000000000),
  ('Kiambu Road',         340, 'rider',  20, 1, 1730000000000),
  ('Embakasi',            350, 'rider',  21, 1, 1730000000000),
  ('Donholm / Buruburu',  320, 'rider',  22, 1, 1730000000000),
  ('Syokimau',            420, 'rider',  23, 1, 1730000000000),
  ('Ongata Rongai',       450, 'rider',  24, 1, 1730000000000),
  ('Pickup Mtaani agent', 120, 'pickup', 99, 1, 1730000000000);

-- 4. Settings (populated via Admin -> Settings / Marketing / Campaign)
INSERT OR IGNORE INTO settings (key, value, is_public, updated_at) VALUES
  ('whatsapp',               '',                                          1, 1730000000000),
  ('phone',                  '',                                          1, 1730000000000),
  ('support_phone',          '',                                          1, 1730000000000),
  ('offline',                '0',                                         0, 1730000000000),
  ('mpesa_till',             '',                                          1, 1730000000000),
  ('mpesa_paybill',          '',                                          1, 1730000000000),
  ('mpesa_account',          '',                                          1, 1730000000000),
  ('campaign',               'standard',                                  1, 1730000000000),
  ('campaign_headline',      '',                                          1, 1730000000000),
  ('campaign_ribbon',        '',                                          1, 1730000000000),
  ('videos.grill',           '',                                          1, 1730000000000),
  ('videos.pan',             '',                                          1, 1730000000000),
  ('videos.bake',            '',                                          1, 1730000000000),
  ('delivery_note',          'Same-day across Nairobi · order before 5 pm', 1, 1730000000000),
  ('ga4_id',                 '',                                          1, 1730000000000),
  ('meta_pixel_id',          '',                                          1, 1730000000000),
  ('tiktok_pixel_id',        '',                                          1, 1730000000000),
  ('google_maps_review_url', '',                                          1, 1730000000000),
  ('whatsapp_share_text',    '',                                          1, 1730000000000);

-- 5. First real order becomes PB-1001 on a fresh database
INSERT OR IGNORE INTO counters (name, value) VALUES ('order_seq', 1000);
UPDATE counters SET value = 1000 WHERE name = 'order_seq' AND value = 1043 AND (SELECT COUNT(*) FROM orders) = 0;
