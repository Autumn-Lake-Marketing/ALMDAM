-- Let app_settings store jsonb booleans and jsonb strings.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006110000_notifications_asset_expiry.sql.
-- Do not apply from the agent.
--
-- Production already relaxed app_settings_value_check so asset_expiry_bypass_role
-- can be the jsonb string "approver". This migration makes the repo match:
-- drop the constraint if it exists, then add it with that definition.
-- Boolean feature toggles stay jsonb booleans. Other settings are jsonb strings.

alter table asset_library.app_settings
  drop constraint if exists app_settings_value_check;

alter table asset_library.app_settings
  add constraint app_settings_value_check
  check (jsonb_typeof(value) in ('boolean', 'string'));

comment on table asset_library.app_settings is
  'Admin settings. value is a jsonb boolean (feature toggles) or a jsonb string (other settings). Missing boolean keys read as true.';

comment on column asset_library.app_settings.value is
  'jsonb boolean for feature toggles. jsonb string for other settings, such as asset_expiry_bypass_role.';
