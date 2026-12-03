-- Upload links → many collections (Phase 6 polish). Same junction pattern as
-- upload_link_facilities. Existing single-collection rows are copied into
-- upload_link_collections, then upload_links.collection_id is dropped.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads the join table. Do not apply from the agent.

create table asset_library.upload_link_collections (
  upload_link_id uuid not null references asset_library.upload_links (id) on delete cascade,
  collection_id  uuid not null references asset_library.collections (id) on delete cascade,
  primary key (upload_link_id, collection_id)
);

comment on table asset_library.upload_link_collections is
  'Auto-applied collections for assets created via an upload link. Attach to ALL selected collections on finalize.';

insert into asset_library.upload_link_collections (upload_link_id, collection_id)
select id, collection_id
  from asset_library.upload_links
 where collection_id is not null;

drop index if exists asset_library.upload_links_collection_id_idx;

alter table asset_library.upload_links drop column collection_id;

create index upload_link_collections_collection_id_idx
  on asset_library.upload_link_collections (collection_id);

alter table asset_library.upload_link_collections enable row level security;

grant select, insert, delete on asset_library.upload_link_collections to asset_library_app;
revoke truncate on asset_library.upload_link_collections from asset_library_app;

create policy asset_library_app_select on asset_library.upload_link_collections
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.upload_link_collections
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.upload_link_collections
  for delete to asset_library_app using (true);
