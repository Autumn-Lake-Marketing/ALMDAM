-- Optional 30-day deletion of stored files for rejected assets.
--
-- The library row stays, including content_sha256, so a later upload of the same
-- bytes is still flagged as a duplicate. purged_at is set only after every stored
-- copy (Cloudinary, Supabase asset-originals, and R2) for every version is gone.
-- keep_rejected stops the cleanup for that rejection. A new reject clears the flag.
-- A new file version clears both, because the rejected state is cleared too.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app already has UPDATE on assets, which covers these columns.
-- Apply out-of-band after merge (Director), after 20261012160100_dropbox_r2_jobs.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent. The setting is off until an admin turns it on.
-- A missing key still reads as off in the app.

alter table asset_library.assets
  add column if not exists keep_rejected boolean not null default false;

alter table asset_library.assets
  add column if not exists purged_at timestamptz;

comment on column asset_library.assets.keep_rejected is
  'When true, the rejected-file cleanup leaves this rejection''s stored files in place. Cleared when the file is rejected again or a new version is uploaded.';

comment on column asset_library.assets.purged_at is
  'When the stored files for a rejected asset were deleted. The row, status, and content hash stay. Null until every version''s Cloudinary file and original are gone.';

create index if not exists assets_rejected_purge_due_idx
  on asset_library.assets (rejected_at)
  where status = 'rejected' and purged_at is null and keep_rejected = false;

insert into asset_library.app_settings (key, value)
values ('rejected_auto_delete_enabled', 'false'::jsonb)
on conflict (key) do nothing;
