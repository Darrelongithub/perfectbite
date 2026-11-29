-- =====================================================================
-- Perfect Bite · Owner / Staff accounts redesign (0007)
--   * Unified username + password/PIN accounts on the existing `staff`
--     table (no second user store): `username` (unique, case-insensitive)
--     and `account_role` ('admin' | 'staff') distinguish the owner from
--     regular staff. Legacy kitchen roles (Kitchen/Packing/Dispatch) are
--     kept as valid `role` values for existing rows, but new accounts use
--     'Staff' / 'Admin' and the kitchen workflow restrictions are gone.
--   * Default administrator seeded here: username `admin`, password/PIN
--     `0000` (salted SHA-256, salt a1b2c3d4e5f60708). The runtime also
--     calls ensureDefaultAdmin() on login so the account works even if
--     this seed was skipped. Change it from Staff & Accounts immediately
--     after first sign-in.
--   * `orders.expected_at`: per-order expected completion time, set at
--     checkout from the `expected_minutes` setting (default 90). Orders
--     without it fall back to created_at + expected_minutes. Overdue is
--     computed server-side from this value (see functions/lib/orders.ts).
--   * Settings: `overdue_minutes` (default 60, legacy stuck threshold),
--     `expected_minutes` (default 90), `paystack_public_key` (public key
--     only — the secret key is NEVER stored in D1; it stays a Cloudflare
--     Pages secret). M-Pesa Till/Paybill/Account already live in settings.
-- =====================================================================

-- Rebuild `staff` so `role` can be Staff/Admin and the new columns exist
-- with proper constraints. Data-preserving: every existing login, PIN
-- hash, epoch and audit trail row survives untouched.
CREATE TABLE IF NOT EXISTS staff_new (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'Staff'
                CHECK (role IN ('Kitchen', 'Packing', 'Dispatch', 'Staff', 'Admin')),
  username      TEXT,
  account_role  TEXT NOT NULL DEFAULT 'staff' CHECK (account_role IN ('admin', 'staff')),
  pin_hash      TEXT NOT NULL,
  pin_salt      TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  revoked       INTEGER NOT NULL DEFAULT 0,
  last_login    INTEGER,
  created_at    INTEGER NOT NULL,
  session_epoch INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO staff_new
  (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, last_login, created_at, session_epoch)
SELECT
  id,
  name,
  role,
  NULL,
  CASE WHEN role = 'Admin' THEN 'admin' ELSE 'staff' END,
  pin_hash,
  pin_salt,
  active,
  revoked,
  last_login,
  created_at,
  COALESCE(session_epoch, 0)
FROM staff;

DROP TABLE staff;
ALTER TABLE staff_new RENAME TO staff;

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_username
  ON staff(username COLLATE NOCASE) WHERE username IS NOT NULL AND trim(username) <> '';
CREATE INDEX IF NOT EXISTS idx_staff_account_role ON staff(account_role, active);

-- Give every pre-existing login a username derived from its id so the
-- unified username sign-in works for them too (id `s1` → username `s1`).
UPDATE staff SET username = id WHERE username IS NULL OR trim(username) = '';

-- Default administrator: admin / 0000 (salted SHA-256 of "a1b2c3d4e5f60708:0000").
INSERT OR IGNORE INTO staff
  (id, name, role, username, account_role, pin_hash, pin_salt, active, revoked, created_at, session_epoch)
VALUES
  ('admin', 'Administrator', 'Admin', 'admin', 'admin',
   'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793',
   'a1b2c3d4e5f60708', 1, 0, 1730000000000, 1);

-- Per-order expected completion time (set at checkout; NULL = derive it).
ALTER TABLE orders ADD COLUMN expected_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_orders_expected ON orders(expected_at) WHERE expected_at IS NOT NULL;

-- Business settings for overdue detection + public Paystack key.
INSERT OR IGNORE INTO settings (key, value, is_public, updated_at) VALUES
  ('overdue_minutes', '60', 0, 1730000000000),
  ('expected_minutes', '90', 0, 1730000000000),
  ('paystack_public_key', '', 1, 1730000000000);
