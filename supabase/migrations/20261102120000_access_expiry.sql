-- Access that ends on a date (Oct 29, 2026, item 5).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261101120100_file_share_links.sql.
-- Do not apply from the agent.
--
-- REQUIRED. Additive and idempotent: one new nullable column. Nothing existing is dropped,
-- renamed, or changed, and no row is written, so every existing share keeps "no end date" and
-- nobody's access changes when this is applied. Catalog-only on Postgres 11+ (no table rewrite),
-- safe while the app runs, and safe to run twice (IF NOT EXISTS).
--
--   asset_guest_shares.expires_at   when one file's share with one Guest stops counting (null:
--                                   never). Set when an approver approves a guest's access request
--                                   (1 day, 1 week, 1 month, a date, or Never) or in the file page's
--                                   Share dialog. After it passes the Guest sees the file watermarked
--                                   again, with no downloads; the row stays (rows are never deleted).
--
-- The "Anyone with the link" link in the Share dialog uses library_share_links.expires_at, which
-- already exists (20261005150000_library_share_links.sql); no change is needed there.
--
-- Grants are unchanged: asset_library_app already has select, insert, update on the table (a
-- table-level grant covers the new column). The app reads the column through to_jsonb, so it works
-- before this is applied: every share reads as never ending, and choosing an end date answers 409
-- "apply the migration" (Never still saves).
--
-- Verification (after applying):
--   -- the column exists and is nullable (expect 1 row: expires_at | timestamp with time zone | YES)
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema = 'asset_library' and table_name = 'asset_guest_shares' and column_name = 'expires_at';
--   -- no existing share was given an end date (expect 0)
--   select count(*) from asset_library.asset_guest_shares where expires_at is not null;
--   -- the app role can still read, add, and change rows, and cannot delete them (expect t, t, t, f)
--   select has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'select'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'insert'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'update'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'delete');

begin;

alter table asset_library.asset_guest_shares
  add column if not exists expires_at timestamptz;

comment on column asset_library.asset_guest_shares.expires_at is
  'When this share stops counting (null: never). After it passes the Guest sees the file watermarked again, with no downloads.';

commit;
