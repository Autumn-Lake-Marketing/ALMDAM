-- Access grants phase 4 (A1–A5): give one person a capability their role does not include, or
-- take away one it does, without changing their role. Every change is logged.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261023120100_core_assets.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: two new tables, their grants, RLS policies, one trigger function, and
-- one index. Nothing existing is dropped, renamed, or changed, and no row is written, so applying
-- it changes nobody's access: with no grant rows every person keeps exactly their role's
-- defaults. Safe to run while the app runs (no lock on any existing table beyond the foreign key's
-- share lock on app_users while the table is created) and safe to run twice (IF NOT EXISTS /
-- OR REPLACE / guarded policy and trigger creation).
--
--   user_access_grants   one row per person and capability an admin has changed. effect:
--                          add      the person has it although their role does not include it,
--                          remove   the person does not have it although their role includes it,
--                          default  the person follows their role again (rows are never deleted).
--                        The capability names live in the app (lib/access-grant-rules.ts); an
--                        unknown name is ignored when read.
--   access_grant_events  append-only log of every change: who changed it, for whom (and their
--                        role at the time), which capability, from what to what, and when. UPDATE
--                        and DELETE are refused by a trigger, and the app role is granted only
--                        SELECT and INSERT.
--
-- Before this is applied the app works as before: nobody has grants, and the Admin → Access page
-- says to apply this migration when someone tries to save.
--
-- Verification (after applying; both must return 0 rows changed for anyone):
--   select count(*) from asset_library.user_access_grants;   -- 0 until an admin saves a change
--   select count(*) from asset_library.access_grant_events;  -- 0 until an admin saves a change

begin;

create table if not exists asset_library.user_access_grants (
  user_id             uuid not null references asset_library.app_users (id),
  capability          text not null check (capability ~ '^[a-z][a-z0-9_]{0,39}$'),
  effect              text not null check (effect in ('add', 'remove', 'default')),
  updated_at          timestamptz not null default now(),
  updated_by_user_id  uuid,
  updated_by_email    text not null,
  primary key (user_id, capability)
);

comment on table asset_library.user_access_grants is
  'Per-person change to what a role can do. add = has it beyond the role; remove = role default taken away; default = follows the role. No row means the role default.';

create table if not exists asset_library.access_grant_events (
  id                 bigint generated always as identity primary key,
  occurred_at        timestamptz not null default now(),
  actor_user_id      uuid,
  actor_email        text not null,
  target_user_id     uuid not null,
  target_email       text not null,
  target_role        text not null,
  capability         text not null check (capability ~ '^[a-z][a-z0-9_]{0,39}$'),
  previous_effect    text not null check (previous_effect in ('add', 'remove', 'default')),
  effect             text not null check (effect in ('add', 'remove', 'default'))
);

comment on table asset_library.access_grant_events is
  'Append-only log of access grant changes: who, for whom, which capability, from what to what, when.';

create index if not exists access_grant_events_target_idx
  on asset_library.access_grant_events (target_user_id, occurred_at desc);

create or replace function asset_library.access_grant_events_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'access_grant_events is append-only';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'access_grant_events_append_only'
       and tgrelid = 'asset_library.access_grant_events'::regclass
  ) then
    create trigger access_grant_events_append_only
      before update or delete on asset_library.access_grant_events
      for each row
      execute function asset_library.access_grant_events_append_only();
  end if;
end
$$;

-- Grants: asset_library_app only. Grants rows are saved with ON CONFLICT DO UPDATE; the log is
-- insert-only.
grant select, insert, update on asset_library.user_access_grants to asset_library_app;
grant select, insert on asset_library.access_grant_events to asset_library_app;
revoke delete, truncate on asset_library.user_access_grants from asset_library_app;
revoke update, delete, truncate on asset_library.access_grant_events from asset_library_app;

revoke all on asset_library.user_access_grants from anon, authenticated, public;
revoke all on asset_library.access_grant_events from anon, authenticated, public;
revoke all on function asset_library.access_grant_events_append_only() from public;

-- RLS on, with policies for asset_library_app only (same pattern as the other app tables).
alter table asset_library.user_access_grants enable row level security;
alter table asset_library.access_grant_events enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'user_access_grants' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.user_access_grants for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'user_access_grants' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.user_access_grants for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'user_access_grants' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.user_access_grants for update to asset_library_app using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'access_grant_events' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.access_grant_events for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'access_grant_events' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.access_grant_events for insert to asset_library_app with check (true);
  end if;
end
$$;

commit;
