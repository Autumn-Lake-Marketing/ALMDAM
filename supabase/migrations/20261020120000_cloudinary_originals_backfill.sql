-- Cloudflare phase 4, step 2: copy Cloudinary-only originals into R2
-- (npm run backfill:cloudinary-originals).
--
-- The backfill records each copy the way a dual-write upload does: original_storage = 'r2', the
-- key, original_bytes, original_width/height, and content_sha256 where it was empty. Version 2+
-- rows already exist, so asset_library_app needs to UPDATE those columns on asset_versions.
--
-- 1. Column grants on asset_versions for original_bytes, original_width, original_height, and
--    content_sha256 (original_storage and original_storage_path were granted by
--    20261012160000_r2_originals.sql).
-- 2. An UPDATE policy on asset_versions for asset_library_app. RLS is on and only select and
--    insert policies existed, so every version UPDATE matched zero rows. This also makes the
--    version half of the Supabase → R2 backfill (npm run backfill:originals) take effect.
-- 3. A guard: an existing content_sha256 on a version can never be changed, only filled in.
-- 4. set_updated_at keeps assets.updated_at when an update only records where the original is
--    (and fills an empty hash), so the copy does not reorder "recently updated" in the Library.
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261019120000_r2_image_engine.sql. Do not run it from the app.

begin;

grant update (original_bytes, original_width, original_height, content_sha256)
  on asset_library.asset_versions to asset_library_app;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'asset_library' and tablename = 'asset_versions' and policyname = 'asset_library_app_update'
  ) then
    create policy asset_library_app_update on asset_library.asset_versions
      for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

-- A version's hash is part of its history: fill it in once, never change it.
create or replace function asset_library.asset_versions_guard_hash()
returns trigger
language plpgsql
as $$
begin
  if old.content_sha256 is not null and new.content_sha256 is distinct from old.content_sha256 then
    raise exception 'asset_versions.content_sha256 cannot be changed once set'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists asset_versions_guard_hash on asset_library.asset_versions;
create trigger asset_versions_guard_hash
  before update of content_sha256 on asset_library.asset_versions
  for each row execute function asset_library.asset_versions_guard_hash();

grant execute on function asset_library.asset_versions_guard_hash() to asset_library_app;

-- Same body as 20260915000002_set_updated_at_non_assets.sql, plus the second assets branch.
create or replace function asset_library.set_updated_at()
returns trigger
language plpgsql
as $$
declare
  storage_cols text[] := array[
    'updated_at', 'original_storage', 'original_storage_path', 'original_bytes',
    'original_width', 'original_height', 'content_sha256'
  ];
begin
  if tg_table_name = 'assets' and tg_op = 'UPDATE' then
    if new.view_count is distinct from old.view_count
       and new.cloudinary_public_id is not distinct from old.cloudinary_public_id
       and new.cloudinary_url is not distinct from old.cloudinary_url
       and new.filename is not distinct from old.filename
       and new.mime_type is not distinct from old.mime_type
       and new.file_size_bytes is not distinct from old.file_size_bytes
       and new.status is not distinct from old.status
       and new.source is not distinct from old.source
       and new.uploaded_by is not distinct from old.uploaded_by
       and new.submitted_at is not distinct from old.submitted_at
       and new.approved_at is not distinct from old.approved_at
       and new.approved_by is not distinct from old.approved_by
       and new.current_version_id is not distinct from old.current_version_id
       and new.content_sha256 is not distinct from old.content_sha256
       and new.upload_link_id is not distinct from old.upload_link_id
    then
      new.updated_at = old.updated_at;
      return new;
    end if;
    -- Recording where the original is stored (the R2 backfills) is not an edit of the file.
    -- Only when one of those columns really changed: a bare touch still bumps updated_at.
    if (to_jsonb(new) - storage_cols) = (to_jsonb(old) - storage_cols)
       and (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at')
       and (old.content_sha256 is null or new.content_sha256 is not distinct from old.content_sha256)
    then
      new.updated_at = old.updated_at;
      return new;
    end if;
  end if;
  new.updated_at = now();
  return new;
end
$$;

commit;
