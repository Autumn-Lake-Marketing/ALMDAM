-- Upload links (Phase 5 MVP). Staff create shareable /u/[token] drop URLs.
-- Assets created via a link are attributable (assets.upload_link_id) and
-- tagged/assigned from the link defaults. No folder tree, no password, no notify.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads upload_links / assets.upload_link_id.

create table asset_library.upload_links (
  id                     uuid        primary key default gen_random_uuid(),
  token                  text        not null unique check (token = btrim(token) and token <> ''),
  name                   text        not null check (name = btrim(name) and name <> ''),
  active                 boolean     not null default true,
  expires_at             timestamptz,
  instructions           text,
  auto_tags              text[]      not null default '{}',
  require_name           boolean     not null default false,
  require_email          boolean     not null default false,
  auto_approve           boolean     not null default false,
  shared_gallery         boolean     not null default false,
  allowed_mime_prefixes  text[]      not null default '{}',
  max_file_size_bytes    bigint      check (max_file_size_bytes is null or max_file_size_bytes > 0),
  max_file_count         integer     check (max_file_count is null or max_file_count >= 1),
  preset_tags            text[]      not null default '{}',
  creator_id             uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

comment on table asset_library.upload_links is
  'Staff-created public drop URLs. token is the unguessable /u/[token] path segment. creator_id is nullable until auth exists.';

comment on column asset_library.upload_links.auto_tags is
  'Descriptive tags applied to every asset uploaded through this link. Not a folder tree.';

comment on column asset_library.upload_links.allowed_mime_prefixes is
  'Top-level MIME types (image, video, application, text). Empty = any type.';

comment on column asset_library.upload_links.creator_id is
  'Nullable. Reserved for future auth; unused in this cut.';

create index upload_links_created_at_idx
  on asset_library.upload_links (created_at desc);

create table asset_library.upload_link_facilities (
  upload_link_id uuid not null references asset_library.upload_links (id) on delete cascade,
  facility_id    uuid not null references asset_library.facilities (id) on delete cascade,
  primary key (upload_link_id, facility_id)
);

comment on table asset_library.upload_link_facilities is
  'Auto-applied facilities for assets created via an upload link.';

alter table asset_library.assets
  add column upload_link_id uuid references asset_library.upload_links (id) on delete set null;

comment on column asset_library.assets.upload_link_id is
  'Nullable FK. Set when the asset was created through an upload link.';

create index assets_upload_link_id_idx
  on asset_library.assets (upload_link_id)
  where upload_link_id is not null;

create trigger upload_links_set_updated_at
  before update on asset_library.upload_links
  for each row execute function asset_library.set_updated_at();

alter table asset_library.upload_links           enable row level security;
alter table asset_library.upload_link_facilities enable row level security;

grant select, insert, update on asset_library.upload_links           to asset_library_app;
grant select, insert, delete on asset_library.upload_link_facilities to asset_library_app;

revoke delete, truncate on asset_library.upload_links           from asset_library_app;
revoke truncate         on asset_library.upload_link_facilities from asset_library_app;

create policy asset_library_app_select on asset_library.upload_links
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.upload_links
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.upload_links
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.upload_link_facilities
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.upload_link_facilities
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.upload_link_facilities
  for delete to asset_library_app using (true);
