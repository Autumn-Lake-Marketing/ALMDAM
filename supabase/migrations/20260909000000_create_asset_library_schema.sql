-- Asset library, hosted in the shared "shared-internal-tools" Supabase project
-- (ref <project-ref>), alongside approval-portal (public) and
-- copy_library. Same isolation pattern as copy_library: its own schema, its
-- own least-privilege LOGIN role, direct Postgres connection (never the
-- project's anon/service_role keys, never PostgREST).

create schema if not exists asset_library;

-- pgvector. Supabase installs extensions into the "extensions" schema.
create extension if not exists vector with schema extensions;

create type asset_library.asset_status as enum ('pending', 'approved', 'restricted');
create type asset_library.asset_source as enum ('manual', 'upload_link', 'approval_portal', 'isaiah_approval');

create table asset_library.facilities (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null unique,
  created_at  timestamptz not null default now()
);

create table asset_library.assets (
  id                   uuid                        primary key default gen_random_uuid(),
  cloudinary_public_id text                        not null unique,
  cloudinary_url       text                        not null,
  filename             text                        not null,
  mime_type            text                        not null,
  file_size_bytes      bigint                      not null check (file_size_bytes >= 0),
  facility_id          uuid                        not null references asset_library.facilities (id),
  status               asset_library.asset_status  not null default 'pending',
  source               asset_library.asset_source  not null,
  uploaded_by          text,
  submitted_at         timestamptz                 not null default now(),
  approved_at          timestamptz,
  approved_by          text,
  -- Placeholder only (OpenAI text-embedding-3-small dim). Nothing writes it yet.
  embedding            extensions.vector(1536),
  created_at           timestamptz                 not null default now(),
  updated_at           timestamptz                 not null default now()
);

comment on column asset_library.assets.cloudinary_public_id is
  'Cloudinary public_id, following the folder convention asset-library/{facility_slug}/{asset_id}.';
comment on column asset_library.assets.embedding is
  'Placeholder vector(1536). No embeddings are generated yet.';

-- Default library view: filter by facility, newest first.
create index assets_facility_id_created_at_idx
  on asset_library.assets (facility_id, created_at desc);

create function asset_library.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end
$$;

create trigger assets_set_updated_at
  before update on asset_library.assets
  for each row execute function asset_library.set_updated_at();

create table asset_library.descriptive_tags (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null check (name = btrim(name) and name <> ''),
  created_at  timestamptz not null default now()
);

-- Case-insensitive uniqueness; the check above guarantees trimmed storage.
create unique index descriptive_tags_name_lower_key
  on asset_library.descriptive_tags (lower(name));

create table asset_library.asset_descriptive_tags (
  asset_id           uuid not null references asset_library.assets (id) on delete cascade,
  descriptive_tag_id uuid not null references asset_library.descriptive_tags (id) on delete cascade,
  primary key (asset_id, descriptive_tag_id)
);

-- Belt-and-suspenders, as in copy_library: RLS on every table, with policies
-- below scoped to the app role and matching exactly what is granted.
alter table asset_library.facilities             enable row level security;
alter table asset_library.assets                 enable row level security;
alter table asset_library.descriptive_tags       enable row level security;
alter table asset_library.asset_descriptive_tags enable row level security;

-- Dedicated, least-privilege role for this app. Created with no password here;
-- the password is set out-of-band (not stored in migration history/git).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'asset_library_app') then
    create role asset_library_app login;
  end if;
end
$$;

-- Grants are scoped ONLY to asset_library. This role is never granted anything
-- on the public schema or any other schema in this project.
grant usage on schema asset_library to asset_library_app;
grant select                 on asset_library.facilities             to asset_library_app;
grant select, insert, update on asset_library.assets                 to asset_library_app;
grant select, insert         on asset_library.descriptive_tags       to asset_library_app;
grant select, insert         on asset_library.asset_descriptive_tags to asset_library_app;

-- No DELETE anywhere; strip the TRUNCATE Postgres hands out by default too.
revoke delete, truncate on all tables in schema asset_library from asset_library_app;

-- RLS policies mirroring the grants (the role has no BYPASSRLS).
create policy asset_library_app_select on asset_library.facilities
  for select to asset_library_app using (true);

create policy asset_library_app_select on asset_library.assets
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.assets
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.assets
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.descriptive_tags
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.descriptive_tags
  for insert to asset_library_app with check (true);

create policy asset_library_app_select on asset_library.asset_descriptive_tags
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_descriptive_tags
  for insert to asset_library_app with check (true);

-- Strip the implicit PUBLIC-derived USAGE on the public schema for a clean,
-- verifiable zero-access posture (same as copy_library_app).
revoke usage on schema public from asset_library_app;
