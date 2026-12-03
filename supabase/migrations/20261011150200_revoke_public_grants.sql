-- Revoke every table and sequence privilege in asset_library from anon, authenticated, and PUBLIC.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Apply out-of-band after merge (Director), as postgres. Do not apply from the agent.
-- Idempotent: revoking a privilege that is not held is a no-op. Never touches asset_library_app.
--
-- Anyone can sign up with the anon key, so authenticated is not "staff". The app reads and writes
-- through asset_library_app only. The one exception is Realtime for the staff bell
-- (20261006110000_notifications_asset_expiry.sql): authenticated keeps exactly
--   usage on schema asset_library
--   select on asset_library.notifications (RLS: own rows only, recipient_user_id = auth.uid())
--
-- Also check by hand that asset_library is not in PostgREST's exposed schemas
-- (Supabase dashboard -> API settings -> Exposed schemas).

begin;

do $$
declare
  grantees text;
  rel record;
  col record;
  has_authenticated boolean := exists (select 1 from pg_roles where rolname = 'authenticated');
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  if grantees is null then
    grantees := 'public';
  end if;

  -- Tables, views, materialized views, foreign and partitioned tables.
  for rel in
    select c.relname, c.relkind
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'asset_library'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
  loop
    execute format('revoke all on table asset_library.%I from %s', rel.relname, grantees);
  end loop;

  -- Column-level grants are not removed by a table-level revoke.
  for col in
    select c.relname, a.attname
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'asset_library'
       and a.attacl is not null
       and a.attnum > 0
       and not a.attisdropped
  loop
    execute format(
      'revoke select, insert, update, references (%I) on table asset_library.%I from %s',
      col.attname, col.relname, grantees
    );
  end loop;

  for rel in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'asset_library'
       and c.relkind = 'S'
  loop
    execute format('revoke all on sequence asset_library.%I from %s', rel.relname, grantees);
  end loop;

  -- The app role keeps schema usage explicitly, in case it only had it through PUBLIC.
  if exists (select 1 from pg_roles where rolname = 'asset_library_app') then
    execute 'grant usage on schema asset_library to asset_library_app';
  end if;

  -- Schema usage: anon and PUBLIC never need it. authenticated keeps it for Realtime.
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema asset_library from anon';
  end if;
  execute 'revoke all on schema asset_library from public';

  -- Realtime for the bell: exactly what 20261006110000 granted.
  if has_authenticated then
    execute 'grant usage on schema asset_library to authenticated';
    if to_regclass('asset_library.notifications') is not null then
      execute 'grant select on asset_library.notifications to authenticated';
    end if;
  end if;

  -- Tables and sequences created later by this role get no anon/authenticated/PUBLIC rights.
  execute format('alter default privileges in schema asset_library revoke all on tables from %s', grantees);
  execute format('alter default privileges in schema asset_library revoke all on sequences from %s', grantees);
end
$$;

commit;
