-- Large uploads (Walkthrough 12). Cloudinary refuses images over 10 MB, so a file over that
-- limit keeps its original in a private Supabase Storage bucket. Images also get a reduced copy
-- on Cloudinary for previews and sizes; other big files are stored only in Supabase.
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261011152000_upload_submitter_hash.sql. Do not run it from the app.
--
-- asset_library_app already has select, insert, update on assets and select, insert on
-- asset_versions at table level, so the new columns need no extra grant. Paths are opaque
-- (`originals/<upload id>/<uuid>`) and never leave the server.

begin;

alter table asset_library.assets
  add column if not exists original_storage_path text,
  add column if not exists original_bytes bigint check (original_bytes is null or original_bytes >= 0),
  add column if not exists original_width integer check (original_width is null or original_width > 0),
  add column if not exists original_height integer check (original_height is null or original_height > 0);

comment on column asset_library.assets.original_storage_path is
  'Object path in the private Storage bucket asset-originals for the current version, when the file was over the Cloudinary limit. Null when Cloudinary holds the original. Served only through 60-second signed URLs.';
comment on column asset_library.assets.original_bytes is
  'Byte size of the Storage original (file_size_bytes is the Cloudinary copy when a reduced copy was made).';

alter table asset_library.asset_versions
  add column if not exists original_storage_path text,
  add column if not exists original_bytes bigint check (original_bytes is null or original_bytes >= 0),
  add column if not exists original_width integer check (original_width is null or original_width > 0),
  add column if not exists original_height integer check (original_height is null or original_height > 0);

comment on column asset_library.asset_versions.original_storage_path is
  'Object path in the private Storage bucket asset-originals for this version, or null.';

-- Version 1 copies the original columns too (same body as 20260914000002 plus four columns).
create or replace function asset_library.assets_insert_initial_version()
returns trigger
language plpgsql
as $$
declare
  vid uuid;
begin
  insert into asset_library.asset_versions (
    asset_id, version_number, cloudinary_public_id, cloudinary_url,
    filename, mime_type, file_size_bytes, uploaded_by, created_at, content_sha256,
    original_storage_path, original_bytes, original_width, original_height
  ) values (
    new.id, 1, new.cloudinary_public_id, new.cloudinary_url,
    new.filename, new.mime_type, new.file_size_bytes, new.uploaded_by, new.created_at,
    new.content_sha256,
    new.original_storage_path, new.original_bytes, new.original_width, new.original_height
  ) returning id into vid;
  update asset_library.assets
     set current_version_id = vid
   where id = new.id;
  return new;
end
$$;

commit;

-- Private Storage bucket for originals (Supabase only; skipped elsewhere).
-- public = false and no storage.objects policies: anon and authenticated clients cannot read,
-- list, or write. The server mints signed upload URLs (one per file, after the same checks as
-- the Cloudinary signature) and 60-second signed download URLs with the service role key.
-- The project-wide upload size limit (Storage settings) must be at least 200 MB.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'storage' and c.relname = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('asset-originals', 'asset-originals', false, 209715200, null)
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit;
  end if;
end
$$;
