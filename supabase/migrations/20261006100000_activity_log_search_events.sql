-- Append-only activity log and recent-search events.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261005170000_more_feature_toggles.sql.
-- Do not apply from the agent.
--
-- audit_log is append-only. Undo inserts a new bulk.undo row; it never updates
-- or deletes history. search_events allows delete only so a user can clear
-- their recent searches. Admin reads go through the app (requireRole admin),
-- not through anon or authenticated.

create table asset_library.audit_log (
  id            bigserial primary key,
  occurred_at   timestamptz not null default now(),
  actor_user_id uuid,
  actor_email   text,
  action        text not null,
  entity_type   text not null,
  entity_id     text,
  asset_id      uuid,
  batch_id      uuid,
  summary       text not null,
  before        jsonb,
  after         jsonb
);

comment on table asset_library.audit_log is
  'Append-only who-did-what log. No resident or release-subject names.';

create index audit_log_asset_idx on asset_library.audit_log (asset_id, occurred_at desc) where asset_id is not null;
create index audit_log_occurred_idx on asset_library.audit_log (occurred_at desc);
create index audit_log_batch_idx on asset_library.audit_log (batch_id) where batch_id is not null;
create index audit_log_action_idx on asset_library.audit_log (action, occurred_at desc);

create or replace function asset_library.audit_log_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_log is append-only';
end;
$$;

create trigger audit_log_append_only
  before update or delete on asset_library.audit_log
  for each row
  execute function asset_library.audit_log_append_only();

create table asset_library.search_events (
  id            bigserial primary key,
  occurred_at   timestamptz not null default now(),
  user_id       uuid,
  user_email    text,
  query         text not null default '',
  filters       jsonb not null default '{}'::jsonb,
  query_string  text not null,
  result_count  integer not null
);

comment on table asset_library.search_events is
  'Library searches. Recent searches read the latest distinct query_string per user. Zero-result rows stay for later analytics.';

create index search_events_user_idx on asset_library.search_events (user_id, occurred_at desc);
create index search_events_zero_idx on asset_library.search_events (occurred_at desc) where result_count = 0;

alter table asset_library.audit_log enable row level security;
alter table asset_library.search_events enable row level security;

grant select, insert on asset_library.audit_log to asset_library_app;
grant usage, select on sequence asset_library.audit_log_id_seq to asset_library_app;
revoke update, delete, truncate on asset_library.audit_log from asset_library_app;

grant select, insert, delete on asset_library.search_events to asset_library_app;
grant usage, select on sequence asset_library.search_events_id_seq to asset_library_app;
revoke update, truncate on asset_library.search_events from asset_library_app;

revoke all on asset_library.audit_log from anon, authenticated, public;
revoke all on asset_library.search_events from anon, authenticated, public;
revoke all on sequence asset_library.audit_log_id_seq from anon, authenticated, public;
revoke all on sequence asset_library.search_events_id_seq from anon, authenticated, public;

create policy asset_library_app_select on asset_library.audit_log
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.audit_log
  for insert to asset_library_app with check (true);

create policy asset_library_app_select on asset_library.search_events
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.search_events
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.search_events
  for delete to asset_library_app using (true);

insert into asset_library.app_settings (key, value)
values
  ('activity_log_enabled', 'true'::jsonb),
  ('browse_quick_actions_enabled', 'true'::jsonb),
  ('keyboard_navigation_enabled', 'true'::jsonb),
  ('bulk_undo_enabled', 'true'::jsonb),
  ('recent_searches_enabled', 'true'::jsonb)
on conflict (key) do nothing;
