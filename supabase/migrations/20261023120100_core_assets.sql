-- Data model phase 2, M5: Branding files grouped under one core asset record.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261023120000_asset_creators.sql.
-- Do not apply from the agent.
--
-- Before this, a Branding kit (core_kits) held its files (core_kit_variants) as one flat list:
-- a facility kit mixes every logo layout (Stacked, Horizontal, Icon, …) in every colour and
-- format, and the brand page grouped them by parsing names on every request. There was no record
-- for "the Stacked logo" itself.
--
-- A core asset is one logo layout inside one kit (kit + layout, e.g. Alice Manor · Stacked). Its
-- versions are that layout's files: the colours and formats (SVG, PNG, JPEG, PDF). Every kit
-- file points at exactly one core asset through core_kit_variants.core_asset_id.
--
-- Additive and idempotent: one new table, one new nullable column on core_kit_variants (no
-- default, so no table rewrite), one trigger, indexes, and policies; nothing is dropped or
-- renamed, and kits, files, labels, layouts, and positions are unchanged. Safe while the app runs
-- and safe to run twice (IF NOT EXISTS / OR REPLACE / ON CONFLICT DO NOTHING, and the backfill
-- only fills rows whose core_asset_id is still null).
--
-- New and moved kit files are grouped by a BEFORE INSERT / UPDATE OF kit_id, layout trigger, so
-- every code path that adds a file to a kit (Branding upload, Add to Branding, the Branding
-- import, AI app tools) links it without app changes. The layout key is the stored layout when it
-- is one of the known layouts, else the same parser the app and 20261008140000 use.
--
-- Verification (run after applying; must return 0):
--
--   select count(*) as kit_files_without_core_asset
--     from asset_library.core_kit_variants
--    where core_asset_id is null;

begin;

-- Short lock waits: if a long transaction holds core_kit_variants, this fails fast (nothing is applied) and can
-- simply be run again, instead of queueing uploads behind it.
set local lock_timeout = '10s';

create table if not exists asset_library.core_assets (
  id          uuid        primary key default gen_random_uuid(),
  kit_id      uuid        not null references asset_library.core_kits (id) on delete cascade,
  layout      text        not null check (layout = btrim(layout) and char_length(layout) between 1 and 64),
  created_at  timestamptz not null default now(),
  constraint core_assets_kit_layout_key unique (kit_id, layout)
);

comment on table asset_library.core_assets is
  'One Branding logo: a layout inside a kit (Alice Manor · Stacked). Its versions are the kit files with this core_asset_id (colours and formats). Page: /branding/assets/<id>.';

alter table asset_library.core_kit_variants
  add column if not exists core_asset_id uuid references asset_library.core_assets (id) on delete set null;

comment on column asset_library.core_kit_variants.core_asset_id is
  'The core asset (kit + layout) this file is a version of. Set by trigger on insert and when kit_id or layout changes.';

create index if not exists core_kit_variants_core_asset_idx
  on asset_library.core_kit_variants (core_asset_id, position, asset_id);

-- Layout key for a kit file: the stored layout when it is a known one, else parsed from the
-- filename and kit name (lib/core-layout.ts variantLayout, without the label).
create or replace function asset_library.core_asset_layout_key(p_layout text, p_asset_id uuid, p_kit_id uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_filename text;
  v_kit_name text;
begin
  if p_layout in (
    'Stacked', 'Horizontal', 'Secondary Stacked', 'Secondary Horizontal', 'Icon', 'Wordmark',
    'Secondary Horizontal Tagline', 'Secondary Stacked Tagline', 'Stacked Tagline',
    'Horizontal Tagline', 'Tagline', 'Vertical', 'Digital', 'Other'
  ) then
    return p_layout;
  end if;
  select a.filename into v_filename from asset_library.assets a where a.id = p_asset_id;
  select k.name into v_kit_name from asset_library.core_kits k where k.id = p_kit_id;
  return asset_library.core_parse_layout(v_filename, v_kit_name);
end;
$$;

create or replace function asset_library.core_kit_variants_assign_core_asset()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_layout text;
  v_id uuid;
begin
  v_layout := asset_library.core_asset_layout_key(new.layout, new.asset_id, new.kit_id);
  insert into asset_library.core_assets (kit_id, layout)
  values (new.kit_id, v_layout)
  on conflict (kit_id, layout) do nothing;
  select ca.id into v_id
    from asset_library.core_assets ca
   where ca.kit_id = new.kit_id and ca.layout = v_layout;
  new.core_asset_id := v_id;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'core_kit_variants_assign_core_asset'
       and tgrelid = 'asset_library.core_kit_variants'::regclass
  ) then
    create trigger core_kit_variants_assign_core_asset
      before insert or update of kit_id, layout on asset_library.core_kit_variants
      for each row execute function asset_library.core_kit_variants_assign_core_asset();
  end if;
end $$;

-- Backfill: one core asset per kit and layout key that has files, then link every file.
insert into asset_library.core_assets (kit_id, layout)
select distinct v.kit_id, asset_library.core_asset_layout_key(v.layout, v.asset_id, v.kit_id)
  from asset_library.core_kit_variants v
 where v.core_asset_id is null
on conflict (kit_id, layout) do nothing;

update asset_library.core_kit_variants v
   set core_asset_id = ca.id
  from asset_library.core_assets ca
 where v.core_asset_id is null
   and ca.kit_id = v.kit_id
   and ca.layout = asset_library.core_asset_layout_key(v.layout, v.asset_id, v.kit_id);

alter table asset_library.core_assets enable row level security;

grant select, insert on asset_library.core_assets to asset_library_app;
revoke update, delete, truncate on asset_library.core_assets from asset_library_app;
-- core_kit_variants keeps select, insert, delete; the trigger sets the new column on insert.

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'core_assets' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.core_assets for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'core_assets' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.core_assets for insert to asset_library_app with check (true);
  end if;
end $$;

revoke all on function asset_library.core_asset_layout_key(text, uuid, uuid) from public;
revoke all on function asset_library.core_kit_variants_assign_core_asset() from public;
grant execute on function asset_library.core_asset_layout_key(text, uuid, uuid) to asset_library_app;
grant execute on function asset_library.core_kit_variants_assign_core_asset() to asset_library_app;
-- core_parse_layout (20261008140000) was revoked from public; the trigger runs as the app role.
grant execute on function asset_library.core_parse_layout(text, text) to asset_library_app;

-- Same lockdown as 20261011150200_revoke_public_grants.sql.
do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.core_assets from %s', coalesce(grantees, 'public'));
end $$;

commit;
