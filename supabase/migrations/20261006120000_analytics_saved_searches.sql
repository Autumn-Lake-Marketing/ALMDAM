-- Analytics support indexes and saved library searches.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006115000_app_settings_string_values.sql.
-- Do not apply from the agent.
--
-- Saved searches store a canonical library query string (no page, no view).
-- Hiding someone else's shared search is per user. Deleting removes the row.

create table asset_library.saved_searches (
  id                 uuid primary key default gen_random_uuid(),
  owner_user_id      uuid not null,
  owner_email        text not null,
  name               text not null check (name = btrim(name) and name <> '' and length(name) <= 80),
  query_string       text not null,
  shared             boolean not null default false,
  exclude_restricted boolean not null default true,
  sort_order         integer not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table asset_library.saved_searches is
  'Named library searches. query_string is canonical (no page or view). Shared rows are visible to other staff unless they hide them.';

comment on column asset_library.saved_searches.query_string is
  'Canonical libraryQueryString without page or view.';

comment on column asset_library.saved_searches.exclude_restricted is
  'When true, opening this search forces includeRestricted off.';

create unique index saved_searches_owner_name_idx
  on asset_library.saved_searches (owner_user_id, lower(name));

create index saved_searches_shared_name_idx
  on asset_library.saved_searches (lower(name))
  where shared;

create table asset_library.saved_search_hidden (
  user_id uuid not null,
  saved_search_id uuid not null references asset_library.saved_searches (id) on delete cascade,
  primary key (user_id, saved_search_id)
);

comment on table asset_library.saved_search_hidden is
  'A staff user hid someone else''s shared search. The owner''s row stays.';

alter table asset_library.saved_searches enable row level security;
alter table asset_library.saved_search_hidden enable row level security;

grant select, insert, update, delete on asset_library.saved_searches to asset_library_app;
grant select, insert, update, delete on asset_library.saved_search_hidden to asset_library_app;

revoke truncate on asset_library.saved_searches from asset_library_app;
revoke truncate on asset_library.saved_search_hidden from asset_library_app;

revoke all on asset_library.saved_searches from anon, authenticated, public;
revoke all on asset_library.saved_search_hidden from anon, authenticated, public;

create policy asset_library_app_select on asset_library.saved_searches
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.saved_searches
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.saved_searches
  for update to asset_library_app using (true) with check (true);
create policy asset_library_app_delete on asset_library.saved_searches
  for delete to asset_library_app using (true);

create policy asset_library_app_select on asset_library.saved_search_hidden
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.saved_search_hidden
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.saved_search_hidden
  for update to asset_library_app using (true) with check (true);
create policy asset_library_app_delete on asset_library.saved_search_hidden
  for delete to asset_library_app using (true);

create index if not exists download_events_asset_created_idx
  on asset_library.download_events (asset_id, created_at);

create index if not exists download_events_created_at_idx
  on asset_library.download_events (created_at);

insert into asset_library.app_settings (key, value)
values
  ('analytics_enabled', 'true'::jsonb),
  ('saved_searches_enabled', 'true'::jsonb)
on conflict (key) do nothing;
