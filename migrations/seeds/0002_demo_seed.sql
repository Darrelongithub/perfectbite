-- Perfect Bite 254 — Isolated demo/test fixture seed (`tools/db-local.mjs --reset --demo`)
-- Seeds catalogue, Nairobi delivery areas, demo accounts (admin/0000, cook/1111, packer/2222,
-- dispatch/3333), and sample orders PB-1033..PB-1042.
-- Production always uses `migrations/seeds/0002_prod_seed.sql`. Runtime auth rejects every
-- demo credential below unless BOTH ENVIRONMENT="demo" AND DEMO_MODE="true".

INSERT OR REPLACE INTO products (id, name, short, meat, price, description, img, stock, tone, position, created_at, updated_at) VALUES
  ('classic', 'Classic Pork Sausage', 'Classic', 'Pork', 1100,
   'Our house recipe with our own spice mix. Good on the grill, in the pan or in the oven.',
   '/img/classic.jpg', 1, '#5C1F1A', 0, 1756000000000, 1756000000000),
  ('chilli', 'Chilli Honey Pork Sausage', 'Chilli Honey', 'Pork', 1100,
   'Sticky honey sweetness with a chilli kick at the finish.',
   '/img/chilli.jpg', 1, '#701B12', 1, 1756000000000, 1756000000000),
  ('cheese', 'Cheese Pork Sausage', 'Cheese', 'Pork', 1200,
   'Melty cheese in every bite.',
   '/img/cheese.jpg', 1, '#66290F', 2, 1756000000000, 1756000000000);

INSERT OR REPLACE INTO meats (name, live, position, updated_at) VALUES
  ('Pork', 1, 0, 1756000000000);

INSERT OR REPLACE INTO areas (name, fee, kind, position, active, updated_at) VALUES
  ('Kilimani', 250, 'rider', 1, 1, 1756000000000),
  ('Kileleshwa', 250, 'rider', 2, 1, 1756000000000),
  ('Lavington', 300, 'rider', 3, 1, 1756000000000),
  ('Westlands', 250, 'rider', 4, 1, 1756000000000),
  ('Parklands', 250, 'rider', 5, 1, 1756000000000),
  ('CBD / Upper Hill', 200, 'rider', 6, 1, 1756000000000),
  ('South B', 200, 'rider', 7, 1, 1756000000000),
  ('South C', 200, 'rider', 8, 1, 1756000000000),
  ('Lang''ata', 250, 'rider', 9, 1, 1756000000000),
  ('Karen', 400, 'rider', 10, 1, 1756000000000),
  ('Ngong Road / Adams', 250, 'rider', 11, 1, 1756000000000),
  ('Hurlingham', 250, 'rider', 12, 1, 1756000000000),
  ('Roysambu / TRM', 300, 'rider', 13, 1, 1756000000000),
  ('Kasarani', 300, 'rider', 14, 1, 1756000000000),
  ('Kahawa Sukari / Wendani', 350, 'rider', 15, 1, 1756000000000),
  ('Ruaka', 350, 'rider', 16, 1, 1756000000000),
  ('Kiambu Road', 300, 'rider', 17, 1, 1756000000000),
  ('Pangani / Muthaiga', 250, 'rider', 18, 1, 1756000000000),
  ('Eastleigh', 250, 'rider', 19, 1, 1756000000000),
  ('Buruburu', 250, 'rider', 20, 1, 1756000000000),
  ('Donholm / Fedha', 300, 'rider', 21, 1, 1756000000000),
  ('Embakasi / Nyayo', 300, 'rider', 22, 1, 1756000000000),
  ('Syokimau / Mlolongo', 400, 'rider', 23, 1, 1756000000000),
  ('Rongai', 450, 'rider', 24, 1, 1756000000000),
  ('Pickup Mtaani point', 150, 'pickup', 25, 1, 1756000000000);

