-- Duplicate checks on upload (staff and public links) look up assets by content hash and by
-- case-insensitive filename. asset_versions.content_sha256 already has an index
-- (20260914000002_content_sha256.sql); assets had neither.
--
-- Apply out-of-band after merge (Director). Do not apply from the agent.
-- Additive and idempotent. Plain create index (not concurrently) so it can run inside begin/commit;
-- the assets table is small enough that the short lock is fine.

begin;

create index if not exists assets_content_sha256_idx
  on asset_library.assets (content_sha256)
  where content_sha256 is not null;

create index if not exists assets_lower_filename_idx
  on asset_library.assets (lower(filename));

commit;
