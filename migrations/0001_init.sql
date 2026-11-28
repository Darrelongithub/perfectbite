-- Perfect Bite 254 — D1 (SQLite) schema
-- Applied with: npx wrangler d1 migrations apply perfectbite --local|--remote
--
-- Order state machine (single source of truth, enforced in functions/lib/orders.ts):
--   0 Received → 1 Cooking & packing → 2 Pack ready, pay now → 3 Payment confirmed
--   → 4 Out for delivery → 5 Delivered
-- Money columns are integer Kenya shillings. Nothing is stored as a float.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- products: the pack catalogue. `img` holds a small static path (/img/x.jpg) or
-- an owner-uploaded data URL stored via /api/media/:id (see `media` below).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  short       TEXT NOT NULL,
  meat        TEXT NOT NULL DEFAULT 'Pork',
  price       INTEGER NOT NULL CHECK (price >= 0),   -- KSh per 800 g pack
  description TEXT NOT NULL DEFAULT '',
  img         TEXT NOT NULL DEFAULT '',
  stock       INTEGER NOT NULL DEFAULT 1,            -- 1 in stock, 0 sold out today
  tone        TEXT NOT NULL DEFAULT '#5C1F1A',
  position    INTEGER NOT NULL DEFAULT 0,            -- wheel/carousel order
  media_id    TEXT,                                  -- key into `media`
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- `meats` holds one row per meat category so availability is editable, auditable
-- and never hard-coded in the browser.
CREATE TABLE IF NOT EXISTS meats (
  name       TEXT PRIMARY KEY,                       -- Pork, Beef, Chicken, Goat, Lamb
  live       INTEGER NOT NULL DEFAULT 0,             -- 1 = on sale, 0 = coming soon
  position   INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- areas: Nairobi delivery zones + the Pickup Mtaani point. Fee is KSh, editable
-- and deletable in /admin. `kind` separates rider deliveries from pickup.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS areas (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  fee        INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0),
  kind       TEXT NOT NULL DEFAULT 'rider' CHECK (kind IN ('rider', 'pickup')),
  position   INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- coupons: percentage discount. Never listed publicly; only /api/coupons/verify
-- answers for a single code so the table cannot be scraped.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS coupons (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  pct        INTEGER NOT NULL CHECK (pct BETWEEN 1 AND 90),
  active     INTEGER NOT NULL DEFAULT 1,
  max_uses   INTEGER,                                -- NULL = unlimited
  uses       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- staff: kitchen logins. PINs are never stored in the clear — only a salted
-- SHA-256 digest plus the salt, computed with Web Crypto in functions/lib/auth.ts.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'Kitchen' CHECK (role IN ('Kitchen', 'Packing', 'Dispatch')),
  pin_hash   TEXT NOT NULL,
  pin_salt   TEXT NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  revoked    INTEGER NOT NULL DEFAULT 0,
  last_login INTEGER,
  created_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- settings: key/value store the owner edits in /admin. Public keys are
-- allow-listed in functions/lib/bootstrap.ts; everything else stays server-side.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  is_public  INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- orders. `receipt` is UNIQUE when present (SQLite allows many NULLs), which is
-- what makes duplicate M-Pesa receipt reuse impossible. `tracking_token` is the
-- unguessable capability that lets the buyer's own browser open /track/:id.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  id                TEXT PRIMARY KEY,                -- PB-1042
  seq               INTEGER NOT NULL UNIQUE,         -- 1042, allocated atomically
  status            INTEGER NOT NULL DEFAULT 0 CHECK (status BETWEEN 0 AND 5),
  customer_name     TEXT NOT NULL,
  customer_phone    TEXT NOT NULL,                   -- normalised 07XXXXXXXX
  county            TEXT NOT NULL DEFAULT 'Nairobi',
  constituency      TEXT NOT NULL DEFAULT '',
  area              TEXT NOT NULL,
  street            TEXT NOT NULL DEFAULT '',
  landmark          TEXT NOT NULL DEFAULT '',
  rider_note        TEXT NOT NULL DEFAULT '',
  subtotal          INTEGER NOT NULL CHECK (subtotal >= 0),
  discount          INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0),
  fee               INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0),
  total             INTEGER NOT NULL CHECK (total >= 0),
  coupon_code       TEXT,
  receipt           TEXT,                            -- UNIQUE below, NULL until paid
  payment_method    TEXT,                            -- paystack | offline | demo
  payment_ref       TEXT,                            -- Paystack reference
  paid_at           INTEGER,
  tracking_token    TEXT NOT NULL UNIQUE,
  -- optional client-generated key so a double-tap on "Place order" cannot
  -- create two tickets. NULL is allowed (and unbounded) for normal orders.
  request_key       TEXT,
  prompts_sent      INTEGER NOT NULL DEFAULT 0,
  rider_name        TEXT NOT NULL DEFAULT '',
  rider_phone       TEXT NOT NULL DEFAULT '',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  ready_at          INTEGER,
  dispatched_at     INTEGER,
  delivered_at      INTEGER,
  CHECK (status <> 4 OR (receipt IS NOT NULL AND length(trim(receipt)) > 0)),
  CHECK (total = subtotal - discount + fee)
);

-- Uniqueness of a receipt is what defeats replay: one M-Pesa code, one order.
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_receipt
  ON orders(receipt) WHERE receipt IS NOT NULL AND trim(receipt) <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_request_key
  ON orders(request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_phone ON orders(customer_phone);
CREATE INDEX IF NOT EXISTS idx_orders_updated ON orders(updated_at);

CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  name       TEXT NOT NULL,                          -- snapshot at order time
  price      INTEGER NOT NULL CHECK (price >= 0),    -- snapshot, server-priced
  qty        INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 20),
  note       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- ---------------------------------------------------------------------------
-- audit_log: who did what, to what. Every state change, price edit and login
-- failure lands here so the owner can answer "who marked that paid?".
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  actor   TEXT NOT NULL,                             -- owner | staff:<name> | customer | system
  action  TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  detail  TEXT NOT NULL DEFAULT '',
  ip      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);

-- ---------------------------------------------------------------------------
-- leads: "Notify me" phone captures for Beef / Chicken / Goat / Lamb.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS leads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  phone      TEXT NOT NULL UNIQUE,
  meat       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  source     TEXT NOT NULL DEFAULT 'storefront'
);

-- ---------------------------------------------------------------------------
-- rate_limits: fixed-window counters in D1, so PIN guessing is limited even
-- across edge locations. `bucket` is e.g. "staff-pin:<ip>".
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       TEXT PRIMARY KEY,
  count        INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- media: owner photo uploads stored in D1 (no paid R2 bucket needed).
-- Served with immutable caching from /api/media/:id.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  mime       TEXT NOT NULL,
  bytes      BLOB NOT NULL,
  width      INTEGER NOT NULL DEFAULT 0,
  height     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- Atomic sequence allocator for PB-XXXX (survives concurrent checkouts).
CREATE TABLE IF NOT EXISTS counters (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT OR IGNORE INTO counters (name, value) VALUES ('order_seq', 1043);