INSERT OR REPLACE INTO staff (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch) VALUES
  ('admin', 'Administrator', 'Admin', 'admin', 'admin', 'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793', 'a1b2c3d4e5f60708', 1, 0, 1756000000000, 1),
  ('s1', 'Cook A', 'Kitchen', 'cook', 'staff', '380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d', '9f2c41d1a7b3e650', 1, 0, 1756000000000, 0),
  ('s2', 'Packer B', 'Packing', 'packer', 'staff', '7739fd57c09712a33ac0537d76a7e702b24d24de5c88afe6fbf4c3b1756972dd', '3b8e05c7d2a91f46', 1, 0, 1756000000000, 0),
  ('s3', 'Dispatch C', 'Dispatch', 'dispatch', 'staff', '4121eb4fc73df0644075349ea654171fac660a6b443c9e1503f25da7d7347011', 'c71a6e93b408d25f', 1, 0, 1756000000000, 0);

INSERT OR REPLACE INTO settings (key, value, is_public, updated_at) VALUES
  ('whatsapp', '', 1, 1756000000000),
  ('phone', '', 1, 1756000000000),
  ('offline', '0', 0, 1756000000000),
  ('expected_minutes', '90', 1, 1756000000000),
  ('delivery_note', 'Nairobi delivery. The fee for your area is shown at checkout.', 1, 1756000000000),
  ('mpesa_pochi', '', 1, 1756000000000),
  ('help_phone', '', 1, 1756000000000);

INSERT OR REPLACE INTO counters (name, value) VALUES ('order_seq', 1043);

DELETE FROM order_items WHERE order_id IN ('PB-1033','PB-1036','PB-1038','PB-1039','PB-1040','PB-1041','PB-1042');

INSERT OR REPLACE INTO orders
  (id, seq, status, customer_name, customer_phone, county, constituency, area, street, landmark, rider_note,
   subtotal, discount, fee, total, coupon_code, receipt, payment_method, paid_at, tracking_token, prompts_sent,
   rider_name, rider_phone, created_at, updated_at, ready_at, dispatched_at, delivered_at)
