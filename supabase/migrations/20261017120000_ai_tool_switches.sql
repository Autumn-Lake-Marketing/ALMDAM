-- AI connector, phase 5: turn single AI tools on or off per role and per connection.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app (select, insert, update on each new table; no delete or truncate)
-- Apply out-of-band after merge (Director), after 20261016120000_ai_admin_tools.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent. Nothing is dropped or deleted.
--
--   ai_role_tool_switches        an admin's switch for one tool, for everyone with one role.
--   ai_connection_tool_switches  a switch for one tool on one AI connection (set by the person who
--                                connected it, or by an admin). locked = an admin turned it off on
--                                someone else's connection, so the owner cannot turn it back on.
--
-- A row with enabled = false turns the tool off. Turning it back on sets enabled = true (the row
-- stays, so nothing is ever deleted). No row means on. Switches only ever take tools away: what a
-- connection may use is still capped by its level, the person's role, and the admin limits.
-- Usage per connection is read from the existing ai.tool_call rows in audit_log (indexed by
-- audit_log_ai_connection_idx) and ai_rate_windows, so no usage table is needed.

begin;

create table if not exists asset_library.ai_role_tool_switches (
  role              text not null check (role in ('viewer', 'contributor', 'approver', 'admin')),
  tool              text not null check (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  enabled           boolean not null,
  updated_at        timestamptz not null default now(),
  updated_by_email  text not null,
  updated_by_kind   text not null default 'user' check (updated_by_kind in ('user', 'ai')),
  primary key (role, tool)
);

comment on table asset_library.ai_role_tool_switches is
  'Admin switch for one AI tool for everyone with a role. enabled = false turns it off. No row means on.';

create table if not exists asset_library.ai_connection_tool_switches (
  connection_id     uuid not null references asset_library.ai_connections (id),
  tool              text not null check (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  enabled           boolean not null,
  locked            boolean not null default false,
  updated_at        timestamptz not null default now(),
  updated_by_email  text not null,
  updated_by_kind   text not null default 'user' check (updated_by_kind in ('user', 'ai')),
  primary key (connection_id, tool),
  constraint ai_connection_tool_switches_lock_check check (not locked or not enabled)
);

comment on table asset_library.ai_connection_tool_switches is
  'Switch for one AI tool on one connection. enabled = false turns it off. locked = an admin turned it off on someone else''s connection; the owner cannot turn it back on.';

-- Grants: asset_library_app only. Insert and update are granted explicitly (switches are saved
-- with ON CONFLICT DO UPDATE).
grant select, insert, update on asset_library.ai_role_tool_switches to asset_library_app;
grant select, insert, update on asset_library.ai_connection_tool_switches to asset_library_app;

revoke delete, truncate on asset_library.ai_role_tool_switches from asset_library_app;
revoke delete, truncate on asset_library.ai_connection_tool_switches from asset_library_app;

-- RLS on, with policies for asset_library_app only (same pattern as the phase 1 tables).
do $$
declare
  t text;
begin
  foreach t in array array['ai_role_tool_switches', 'ai_connection_tool_switches']
  loop
    execute format('alter table asset_library.%I enable row level security', t);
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
end
$$;

-- Same lockdown as 20261011150200_revoke_public_grants.sql for the new tables.
do $$
declare
  grantees text;
  t text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  foreach t in array array['ai_role_tool_switches', 'ai_connection_tool_switches']
  loop
    execute format('revoke all on table asset_library.%I from %s', t, coalesce(grantees, 'public'));
  end loop;
end
$$;

commit;

-- TAIL: nothing to drop or delete in this migration.
