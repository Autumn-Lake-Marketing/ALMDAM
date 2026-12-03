-- R2 image engine (phase 2 of moving off Cloudinary): admin switch, seeded OFF.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app already has select, insert, and update on app_settings.
-- Apply out-of-band after merge (Director), after 20261018120000_facility_details.sql.
-- Do not apply from the agent.
--
-- r2_image_engine_enabled (jsonb boolean) starts OFF: every preview and download size keeps
-- coming from Cloudinary. A missing key also reads as off, so the app behaves the same before
-- and after this file is applied. MEDIA_BACKEND=cloudinary|r2 in the environment overrides it
-- per deployment (lib/media-backend.ts).
--
-- No new tables: derivatives live in the existing R2 bucket under derived/<hash>/<hash>.<ext>
-- and are found by key, not by a database row.
--
-- Additive and idempotent (on conflict do nothing keeps any value an admin already chose).

insert into asset_library.app_settings (key, value)
values ('r2_image_engine_enabled', 'false'::jsonb)
on conflict (key) do nothing;

-- TAIL: nothing to drop or delete in this migration.
