-- Named staff download presets and an append-only download log.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261005120000_photo_releases.sql.
-- Do not apply from the agent.
--
-- Preset rows are the source of truth for the asset-detail picker, the library
-- card menu, and GET /api/assets/[id]/download. The app reads and writes them
-- through db() as asset_library_app. Deactivate instead of deleting a preset.
-- download_events is append-only (who downloaded which asset, with which preset).

create table asset_library.download_presets (
  id           uuid        primary key default gen_random_uuid(),
  name         text        not null check (char_length(btrim(name)) between 1 and 80),
  slug         text        not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  format       text        not null check (format in ('original', 'jpg', 'png', 'webp')),
  max_width    int         check (max_width is null or max_width between 1 and 10000),
  max_height   int         check (max_height is null or max_height between 1 and 10000),
  quality      int         check (quality is null or (quality between 1 and 100)),
  crop_aspect  text        check (crop_aspect is null or crop_aspect ~ '^[1-9][0-9]*:[1-9][0-9]*$'),
  sort_order   int         not null default 0,
  active       boolean     not null default true,
  created_at   timestamptz not null default now()
);

comment on table asset_library.download_presets is
  'Named Cloudinary download transforms. NULL crop_aspect means no crop. format original delivers the stored file.';
comment on column asset_library.download_presets.slug is
  'Lowercase kebab. Used as ?preset= and in the attachment filename.';
comment on column asset_library.download_presets.crop_aspect is
  'Width:height, for example 1:1. NULL means no crop.';

create table asset_library.download_events (
  id         uuid        primary key default gen_random_uuid(),
  asset_id   uuid        not null references asset_library.assets (id) on delete cascade,
  preset_id  uuid        references asset_library.download_presets (id) on delete set null,
  user_email text        not null check (btrim(user_email) <> ''),
  created_at timestamptz not null default now()
);

comment on table asset_library.download_events is
  'One row per staff download that reached the redirect. A log failure must not block the download.';

create index download_events_asset_created_idx
  on asset_library.download_events (asset_id, created_at desc);

insert into asset_library.download_presets
  (name, slug, format, max_width, max_height, quality, crop_aspect, sort_order, active)
values
  ('Original',      'original',      'original', null, null, null, null,  0, true),
  ('Web large',     'web-large',     'jpg',      1600, null, 80,   null,  1, true),
  ('Social square', 'social-square', 'jpg',      1080, 1080, 85,   '1:1', 2, true),
  ('Email / small', 'email-small',   'jpg',       800, null, 75,   null,  3, true);

-- ---------------------------------------------------------------------------
-- Grants + RLS (same pattern as photo releases)
-- ---------------------------------------------------------------------------
-- Writes (preset CRUD and the download log) go through db() as asset_library_app,
-- so that role needs DML, not SELECT alone.

alter table asset_library.download_presets enable row level security;
alter table asset_library.download_events  enable row level security;

grant select, insert, update on asset_library.download_presets to asset_library_app;
grant select, insert         on asset_library.download_events  to asset_library_app;

revoke delete, truncate on asset_library.download_presets from asset_library_app;
revoke delete, truncate on asset_library.download_events  from asset_library_app;

create policy asset_library_app_select on asset_library.download_presets
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.download_presets
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.download_presets
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.download_events
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.download_events
  for insert to asset_library_app with check (true);
