-- Asset identity stays on asset_library.assets (facility, tags, status, source).
-- File bytes live on asset_library.asset_versions (Cloudinary ids per version).
-- assets.cloudinary_* / filename / mime_type / file_size_bytes remain as the
-- current-version snapshot so library `/` and `/review` keep one row per asset.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Apply out-of-band after merge (Director): psql as postgres, or SQL editor.

create table asset_library.asset_versions (
  id                   uuid        primary key default gen_random_uuid(),
  asset_id             uuid        not null references asset_library.assets (id) on delete cascade,
  version_number       integer     not null check (version_number >= 1),
  cloudinary_public_id text        not null unique,
  cloudinary_url       text        not null,
  filename             text        not null,
  mime_type            text        not null,
  file_size_bytes      bigint      not null check (file_size_bytes >= 0),
  uploaded_by          text,
  created_at           timestamptz not null default now(),
  unique (asset_id, version_number)
);

comment on table asset_library.asset_versions is
  'Version stack for an asset. Each row is one file (Cloudinary public_id/url). The parent assets row is the stable identity; lists read the current snapshot on assets, not this table.';

alter table asset_library.assets
  add column current_version_id uuid;

comment on column asset_library.assets.current_version_id is
  'Pointer to the current asset_versions row. Nullable during INSERT; an AFTER INSERT trigger writes v1 and sets this in the same statement. Library/review lists still read the denormalized file columns on assets.';

comment on column asset_library.assets.cloudinary_public_id is
  'Current version Cloudinary public_id (snapshot). History is asset_versions. Folder convention: asset-library/{facility_slug}/{id}.';

-- Existing assets become version 1 of themselves.
insert into asset_library.asset_versions (
  asset_id, version_number, cloudinary_public_id, cloudinary_url,
  filename, mime_type, file_size_bytes, uploaded_by, created_at
)
select
  id, 1, cloudinary_public_id, cloudinary_url,
  filename, mime_type, file_size_bytes, uploaded_by, created_at
from asset_library.assets;

update asset_library.assets a
   set current_version_id = v.id
  from asset_library.asset_versions v
 where v.asset_id = a.id
   and v.version_number = 1;

-- FK after backfill so every existing row already points at v1.
-- Left nullable: insert order is assets row, then v1, then this pointer.
-- A NOT NULL + circular FK would need DEFERRABLE; not worth it here.
alter table asset_library.assets
  add constraint assets_current_version_id_fkey
  foreign key (current_version_id) references asset_library.asset_versions (id)
  on delete set null;

alter table asset_library.asset_versions enable row level security;

grant select, insert on asset_library.asset_versions to asset_library_app;
revoke delete, truncate on asset_library.asset_versions from asset_library_app;

create policy asset_library_app_select on asset_library.asset_versions
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_versions
  for insert to asset_library_app with check (true);

-- New assets get version 1 from the identity row's file snapshot.
-- addAssetVersion (app) writes v2+. Trigger is INSERT-only so version
-- uploads that UPDATE the snapshot do not duplicate a row.
create function asset_library.assets_insert_initial_version()
returns trigger
language plpgsql
as $$
declare
  vid uuid;
begin
  insert into asset_library.asset_versions (
    asset_id, version_number, cloudinary_public_id, cloudinary_url,
    filename, mime_type, file_size_bytes, uploaded_by, created_at
  ) values (
    new.id, 1, new.cloudinary_public_id, new.cloudinary_url,
    new.filename, new.mime_type, new.file_size_bytes, new.uploaded_by, new.created_at
  ) returning id into vid;
  update asset_library.assets
     set current_version_id = vid
   where id = new.id;
  return new;
end
$$;

create trigger assets_insert_initial_version
  after insert on asset_library.assets
  for each row execute function asset_library.assets_insert_initial_version();

grant execute on function asset_library.assets_insert_initial_version() to asset_library_app;
