-- Cloudflare phase 1: originals in R2.
--
-- New originals (files over the Cloudinary limit) go to the private R2 bucket. Rows written by
-- 20261012150000_asset_originals_storage.sql keep their Supabase Storage original until the
-- backfill copies them. `original_storage` says which store `original_storage_path` belongs to;
-- the path column is now the generic object key in that store (R2 keys and Supabase paths have
-- the same opaque shape: originals/<upload id>/<uuid>).
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261012150000_asset_originals_storage.sql. Do not run it from the app.

begin;

alter table asset_library.assets
  add column if not exists original_storage text
    check (original_storage is null or original_storage in ('r2', 'supabase'));

alter table asset_library.asset_versions
  add column if not exists original_storage text
    check (original_storage is null or original_storage in ('r2', 'supabase'));

-- Everything stored before this migration is in Supabase Storage.
update asset_library.assets
   set original_storage = 'supabase'
 where original_storage_path is not null and original_storage is null;

update asset_library.asset_versions
   set original_storage = 'supabase'
 where original_storage_path is not null and original_storage is null;

-- Writers that predate this column (the PR #76 app, still deployed while this is applied) set
-- only original_storage_path. Fill the store for them: a path with no store is Supabase, and no
-- path means no store. New code always names the store when it writes a path.
create or replace function asset_library.normalize_original_storage()
returns trigger
language plpgsql
as $$
begin
  if new.original_storage_path is null then
    new.original_storage := null;
  elsif new.original_storage is null then
    new.original_storage := 'supabase';
  end if;
  return new;
end
$$;

drop trigger if exists assets_normalize_original_storage on asset_library.assets;
create trigger assets_normalize_original_storage
  before insert or update of original_storage_path, original_storage on asset_library.assets
  for each row execute function asset_library.normalize_original_storage();

drop trigger if exists asset_versions_normalize_original_storage on asset_library.asset_versions;
create trigger asset_versions_normalize_original_storage
  before insert or update of original_storage_path, original_storage on asset_library.asset_versions
  for each row execute function asset_library.normalize_original_storage();

grant execute on function asset_library.normalize_original_storage() to asset_library_app;

-- A path always has a store, and a store always has a path.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'assets_original_storage_pair') then
    alter table asset_library.assets
      add constraint assets_original_storage_pair
      check ((original_storage is null) = (original_storage_path is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'asset_versions_original_storage_pair') then
    alter table asset_library.asset_versions
      add constraint asset_versions_original_storage_pair
      check ((original_storage is null) = (original_storage_path is null));
  end if;
end
$$;

comment on column asset_library.assets.original_storage is
  'Where original_storage_path lives: r2 (Cloudflare R2 bucket, new uploads) or supabase (Storage bucket asset-originals, older rows until backfilled). Null when Cloudinary holds the original.';
comment on column asset_library.assets.original_storage_path is
  'Opaque object key of the current version''s original in the store named by original_storage. Null when Cloudinary holds the original. Served only through short-lived signed URLs; never sent to a browser.';
comment on column asset_library.asset_versions.original_storage is
  'Where original_storage_path lives for this version: r2 or supabase. Null when Cloudinary holds the original.';
comment on column asset_library.asset_versions.original_storage_path is
  'Opaque object key of this version''s original in the store named by original_storage, or null.';

-- The Supabase → R2 backfill moves an original by rewriting only these two columns.
-- asset_library_app has no other UPDATE on asset_versions.
grant update (original_storage, original_storage_path) on asset_library.asset_versions to asset_library_app;

-- Version 1 copies the store too (same body as 20261012150000 plus one column).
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
    original_storage_path, original_bytes, original_width, original_height, original_storage
  ) values (
    new.id, 1, new.cloudinary_public_id, new.cloudinary_url,
    new.filename, new.mime_type, new.file_size_bytes, new.uploaded_by, new.created_at,
    new.content_sha256,
    new.original_storage_path, new.original_bytes, new.original_width, new.original_height,
    new.original_storage
  ) returning id into vid;
  update asset_library.assets
     set current_version_id = vid
   where id = new.id;
  return new;
end
$$;

-- Backfill lookups.
create index if not exists assets_original_storage_supabase_idx
  on asset_library.assets (id)
  where original_storage = 'supabase';
create index if not exists asset_versions_original_storage_supabase_idx
  on asset_library.asset_versions (id)
  where original_storage = 'supabase';

-- Feature toggle (jsonb boolean). A missing key reads as true in the app.
insert into asset_library.app_settings (key, value)
values ('r2_originals', 'true'::jsonb)
on conflict (key) do nothing;

commit;
