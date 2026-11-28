-- Reserve capped coupons in the same D1 transaction as order insertion.
-- The prior read-then-increment sequence allowed parallel checkouts to redeem
-- a max_uses=1 code more than once. The trigger is the final serialization
-- point; a failed order batch also rolls the increment back.
CREATE TRIGGER IF NOT EXISTS orders_coupon_limit
BEFORE INSERT ON orders
WHEN NEW.coupon_code IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM coupons
     WHERE code = NEW.coupon_code
       AND active = 1
       AND (max_uses IS NULL OR uses < max_uses)
  ) THEN RAISE(ABORT, 'coupon exhausted') END;

  UPDATE coupons
     SET uses = uses + 1
   WHERE code = NEW.coupon_code;
END;
