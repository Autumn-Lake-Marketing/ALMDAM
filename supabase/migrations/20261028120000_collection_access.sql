-- Per-collection access: who can open one collection, and who can change it.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261027120000_upload_link_require_creator.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: one new column with a constant default, three new tables, their grants,
-- RLS policies, one trigger function, and indexes. Nothing existing is dropped, renamed, or changed,
-- and no row is written, so applying it changes nobody's access: every collection reads
-- "everyone" (everyone with View Collections, as today) and nobody has been added to one yet.
-- ADD COLUMN ... NOT NULL DEFAULT 'everyone' is a catalog-only change on Postgres 11+ (no table
-- rewrite; a brief lock), so it is safe while the app runs, and safe to run twice (IF NOT EXISTS /
-- OR REPLACE / guarded constraint, policy, and trigger creation).
--
--   collections.visibility        who can see a collection:
--                                   everyone   everyone with View Collections (the default, and
--                                              what every collection does today), plus anyone
--                                              added below,
--                                   members    only people (and facilities) added below, plus admins.
--   collection_members            one row per collection and person an admin added. level:
--                                   viewer     open the collection and download its files,
--                                   full       also add and remove files, rename it, edit the
--                                              description and cover, and make, copy, and revoke
--                                              its share and gallery links (that collection only),
--                                   none       removed (rows are never deleted).
--                                 Works without View Collections: the person sees only the
--                                 collections they were added to. Guests are never added.
--   collection_facility_access    one row per collection and facility: everyone whose profile
--                                 facility (app_users.facility_id) is that facility can open it as a
--                                 viewer. level viewer, or none when removed.
--   collection_access_events      append-only log of every change: who, which collection, what
--                                 changed (visibility, a person, a facility), from what to what, and
--                                 when. UPDATE and DELETE are refused by a trigger, and the app role
--                                 is granted only SELECT and INSERT.
--
-- The app connects as one role (asset_library_app), so who may open which collection is checked in
-- the server code on every request (lib/collection-access-rules.ts, lib/collection-access.ts),
-- like roles and access grants. RLS here keeps these tables to that role: anon, authenticated, and
-- PUBLIC get nothing, so the browser's Supabase client can never read or change who is on a
-- collection.
--
-- Removing a collection (admin delete) removes its member and facility rows with it (ON DELETE
-- CASCADE); the access log keeps its rows (no foreign key).
--
-- Before this is applied the app works as before: every collection is "everyone", nobody is added
-- to one, and the Access panel on Collections → Edit says to apply this migration.
--
-- Verification (after applying):
--   -- the column exists, not null, default 'everyone' (expect: text | NO | 'everyone'::text)
--   select data_type, is_nullable, column_default
--     from information_schema.columns
--    where table_schema = 'asset_library' and table_name = 'collections' and column_name = 'visibility';
--   -- every existing collection is open to everyone with View Collections (expect 0)
--   select count(*) from asset_library.collections where visibility <> 'everyone';
--   -- nobody has been added yet (expect 0, 0, 0 until an admin saves a change)
--   select (select count(*) from asset_library.collection_members),
--          (select count(*) from asset_library.collection_facility_access),
--          (select count(*) from asset_library.collection_access_events);

begin;

alter table asset_library.collections
  add column if not exists visibility text not null default 'everyone';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'collections_visibility_check'
       and conrelid = 'asset_library.collections'::regclass
  ) then
    alter table asset_library.collections
      add constraint collections_visibility_check check (visibility in ('everyone', 'members'));
  end if;
end
$$;

comment on column asset_library.collections.visibility is
  'everyone = everyone with View Collections plus people added to it; members = only people and facilities added to it (and admins).';

