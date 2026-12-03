-- Regions: an admin-kept list (Settings → Library → Regions) that uploads can be assigned to,
-- alongside facilities. The owner's request of Nov 24, 2026. There is no official list; admins add,
-- rename, and remove their own.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director): SQL editor / psql as postgres, after
-- 20261122120000_staff_auth_tables_rls.sql. Do not apply from the agent.
--
-- Additive only: three new tables, an index, a trigger, grants, and policies. No existing table,
-- column, or row changes, and no row is written. Safe while the app runs and safe to run twice.
-- Before it is applied the app shows no Regions (the Settings panel says to apply it) and saving
-- a region answers "apply the migration".
--
--   regions              id, name (unique ignoring case and surrounding spaces), who made it, times.
--   upload_link_regions  mirrors upload_link_facilities: regions an upload link gives its uploads.
--   asset_regions        mirrors asset_facilities: a file's regions.
--
-- Removing a region deletes it; ON DELETE CASCADE unassigns it from links and files (the files
-- stay). Grants mirror the facility tables: the join tables get select, insert, delete; the list
-- itself also gets update (rename) and delete (remove), because admins manage it in the app
-- (facilities are seeded and read-only to the app). RLS on every new table with policies for
-- asset_library_app matching exactly what is granted; anon, authenticated, and PUBLIC get nothing.
--
-- Verify after applying:
--   select relname, relrowsecurity from pg_class
--    where relnamespace = 'asset_library'::regnamespace
--      and relname in ('regions', 'upload_link_regions', 'asset_regions');   -- 3 rows, all true
--   select count(*) from asset_library.regions;                              -- 0

create table if not exists asset_library.regions (
  id               uuid        primary key default gen_random_uuid(),
  name             text        not null check (name = btrim(name) and name <> '' and char_length(name) <= 80),
  created_by_email text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on table asset_library.regions is
  'Admin-kept list of regions (Settings → Library → Regions). Uploads can be assigned regions alongside facilities.';

create unique index if not exists regions_name_lower_key
  on asset_library.regions (lower(name));

drop trigger if exists regions_set_updated_at on asset_library.regions;
create trigger regions_set_updated_at
  before update on asset_library.regions
  for each row execute function asset_library.set_updated_at();

create table if not exists asset_library.upload_link_regions (
  upload_link_id uuid not null references asset_library.upload_links (id) on delete cascade,
  region_id      uuid not null references asset_library.regions (id) on delete cascade,
  primary key (upload_link_id, region_id)
);

comment on table asset_library.upload_link_regions is
  'Auto-applied regions for assets created via an upload link (mirrors upload_link_facilities).';

create index if not exists upload_link_regions_region_id_idx
  on asset_library.upload_link_regions (region_id);

create table if not exists asset_library.asset_regions (
  asset_id  uuid not null references asset_library.assets (id) on delete cascade,
  region_id uuid not null references asset_library.regions (id) on delete cascade,
  primary key (asset_id, region_id)
);

comment on table asset_library.asset_regions is
  'Many-to-many: an asset may belong to zero or more regions (mirrors asset_facilities).';

create index if not exists asset_regions_region_id_idx
  on asset_library.asset_regions (region_id);

alter table asset_library.regions             enable row level security;
alter table asset_library.upload_link_regions enable row level security;
alter table asset_library.asset_regions       enable row level security;

grant select, insert, update, delete on asset_library.regions             to asset_library_app;
grant select, insert, delete         on asset_library.upload_link_regions to asset_library_app;
grant select, insert, delete         on asset_library.asset_regions       to asset_library_app;
revoke truncate on asset_library.regions, asset_library.upload_link_regions, asset_library.asset_regions
  from asset_library_app;
revoke all on asset_library.regions, asset_library.upload_link_regions, asset_library.asset_regions
  from public;

do $$
declare
  spec text[];
  specs text[][] := array[
    -- table, command
    array['regions', 'select'],
    array['regions', 'insert'],
    array['regions', 'update'],
    array['regions', 'delete'],
    array['upload_link_regions', 'select'],
    array['upload_link_regions', 'insert'],
    array['upload_link_regions', 'delete'],
    array['asset_regions', 'select'],
    array['asset_regions', 'insert'],
    array['asset_regions', 'delete']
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

-- No API access to these tables.
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format(
        'revoke all on asset_library.regions, asset_library.upload_link_regions, asset_library.asset_regions from %I',
        r
      );
    end if;
  end loop;
end
$$;
