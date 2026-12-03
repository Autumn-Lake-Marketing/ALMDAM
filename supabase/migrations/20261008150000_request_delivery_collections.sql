-- Request deliveries stay off the Collections list.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261008140000_core_variant_layout.sql.
-- Do not apply from the agent.
--
-- Fulfilment still creates a collection and a library share link. request_id
-- marks a collection that exists only to deliver that request. Staff lists,
-- pickers, and counts skip those rows. /s/[token] is unchanged.

alter table asset_library.collections
  add column if not exists request_id uuid references asset_library.asset_requests (id) on delete set null;

comment on column asset_library.collections.request_id is
  'Set when this collection exists only to deliver an asset request. Null for a real collection. Staff Collections lists omit rows where this is set.';

create unique index if not exists collections_request_id_key
  on asset_library.collections (request_id)
  where request_id is not null;

-- Backfill only collections created during fulfil (same name as the request,
-- created within 15 minutes of fulfilled_at). A collection the approver chose
-- from the existing list keeps request_id null.
update asset_library.collections c
   set request_id = picked.id
  from (
    select distinct on (r.fulfilled_collection_id)
           r.id,
           r.fulfilled_collection_id as collection_id
      from asset_library.asset_requests r
      join asset_library.collections c2 on c2.id = r.fulfilled_collection_id
     where r.fulfilled_collection_id is not null
       and r.fulfilled_at is not null
       and c2.request_id is null
       and c2.created_at between r.fulfilled_at - interval '15 minutes'
                              and r.fulfilled_at + interval '15 minutes'
       and c2.name = left(regexp_replace(btrim(r.title), '[[:space:]]+', ' ', 'g'), 160)
     order by r.fulfilled_collection_id, r.fulfilled_at desc
  ) picked
 where c.id = picked.collection_id
   and c.request_id is null;
