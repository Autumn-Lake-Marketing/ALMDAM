-- Collections (Phase 6 Structure). Staff-curated ordered asset sets with
-- optional featured covers on the library home, per-collection share links
-- (/c/[token]), view_count on assets, and optional upload_links.collection_id
-- so public drops attach new assets to a collection on finalize.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads collections / collection_assets / collection_share_links
-- / assets.view_count / upload_links.collection_id. Do not apply from the agent.

alter table asset_library.assets
  add column view_count integer not null default 0;

comment on column asset_library.assets.view_count is
  'Popularity counter. Incremented when staff open asset detail or the fullscreen preview popup.';

create index assets_view_count_updated_at_idx
  on asset_library.assets (view_count desc, updated_at desc);

create index assets_updated_at_idx
  on asset_library.assets (updated_at desc);

-- Viewing an asset must not bump updated_at (home "recently updated" is file/metadata).
create or replace function asset_library.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'assets' and tg_op = 'UPDATE'
     and new.view_count is distinct from old.view_count
     and new.cloudinary_public_id is not distinct from old.cloudinary_public_id
     and new.cloudinary_url is not distinct from old.cloudinary_url
     and new.filename is not distinct from old.filename
     and new.mime_type is not distinct from old.mime_type
     and new.file_size_bytes is not distinct from old.file_size_bytes
     and new.status is not distinct from old.status
     and new.source is not distinct from old.source
     and new.uploaded_by is not distinct from old.uploaded_by
     and new.submitted_at is not distinct from old.submitted_at
     and new.approved_at is not distinct from old.approved_at
     and new.approved_by is not distinct from old.approved_by
     and new.current_version_id is not distinct from old.current_version_id
     and new.content_sha256 is not distinct from old.content_sha256
     and new.upload_link_id is not distinct from old.upload_link_id
  then
    new.updated_at = old.updated_at;
    return new;
  end if;
  new.updated_at = now();
  return new;
end
$$;

create table asset_library.collections (
  id             uuid        primary key default gen_random_uuid(),
  name           text        not null check (name = btrim(name) and name <> ''),
  description    text,
  cover_asset_id uuid        references asset_library.assets (id) on delete set null,
  featured       boolean     not null default false,
  view_count     integer     not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

comment on table asset_library.collections is
  'Staff-curated ordered sets of library assets. featured collections appear on the home row.';

comment on column asset_library.collections.cover_asset_id is
  'Optional cover. When null, the UI falls back to the first collection_assets row by position.';

create index collections_featured_idx
  on asset_library.collections (featured, name)
  where featured;

create index collections_created_at_idx
  on asset_library.collections (created_at desc);

create trigger collections_set_updated_at
  before update on asset_library.collections
  for each row execute function asset_library.set_updated_at();

create table asset_library.collection_assets (
  collection_id uuid    not null references asset_library.collections (id) on delete cascade,
  asset_id      uuid    not null references asset_library.assets (id) on delete cascade,
  position      integer not null check (position >= 0),
  primary key (collection_id, asset_id)
);

comment on table asset_library.collection_assets is
  'Ordered membership. Removing a row is a soft remove from the collection; the asset stays in the library.';

create index collection_assets_order_idx
  on asset_library.collection_assets (collection_id, position, asset_id);

create table asset_library.collection_share_links (
  id             uuid        primary key default gen_random_uuid(),
  token          text        not null unique check (token = btrim(token) and token <> ''),
  collection_id  uuid        not null references asset_library.collections (id) on delete cascade,
  access_mode    text        not null default 'open'
    check (access_mode in ('open', 'password')),
  password_hash  text,
  expires_at     timestamptz,
  allow_download boolean     not null default false,
  active         boolean     not null default true,
  created_at     timestamptz not null default now(),
  constraint collection_share_links_password_hash_for_mode check (
    access_mode <> 'password'
    or (password_hash is not null and btrim(password_hash) <> '')
  )
);

comment on table asset_library.collection_share_links is
  'Public gallery URLs at /c/[token]. access_mode open|password (hashed). Revoke by setting active=false.';

comment on column asset_library.collection_share_links.password_hash is
  'scrypt hash of the share password. Null unless access_mode is password. Never store plaintext.';

create index collection_share_links_collection_id_idx
  on asset_library.collection_share_links (collection_id, created_at desc);

alter table asset_library.upload_links
  add column collection_id uuid references asset_library.collections (id) on delete set null;

comment on column asset_library.upload_links.collection_id is
  'Optional. When set, assets created through this link are attached to the collection on finalize.';

create index upload_links_collection_id_idx
  on asset_library.upload_links (collection_id)
  where collection_id is not null;

alter table asset_library.collections            enable row level security;
alter table asset_library.collection_assets      enable row level security;
alter table asset_library.collection_share_links enable row level security;

grant select, insert, update on asset_library.collections            to asset_library_app;
grant select, insert, delete on asset_library.collection_assets      to asset_library_app;
grant select, insert, update on asset_library.collection_share_links to asset_library_app;

revoke delete, truncate on asset_library.collections            from asset_library_app;
revoke truncate         on asset_library.collection_assets      from asset_library_app;
revoke delete, truncate on asset_library.collection_share_links from asset_library_app;

create policy asset_library_app_select on asset_library.collections
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.collections
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.collections
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.collection_assets
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.collection_assets
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.collection_assets
  for delete to asset_library_app using (true);

create policy asset_library_app_select on asset_library.collection_share_links
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.collection_share_links
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.collection_share_links
  for update to asset_library_app using (true) with check (true);
