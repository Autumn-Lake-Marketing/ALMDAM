-- Library share links (product name: Libraries; schema tables stay collections).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261005140000_asset_status_archived.sql.
-- Do not apply from the agent.
--
-- Public URLs are /s/[token]. access_mode full delivers clean preset downloads.
-- access_mode watermarked never delivers the stored original. The token is the
-- capability. Revoke with active=false and revoked_at (do not delete the row).

create table asset_library.library_share_links (
  id                  uuid        primary key default gen_random_uuid(),
  collection_id       uuid        not null references asset_library.collections (id) on delete cascade,
  token               text        not null unique check (token = btrim(token) and token <> ''),
  access_mode         text        not null check (access_mode in ('full', 'watermarked')),
  watermark_enabled   boolean     not null default false,
  watermark_text      text        check (
    watermark_text is null
    or (watermark_text = btrim(watermark_text) and char_length(watermark_text) between 1 and 40)
  ),
  watermark_position  text        default 'se' check (
    watermark_position is null or watermark_position in ('ne', 'nw', 'se', 'sw')
  ),
  expires_at          timestamptz,
  active              boolean     not null default true,
  revoked_at          timestamptz,
  created_by_email    text        not null check (btrim(created_by_email) <> ''),
  created_at          timestamptz not null default now(),
  constraint library_share_links_watermark_text check (
    watermark_enabled = false
    or (watermark_text is not null and char_length(watermark_text) between 1 and 40)
  ),
  constraint library_share_links_full_clean check (
    access_mode <> 'full' or watermark_enabled = false
  )
);

comment on table asset_library.library_share_links is
  'Public library URLs at /s/[token]. Libraries are the collections table. access_mode full|watermarked. Token is the capability. Revoke with active=false.';

comment on column asset_library.library_share_links.collection_id is
  'Library id. Product name is Libraries; the table remains asset_library.collections.';

comment on column asset_library.library_share_links.token is
  'High-entropy capability. Not sequential. Possession of the token is access.';

comment on column asset_library.library_share_links.access_mode is
  'full: clean preset downloads including Original. watermarked: transformed delivery only, never the stored original.';

comment on column asset_library.library_share_links.watermark_position is
  'Corner for the text overlay: ne, nw, se, sw. Default se. Ignored unless watermark_enabled.';

create index library_share_links_collection_id_idx
  on asset_library.library_share_links (collection_id, created_at desc);

alter table asset_library.library_share_links enable row level security;

grant select, insert, update on asset_library.library_share_links to asset_library_app;

revoke delete, truncate on asset_library.library_share_links from asset_library_app;

create policy asset_library_app_select on asset_library.library_share_links
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.library_share_links
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.library_share_links
  for update to asset_library_app using (true) with check (true);
