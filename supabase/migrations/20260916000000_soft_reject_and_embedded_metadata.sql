-- Soft reject (intake/review) + embedded file metadata (EXIF/IPTC/XMP snapshot).
-- rejected is distinct from restricted: restrict is library visibility; reject
-- sends the item back to the uploader on the same upload link.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app (existing SELECT/INSERT/UPDATE on assets covers new columns)
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads these columns / the new enum value. Do not apply from
-- the agent.
--
-- ADD VALUE is first and the new enum label is not used by later statements
-- in this file, so one transaction is safe on Postgres 12+.

alter type asset_library.asset_status add value if not exists 'rejected';

alter table asset_library.assets
  add column if not exists rejection_reason text,
  add column if not exists rejected_at timestamptz,
  add column if not exists rejected_by text,
  add column if not exists embedded_metadata jsonb;

comment on column asset_library.assets.rejection_reason is
  'Required reason when status is rejected. Soft reject is intake/review (uploader resubmits on the same link). Distinct from restricted, which hides the asset from the default library.';

comment on column asset_library.assets.rejected_at is
  'When the current (or last) soft reject was recorded. Kept after resubmit until approve or restrict.';

comment on column asset_library.assets.rejected_by is
  'Who recorded the soft reject. Cleared on approve or restrict.';

comment on column asset_library.assets.embedded_metadata is
  'EXIF/IPTC/XMP snapshot for the current file: captured_at, camera, title, description, keywords. Null when nothing useful was present.';

alter table asset_library.assets
  drop constraint if exists assets_rejection_reason_len;
alter table asset_library.assets
  add constraint assets_rejection_reason_len
  check (rejection_reason is null or char_length(rejection_reason) <= 2000);

alter table asset_library.assets
  drop constraint if exists assets_embedded_metadata_object;
alter table asset_library.assets
  add constraint assets_embedded_metadata_object
  check (embedded_metadata is null or jsonb_typeof(embedded_metadata) = 'object');
