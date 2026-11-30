-- =====================================================================
-- Perfect Bite · Lipa na M-Pesa fallback options & M-Pesa help line (0009)
--   * mpesa_pochi — the shop's Pochi la Biashara phone number. When the
--     STK push prompt fails or is unavailable, customers pay with
--     "Lipa na M-Pesa → Pochi la Biashara" to this number, then submit
--     their M-Pesa confirmation code on the tracker for verification.
--   * help_phone  — the help line the customer is told to call when the
--     M-Pesa confirmation is taking too long ("please wait for your
--     M-Pesa message to be confirmed … contact the help line").
--   Both are public, admin-editable settings. Non-destructive: existing
--   databases simply gain the two keys with empty values (disabled).
-- =====================================================================

INSERT OR IGNORE INTO settings (key, value, is_public, updated_at) VALUES
  ('mpesa_pochi', '', 1, 1764480000000),
  ('help_phone',  '', 1, 1764480000000);
