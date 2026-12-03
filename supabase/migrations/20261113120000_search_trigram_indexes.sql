-- Library word search (lib/search-match-sql.ts) asks "does this text contain these letters?" of
-- file names, tags, AI tags, and facility names. Those tests are now written as
-- `lower(<field>) like '%<words>%'` (same matches as before: the words' own %, _, and backslashes
-- are escaped), which trigram (pg_trgm) indexes on the lowercased fields can answer instead of
-- reading every row. The text found in pictures already has its own index.
--
-- Additive and idempotent: the pg_trgm extension (Supabase installs extensions into the
-- "extensions" schema) and four GIN indexes. No row changes. Plain create index (not
-- concurrently) so it can run inside begin/commit; the build reads each table once.
--
-- Apply after 20261112120000_review_queue_indexes.sql.
--
-- Verify after applying:
--   select indexname from pg_indexes where schemaname = 'asset_library'
--      and indexname in ('assets_filename_trgm_idx', 'descriptive_tags_name_trgm_idx',
--                        'ai_tags_name_trgm_idx', 'facilities_name_trgm_idx');   -- 4 rows

begin;

create extension if not exists pg_trgm with schema extensions;

create index if not exists assets_filename_trgm_idx
  on asset_library.assets using gin (lower(filename) extensions.gin_trgm_ops);

create index if not exists descriptive_tags_name_trgm_idx
  on asset_library.descriptive_tags using gin (lower(name) extensions.gin_trgm_ops);

create index if not exists ai_tags_name_trgm_idx
  on asset_library.ai_tags using gin (lower(name) extensions.gin_trgm_ops);

create index if not exists facilities_name_trgm_idx
  on asset_library.facilities using gin (lower(name) extensions.gin_trgm_ops);

commit;
