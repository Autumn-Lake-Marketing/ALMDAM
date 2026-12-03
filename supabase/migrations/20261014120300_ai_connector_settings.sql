-- AI connector: admin switch and the highest AI level each role may grant.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app already has select, insert, and update on app_settings.
-- Apply out-of-band after merge (Director), after 20261014120200_audit_actor_kind.sql.
-- Do not apply from the agent.
--
-- ai_connector_enabled starts OFF (jsonb boolean). While it is off every AI token is refused.
-- ai_max_level_<role> are jsonb strings: none | read | contribute | review | admin, matching the
-- defaults in lib/ai-levels.ts. Guests never get a connector, so there is no guest key. A missing
-- key reads as the default in the app.
--
-- Additive and idempotent (on conflict do nothing keeps any value an admin already chose).

insert into asset_library.app_settings (key, value)
values
  ('ai_connector_enabled', 'false'::jsonb),
  ('ai_max_level_viewer', '"none"'::jsonb),
  ('ai_max_level_contributor', '"contribute"'::jsonb),
  ('ai_max_level_approver', '"review"'::jsonb),
  ('ai_max_level_admin', '"admin"'::jsonb)
on conflict (key) do nothing;

-- TAIL: nothing to drop or delete in this migration.
