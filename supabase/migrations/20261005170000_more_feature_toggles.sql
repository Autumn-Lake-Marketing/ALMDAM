-- More admin feature toggles. Defaults are on so current behavior stays until flipped.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261005160000_app_settings.sql.
-- Do not apply from the agent.
--
-- Additive seed only. Existing rows are left alone (ON CONFLICT DO NOTHING).
-- Missing keys still read as true in the app.
--
-- Keys (jsonb booleans):
--   share_links_enabled
--   dropbox_import_enabled
--   public_upload_links_enabled
--   bulk_actions_enabled
--   ai_tagging_enabled
--   download_presets_admin_enabled

insert into asset_library.app_settings (key, value)
values
  ('share_links_enabled', 'true'::jsonb),
  ('dropbox_import_enabled', 'true'::jsonb),
  ('public_upload_links_enabled', 'true'::jsonb),
  ('bulk_actions_enabled', 'true'::jsonb),
  ('ai_tagging_enabled', 'true'::jsonb),
  ('download_presets_admin_enabled', 'true'::jsonb)
on conflict (key) do nothing;
