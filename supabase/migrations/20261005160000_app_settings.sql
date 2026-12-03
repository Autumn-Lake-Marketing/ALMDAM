-- Admin feature toggles. Defaults are on so current behavior stays until flipped.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261005150000_library_share_links.sql.
-- Do not apply from the agent.
--
-- Keys (jsonb booleans):
--   photo_releases_enabled
--   photo_releases_require_checklist_on_approve
--   core_assets_enabled
-- The app reads and writes them through db() as asset_library_app.
-- A missing table is treated as every flag on.

create table asset_library.app_settings (
  key               text        primary key,
  value             jsonb       not null check (jsonb_typeof(value) = 'boolean'),
  updated_at        timestamptz not null default now(),
  updated_by_email  text
);

comment on table asset_library.app_settings is
  'Admin feature toggles. value is a jsonb boolean. Missing keys read as true.';
comment on column asset_library.app_settings.key is
  'photo_releases_enabled, photo_releases_require_checklist_on_approve, or core_assets_enabled.';

insert into asset_library.app_settings (key, value)
values
  ('photo_releases_enabled', 'true'::jsonb),
  ('photo_releases_require_checklist_on_approve', 'true'::jsonb),
  ('core_assets_enabled', 'true'::jsonb);

alter table asset_library.app_settings enable row level security;

grant select, insert, update on asset_library.app_settings to asset_library_app;

revoke delete, truncate on asset_library.app_settings from asset_library_app;

create policy asset_library_app_select on asset_library.app_settings
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.app_settings
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.app_settings
  for update to asset_library_app using (true) with check (true);
