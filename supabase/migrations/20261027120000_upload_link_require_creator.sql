-- Outside upload links: per-link "Require who made this" (the owner's correction to PR #120).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261026120000_review_page_fixes.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: one new column with a constant default. Nothing is dropped, renamed, or
-- rewritten. ADD COLUMN ... NOT NULL DEFAULT false is a catalog-only change on Postgres 11+ (no
-- table rewrite; a brief lock), so it is safe while the app runs, and IF NOT EXISTS makes a second
-- run a no-op. Every existing link reads false (off), which is also what new links get.
--
--   upload_links.require_creator   true: visitors must fill in "Who made this?" on /u/<token> (the
--                                  form and POST /api/upload both refuse a blank one). false: the
--                                  field is optional and a blank one credits the submitter's name
--                                  and email, else "Outside upload: <link name>" (the
--                                  asset_creators trigger from 20261023120000), as before PR #120.
--
-- Before it is applied the app still works: every link reads as off (lib/upload-links.ts reads the
-- column through to_jsonb, so a missing column is false), and turning the setting on is refused
-- with "apply the migration".
--
-- asset_library_app already has select, insert, update on upload_links (20260914000000), so the new
-- column needs no grant.
--
-- Verification (after applying):
--   -- the column exists, not null, default false (expect: boolean | NO | false)
--   select data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_schema = 'asset_library' and table_name = 'upload_links' and column_name = 'require_creator';
--   -- every existing link is off (expect 0)
--   select count(*) from asset_library.upload_links where require_creator;

alter table asset_library.upload_links
  add column if not exists require_creator boolean not null default false;

comment on column asset_library.upload_links.require_creator is
  'Visitors must fill in "Who made this?" on this outside upload link. Off: optional; blank credits the submitter.';
