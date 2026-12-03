-- Exact SHA-256 of file bytes for duplicate detection.
-- Stored on the current-version snapshot (assets) and each history row
-- (asset_versions). Existing rows stay null; new uploads must set the hash.
-- Index is non-unique so staff Continue (second copy) and Add as version
-- are allowed. No perceptual / similar matching.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads content_sha256.
-- No new tables: column privileges follow the existing
-- grant select, insert, update on asset_library.assets
-- and grant select, insert on asset_library.asset_versions.

alter table asset_library.assets
  add column content_sha256 text
    check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$');

alter table asset_library.asset_versions
  add column content_sha256 text
    check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$');

comment on column asset_library.assets.content_sha256 is
  'SHA-256 (lowercase hex) of the current version file bytes. Snapshot; history is asset_versions.content_sha256. Null on rows uploaded before this column.';

comment on column asset_library.asset_versions.content_sha256 is
  'SHA-256 (lowercase hex) of this version file bytes. Indexed for duplicate lookup. Not unique so Continue / Add as version remain allowed.';

create index asset_versions_content_sha256_idx
  on asset_library.asset_versions (content_sha256)
  where content_sha256 is not null;

-- Copy the snapshot hash onto v1 the same way filename/mime/size already copy.
create or replace function asset_library.assets_insert_initial_version()
returns trigger
language plpgsql
as $$
declare
  vid uuid;
begin
  insert into asset_library.asset_versions (
    asset_id, version_number, cloudinary_public_id, cloudinary_url,
    filename, mime_type, file_size_bytes, uploaded_by, created_at, content_sha256
  ) values (
    new.id, 1, new.cloudinary_public_id, new.cloudinary_url,
    new.filename, new.mime_type, new.file_size_bytes, new.uploaded_by, new.created_at,
    new.content_sha256
  ) returning id into vid;
  update asset_library.assets
     set current_version_id = vid
   where id = new.id;
  return new;
end
$$;
