-- =====================================================================
-- Perfect Bite · D1 production features & operational hardening (0006)
--   * Owner credential storage in D1 with session_epoch revocation
--     (supports first-time setup & PIN rotation without redeploys).
--   * Customer-submitted M-Pesa receipt claim column on orders for
--     manual Till/Paybill verification (never auto-marks paid).
--   * Order cancellation, refund tracking, and support resolution notes.
--   * Full-featured coupons: percentage or fixed-KSh discounts,
--     minimum spend threshold, optional expiry timestamp, and atomic
--     trigger enforcement.
-- =====================================================================

CREATE TABLE IF NOT EXISTS owner_credentials (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  pin_hash      TEXT NOT NULL,
  pin_salt      TEXT NOT NULL,
  session_epoch INTEGER NOT NULL DEFAULT 1,
  updated_at    INTEGER NOT NULL
);

ALTER TABLE orders ADD COLUMN claimed_receipt TEXT;
ALTER TABLE orders ADD COLUMN cancelled_at INTEGER;
ALTER TABLE orders ADD COLUMN cancel_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN refunded_at INTEGER;
ALTER TABLE orders ADD COLUMN refund_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN refund_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN refund_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN support_note TEXT NOT NULL DEFAULT '';

DROP TRIGGER IF EXISTS orders_coupon_limit;

CREATE TABLE coupons_v2 (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  code       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'pct' CHECK (kind IN ('pct', 'fixed')),
  pct        INTEGER NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 90),
  amount     INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
  min_spend  INTEGER NOT NULL DEFAULT 0 CHECK (min_spend >= 0),
  expires_at INTEGER,
  active     INTEGER NOT NULL DEFAULT 1,
  max_uses   INTEGER,
  uses       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'pct' AND pct BETWEEN 1 AND 90) OR (kind = 'fixed' AND amount > 0))
);

INSERT INTO coupons_v2 (id, code, kind, pct, amount, min_spend, expires_at, active, max_uses, uses, created_at)
  SELECT id, code, 'pct', pct, 0, 0, NULL, active, max_uses, uses, created_at FROM coupons;

DROP TABLE coupons;
ALTER TABLE coupons_v2 RENAME TO coupons;

CREATE TRIGGER orders_coupon_limit
BEFORE INSERT ON orders
WHEN NEW.coupon_code IS NOT NULL
BEGIN
  SELECT CASE
    WHEN (
      SELECT COUNT(*) FROM coupons
      WHERE code = NEW.coupon_code COLLATE NOCASE
        AND active = 1
        AND (max_uses IS NULL OR uses < max_uses)
        AND (expires_at IS NULL OR expires_at > NEW.created_at)
        AND min_spend <= NEW.subtotal
    ) = 0
    THEN RAISE(ABORT, 'coupon exhausted')
  END;
  UPDATE coupons SET uses = uses + 1
    WHERE code = NEW.coupon_code COLLATE NOCASE;
END;

CREATE INDEX IF NOT EXISTS idx_orders_customer_phone ON orders (customer_phone);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log (action, at DESC);
