-- In-app notifications and asset expiry dates.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006100000_activity_log_search_events.sql.
-- Do not apply from the agent.
--
-- authenticated may SELECT only its own notifications (Realtime). No other
-- asset_library table is granted to authenticated or anon.

-- Fresh databases: this file seeds a jsonb string (asset_expiry_bypass_role) below, so the
-- app_settings check must allow strings first. Same definition as
-- 20261006115000_app_settings_string_values.sql; harmless where both already ran.
alter table asset_library.app_settings
  drop constraint if exists app_settings_value_check;

alter table asset_library.app_settings
  add constraint app_settings_value_check
  check (jsonb_typeof(value) in ('boolean', 'string'));

create table asset_library.notifications (
  id                uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null,
  kind              text not null,
  title             text not null,
  link_path         text,
  entity_type       text,
  entity_id         text,
  dedupe_key        text,
  created_at        timestamptz not null default now(),
  read_at           timestamptz
);

comment on table asset_library.notifications is
  'Staff bell. Titles carry ids and links only. No resident names, filenames, or request text.';

create unique index notifications_dedupe_idx
  on asset_library.notifications (recipient_user_id, dedupe_key)
  where dedupe_key is not null;

create index notifications_recipient_idx
  on asset_library.notifications (recipient_user_id, created_at desc);

alter table asset_library.notifications enable row level security;

grant select, insert, update, delete on asset_library.notifications to asset_library_app;
revoke truncate on asset_library.notifications from asset_library_app;

revoke all on asset_library.notifications from anon, public;

grant usage on schema asset_library to authenticated;
grant select on asset_library.notifications to authenticated;
revoke insert, update, delete, truncate on asset_library.notifications from authenticated;

create policy asset_library_app_select on asset_library.notifications
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.notifications
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.notifications
  for update to asset_library_app using (true) with check (true);
create policy asset_library_app_delete on asset_library.notifications
  for delete to asset_library_app using (true);

create policy notifications_own_select on asset_library.notifications
  for select to authenticated
  using (recipient_user_id = auth.uid());

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
        from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'asset_library'
         and tablename = 'notifications'
    ) then
      alter publication supabase_realtime add table asset_library.notifications;
    end if;
  end if;
end $$;

alter table asset_library.assets
  add column if not exists expires_at timestamptz,
  add column if not exists expiry_action text not null default 'restrict',
  add column if not exists expired_at timestamptz,
  add column if not exists pre_expiry_status asset_library.asset_status;

alter table asset_library.assets
  drop constraint if exists assets_expiry_action_valid;
alter table asset_library.assets
  add constraint assets_expiry_action_valid
  check (expiry_action in ('restrict', 'archive'));

alter table asset_library.assets
  drop constraint if exists assets_restriction_reason_valid;
alter table asset_library.assets
  add constraint assets_restriction_reason_valid
  check (
    restriction_reason is null
    or restriction_reason in ('manual', 'release_expired', 'release_revoked', 'asset_expired')
  );

comment on column asset_library.assets.expires_at is
  'First instant the asset is expired (UTC). Null means no asset expiry.';
comment on column asset_library.assets.expiry_action is
  'restrict (default) or archive, applied when expires_at is reached.';
comment on column asset_library.assets.expired_at is
  'When the expiry job marked this asset. Cleared when an admin extends or clears the date.';
comment on column asset_library.assets.pre_expiry_status is
  'Status restored when an admin extends an auto-expired asset.';

create index if not exists assets_expires_at_idx
  on asset_library.assets (expires_at)
  where expires_at is not null;

alter table asset_library.library_share_links
  add column if not exists open_count integer not null default 0,
  add column if not exists first_opened_at timestamptz,
  add column if not exists opens_on date,
  add column if not exists opens_on_count integer not null default 0,
  add column if not exists rollup_notified_on date;

alter table asset_library.collection_share_links
  add column if not exists created_by_email text,
  add column if not exists open_count integer not null default 0,
  add column if not exists first_opened_at timestamptz,
  add column if not exists opens_on date,
  add column if not exists opens_on_count integer not null default 0,
  add column if not exists rollup_notified_on date;

comment on column asset_library.collection_share_links.created_by_email is
  'Staff email that created the gallery link. Null on rows from before this column.';

insert into asset_library.app_settings (key, value)
values
  ('notifications_enabled', 'true'::jsonb),
  ('slack_notifications_enabled', 'true'::jsonb),
  ('asset_expiry_enabled', 'true'::jsonb),
  ('asset_expiry_bypass_role', '"approver"'::jsonb)
on conflict (key) do nothing;
