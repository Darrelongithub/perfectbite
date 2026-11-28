-- ---------------------------------------------------------------------------
-- 0003: reviews + marketing attribution
--
-- Two additions, both about *trust* and *traction*:
--
--   reviews      Verified-purchase reviews. A review can only be written by
--                someone holding the order's tracking token, only for an order
--                that was actually delivered (status 5), and only once per
--                order. Nothing appears on the storefront until the owner
--                approves it, so the homepage wall can never be gamed.
--
--   orders.utm_* The marketing channel a sale actually came from. Captured on
--                the first page view, carried through checkout, stored with the
--                order, and rolled up in the owner's "Where Orders Come From".
--                These are also what makes the retargeting pixels meaningful:
--                without attribution the owner cannot tell TikTok from Google.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- reviews
--
-- `order_id` is UNIQUE: one delivered pack, one review, forever. That is a
-- database guarantee rather than an application check, so a replayed request or
-- a double-tap cannot produce two reviews for the same order.
--
-- `approved` gates the public wall. Only approved rows are ever serialised into
-- the homepage, JSON-LD AggregateRating, or any landing page, which means an
-- unmoderated review is invisible outside /admin rather than merely hidden in
-- the UI.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reviews (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  TEXT NOT NULL DEFAULT '',              -- '' = reviewed the whole order
  name        TEXT NOT NULL DEFAULT '',              -- first name, owner-editable
  rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body        TEXT NOT NULL DEFAULT '',
  approved    INTEGER NOT NULL DEFAULT 0,            -- 1 = shown on the storefront
  created_at  INTEGER NOT NULL,
  approved_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_order ON reviews(order_id);
CREATE INDEX IF NOT EXISTS idx_reviews_public ON reviews(approved, created_at DESC);

-- ---------------------------------------------------------------------------
-- Attribution on the order itself.
--
-- Nullable on purpose: a WhatsApp order typed in by staff, or a returning
-- customer with a saved cookie, genuinely has no source, and NULL says that
-- honestly. Empty string is normalised to NULL in code so the GROUP BY in
-- /admin does not grow a blank bucket.
-- ---------------------------------------------------------------------------
ALTER TABLE orders ADD COLUMN utm_source TEXT;
ALTER TABLE orders ADD COLUMN utm_medium TEXT;
ALTER TABLE orders ADD COLUMN utm_campaign TEXT;
ALTER TABLE orders ADD COLUMN referrer TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_source ON orders(utm_source, created_at);