VALUES
  ('PB-1033', 1033, 5, 'Example Customer 33', '0700000033', 'Nairobi', '', 'Westlands',
   'Example Towers', 'By the roundabout', '', 2300, 0, 250, 2550, NULL,
   'SEEDRCPT1033', 'offline', (unixepoch('now') - 25*60*60) * 1000, 'demo-token-1033', 1, 'Example Rider', '0700000099',
   (unixepoch('now') - 26*60*60) * 1000, (unixepoch('now') - 25*60*60) * 1000,
   (unixepoch('now') - 25*60*60) * 1000, (unixepoch('now') - 24*60*60) * 1000, (unixepoch('now') - 24*60*60) * 1000),

  ('PB-1036', 1036, 5, 'Example Customer 36', '0700000036', 'Nairobi', '', 'Lavington',
   'Example Court', 'Opposite the school', '', 1200, 0, 250, 1450, NULL,
   'SEEDRCPT1036', 'offline', (unixepoch('now') - 8*60*60) * 1000, 'demo-token-1036', 1, 'Example Rider', '0700000099',
   (unixepoch('now') - 9*60*60) * 1000, (unixepoch('now') - 8*60*60) * 1000,
   (unixepoch('now') - 8*60*60) * 1000, (unixepoch('now') - 7*60*60) * 1000, (unixepoch('now') - 7*60*60) * 1000),

  ('PB-1038', 1038, 5, 'Example Customer 38', '0700000038', 'Nairobi', '', 'Kilimani',
   'Example Gardens', 'Opposite the bakery', '', 1100, 0, 250, 1350, NULL,
   'SEEDRCPT1038', 'offline', (unixepoch('now') - 4*60*60) * 1000, 'demo-token-1038', 1, 'Example Rider', '0700000099',
   (unixepoch('now') - 5*60*60) * 1000, (unixepoch('now') - 3*60*60) * 1000,
   (unixepoch('now') - 4*60*60) * 1000, (unixepoch('now') - 3*60*60) * 1000, (unixepoch('now') - 3*60*60) * 1000),

  ('PB-1039', 1039, 5, 'Example Customer 39', '0700000039', 'Nairobi', '', 'South B',
   'Example Apartments', 'Next to the shopping centre', '', 2400, 0, 200, 2600, NULL,
   'SEEDRCPT1039', 'offline', (unixepoch('now') - 80*60) * 1000, 'demo-token-1039', 1, 'Example Rider', '0700000099',
   (unixepoch('now') - 96*60) * 1000, (unixepoch('now') - 60*60) * 1000,
   (unixepoch('now') - 85*60) * 1000, (unixepoch('now') - 70*60) * 1000, (unixepoch('now') - 60*60) * 1000),

  ('PB-1040', 1040, 4, 'Example Customer 40', '0700000040', 'Nairobi', '', 'Kasarani',
   'Example Apartments', 'Blue gate by the stage', '', 3600, 0, 300, 3900, NULL,
   'SEEDRCPT1040', 'offline', (unixepoch('now') - 45*60) * 1000, 'demo-token-1040', 1, 'Example Rider', '0700000099',
   (unixepoch('now') - 61*60) * 1000, (unixepoch('now') - 30*60) * 1000,
   (unixepoch('now') - 50*60) * 1000, (unixepoch('now') - 30*60) * 1000, NULL),

  ('PB-1041', 1041, 1, 'Example Customer 41', '0700000041', 'Nairobi', '', 'Kilimani',
   'Example Apartments', 'Behind the pharmacy', '', 1100, 0, 250, 1350, NULL,
   NULL, NULL, NULL, 'demo-token-1041', 0, '', '',
   (unixepoch('now') - 22*60) * 1000, (unixepoch('now') - 8*60) * 1000, NULL, NULL, NULL),

  ('PB-1042', 1042, 2, 'Example Customer 42', '0700000042', 'Nairobi', '', 'Kilimani',
   'Example Apartments', 'Opposite the petrol station', '', 2300, 0, 250, 2550, NULL,
   NULL, NULL, NULL, 'demo-token-1042', 1, '', '',
   (unixepoch('now') - 34*60) * 1000, (unixepoch('now') - 6*60) * 1000,
   (unixepoch('now') - 6*60) * 1000, NULL, NULL);

INSERT OR REPLACE INTO order_items (order_id, product_id, name, price, qty, note) VALUES
  ('PB-1033', 'chilli', 'Chilli Honey Pork Sausage', 1100, 1, ''),
  ('PB-1033', 'cheese', 'Cheese Pork Sausage', 1200, 1, ''),
  ('PB-1036', 'cheese', 'Cheese Pork Sausage', 1200, 1, ''),
  ('PB-1038', 'classic', 'Classic Pork Sausage', 1100, 1, ''),
  ('PB-1039', 'cheese', 'Cheese Pork Sausage', 1200, 2, ''),
  ('PB-1040', 'cheese', 'Cheese Pork Sausage', 1200, 3, ''),
  ('PB-1041', 'classic', 'Classic Pork Sausage', 1100, 1, ''),
  ('PB-1042', 'cheese', 'Cheese Pork Sausage', 1200, 1, 'Pack in two halves'),
  ('PB-1042', 'chilli', 'Chilli Honey Pork Sausage', 1100, 1, '');

INSERT INTO audit_log (at, actor, action, subject, detail, ip) VALUES
  ((unixepoch('now') - 20*60) * 1000, 'staff:Cook A', 'order.started', 'PB-1042', 'status 0 → 1', ''),
  ((unixepoch('now') - 6*60) * 1000, 'staff:Cook A', 'order.ready', 'PB-1042', 'status 1 → 2', '');
