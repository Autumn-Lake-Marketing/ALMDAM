-- Turn on row level security for the staff sign-in tables.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
--
-- app_users, allowed_domains and user_invites were created in
-- 20261005000000_auth_users_roles.sql without RLS. Only ALMDAM uses them, and only
-- server-side through db() as asset_library_app (a direct Postgres login, not
-- PostgREST). anon and authenticated have no grants on them and anon has no usage on
-- the schema, so they were not readable with the public key. This closes the gap
-- anyway: RLS on, policies for asset_library_app matching its existing grants
-- exactly, and an explicit revoke from the API roles.
--
-- asset_library_app does not own these tables and has no BYPASSRLS, so it needs
-- the policies below. postgres and service_role bypass RLS. Foreign key checks
-- from other tables bypass RLS. Idempotent.

alter table asset_library.app_users enable row level security;
alter table asset_library.allowed_domains enable row level security;
alter table asset_library.user_invites enable row level security;

do $$
declare
  spec text[];
  specs text[][] := array[
    -- table, command
    array['app_users', 'select'],
    array['app_users', 'insert'],
    array['app_users', 'update'],
    array['allowed_domains', 'select'],
    array['allowed_domains', 'insert'],
    array['allowed_domains', 'delete'],
    array['user_invites', 'select'],
    array['user_invites', 'insert'],
    array['user_invites', 'update'],
    array['user_invites', 'delete']
  ];
  t text;
  cmd text;
  pol text;
begin
  foreach spec slice 1 in array specs
  loop
    t := spec[1];
    cmd := spec[2];
    pol := 'asset_library_app_' || cmd;
    if not exists (
      select 1 from pg_policies
      where schemaname = 'asset_library' and tablename = t and policyname = pol
    ) then
      if cmd = 'select' or cmd = 'delete' then
        execute format('create policy %I on asset_library.%I for %s to asset_library_app using (true)', pol, t, cmd);
      elsif cmd = 'insert' then
        execute format('create policy %I on asset_library.%I for insert to asset_library_app with check (true)', pol, t);
      else
        execute format('create policy %I on asset_library.%I for update to asset_library_app using (true) with check (true)', pol, t);
      end if;
    end if;
  end loop;
end
$$;

-- No API access to these tables. anon/authenticated never had grants; make it explicit.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on asset_library.app_users, asset_library.allowed_domains, asset_library.user_invites from %I', r);
    end if;
  end loop;
end
$$;
