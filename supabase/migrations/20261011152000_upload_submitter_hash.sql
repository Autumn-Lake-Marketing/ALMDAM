-- Public upload links: remember which browser sent each file so the upload page lists only
-- that visitor's own files that need changes. The value is a keyed sha256 of a random cookie
-- (never the cookie itself). Older rows stay null and are not listed to anyone on the public page.
-- Additive and idempotent. The Director applies this by hand. Do not run it from the app.
-- asset_library_app already has select, insert, update on asset_library.assets (table-level),
-- so the new column needs no extra grant.

begin;

alter table asset_library.assets
  add column if not exists upload_submitter_hash text;

comment on column asset_library.assets.upload_submitter_hash is
  'Keyed sha256 of the upload-link submitter cookie (almdam_us_*). Null for staff uploads and older rows.';

create index if not exists assets_upload_link_submitter_idx
  on asset_library.assets (upload_link_id, upload_submitter_hash)
  where upload_submitter_hash is not null;

commit;