create table if not exists asset_library.collection_members (
  collection_id       uuid not null references asset_library.collections (id) on delete cascade,
  user_id             uuid not null references asset_library.app_users (id),
  level               text not null check (level in ('viewer', 'full', 'none')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by_user_id  uuid,
  updated_by_email    text not null,
  primary key (collection_id, user_id)
);

comment on table asset_library.collection_members is
  'People added to one collection. viewer = open and download; full = also change that collection and its links; none = removed (rows are never deleted).';

create index if not exists collection_members_user_idx
  on asset_library.collection_members (user_id)
  where level <> 'none';

create table if not exists asset_library.collection_facility_access (
  collection_id       uuid not null references asset_library.collections (id) on delete cascade,
  facility_id         uuid not null references asset_library.facilities (id) on delete cascade,
  level               text not null check (level in ('viewer', 'none')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by_user_id  uuid,
  updated_by_email    text not null,
  primary key (collection_id, facility_id)
);

comment on table asset_library.collection_facility_access is
  'Facilities added to one collection: everyone whose profile facility is this facility opens it as a viewer. none = removed.';

create index if not exists collection_facility_access_facility_idx
  on asset_library.collection_facility_access (facility_id)
  where level <> 'none';

create table if not exists asset_library.collection_access_events (
  id                   bigint generated always as identity primary key,
  occurred_at          timestamptz not null default now(),
  actor_user_id        uuid,
  actor_email          text not null,
  collection_id        uuid not null,
  change               text not null check (change in ('visibility', 'person', 'facility')),
  subject_user_id      uuid,
  subject_email        text,
  subject_facility_id  uuid,
  previous_value       text not null check (previous_value in ('everyone', 'members', 'viewer', 'full', 'none')),
  value                text not null check (value in ('everyone', 'members', 'viewer', 'full', 'none'))
);

comment on table asset_library.collection_access_events is
  'Append-only log of collection access changes: who, which collection, visibility or a person or facility, from what to what, when.';

create index if not exists collection_access_events_collection_idx
  on asset_library.collection_access_events (collection_id, occurred_at desc);

create or replace function asset_library.collection_access_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'collection_access_events is append-only';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'collection_access_events_append_only'
       and tgrelid = 'asset_library.collection_access_events'::regclass
  ) then
    create trigger collection_access_events_append_only
      before update or delete on asset_library.collection_access_events
      for each row
      execute function asset_library.collection_access_events_append_only();
  end if;
end
$$;

-- Grants: asset_library_app only. Member and facility rows are saved with ON CONFLICT DO UPDATE
-- (removing sets level = 'none'); the log is insert-only. asset_library_app already has select,
-- insert, update on collections, so the new column needs no grant.
grant select, insert, update on asset_library.collection_members to asset_library_app;
grant select, insert, update on asset_library.collection_facility_access to asset_library_app;
grant select, insert on asset_library.collection_access_events to asset_library_app;
revoke delete, truncate on asset_library.collection_members from asset_library_app;
revoke delete, truncate on asset_library.collection_facility_access from asset_library_app;
revoke update, delete, truncate on asset_library.collection_access_events from asset_library_app;

revoke all on asset_library.collection_members from anon, authenticated, public;
revoke all on asset_library.collection_facility_access from anon, authenticated, public;
revoke all on asset_library.collection_access_events from anon, authenticated, public;
revoke all on function asset_library.collection_access_events_append_only() from public;

-- RLS on, with policies for asset_library_app only (same pattern as the other app tables).
alter table asset_library.collection_members enable row level security;
alter table asset_library.collection_facility_access enable row level security;
alter table asset_library.collection_access_events enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['collection_members', 'collection_facility_access'] loop
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_select') then
      execute format('create policy asset_library_app_select on asset_library.%I for select to asset_library_app using (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_insert') then
      execute format('create policy asset_library_app_insert on asset_library.%I for insert to asset_library_app with check (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_update') then
      execute format('create policy asset_library_app_update on asset_library.%I for update to asset_library_app using (true) with check (true)', t);
    end if;
  end loop;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'collection_access_events' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.collection_access_events for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'collection_access_events' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.collection_access_events for insert to asset_library_app with check (true);
  end if;
end
$$;

commit;
