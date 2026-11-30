-- =====================================================================
-- Perfect Bite · Remove default & demo credentials (0008)
--   * Upgrade remediation for databases migrated under earlier versions
--     of `0007_owner_staff_accounts.sql` or runtime auto-provisioning.
--   * Purges any account still carrying a known default (`admin / 0000`)
--     or demo (`cook / 1111`, `packer / 2222`, `dispatch / 3333`) hash
--     or salt, plus any untouched auto-seeded `admin` row, while
--     preserving legitimately provisioned or password-rotated accounts.
-- =====================================================================

DELETE FROM staff
 WHERE lower(pin_hash) IN (
         'fb10b24cb214094ca9a0565acfa2c285b8fe22b37969d332119b2f85824ef793',
         '380e36ba489984e068ca35313628f86f780a9d7b4796ee1d6fa9715ecfdd951d',
         '7739fd57c09712a33ac0537d76a7e702b24d24de5c88afe6fbf4c3b1756972dd',
         '4121eb4fc73df0644075349ea654171fac660a6b443c9e1503f25da7d7347011'
       )
    OR lower(pin_salt) IN (
         'a1b2c3d4e5f60708',
         '9f2c41d1a7b3e650',
         '3b8e05c7d2a91f46',
         'c71a6e93b408d25f'
       );

CREATE TABLE IF NOT EXISTS _security_migrations (
  name       TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO _security_migrations (name, applied_at)
VALUES ('0008_remove_default_admin', 1730000000000);
