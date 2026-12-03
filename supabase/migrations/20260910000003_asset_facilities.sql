-- Replace assets.facility_id with a many-to-many join, same pattern as
-- asset_descriptive_tags. Existing single-facility rows are copied into
-- asset_facilities, then the column is dropped.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director): SQL editor / psql as postgres.

create table asset_library.asset_facilities (
  asset_id    uuid not null references asset_library.assets (id) on delete cascade,
  facility_id uuid not null references asset_library.facilities (id) on delete cascade,
  primary key (asset_id, facility_id)
);

comment on table asset_library.asset_facilities is
  'Many-to-many: an asset may belong to zero or more facilities. Filter match is ANY selected facility.';

insert into asset_library.asset_facilities (asset_id, facility_id)
select id, facility_id
  from asset_library.assets
 where facility_id is not null;

drop index if exists asset_library.assets_facility_id_created_at_idx;

alter table asset_library.assets drop column facility_id;

create index asset_facilities_facility_id_idx
  on asset_library.asset_facilities (facility_id);

create index assets_created_at_idx
  on asset_library.assets (created_at desc);

alter table asset_library.asset_facilities enable row level security;

grant select, insert, delete on asset_library.asset_facilities to asset_library_app;
revoke truncate on asset_library.asset_facilities from asset_library_app;

create policy asset_library_app_select on asset_library.asset_facilities
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_facilities
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.asset_facilities
  for delete to asset_library_app using (true);
