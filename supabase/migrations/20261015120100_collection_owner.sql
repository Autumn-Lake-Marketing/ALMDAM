-- Who made each collection, so an AI app can add files only to the person's own collections.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app (already has select, insert, update on collections; the table grant
-- covers the new columns, and the grant below is repeated so a column-level setup still works)
-- Apply out-of-band after merge (Director), after 20261015120000_ai_uploads.sql.
-- Do not apply from the agent.
--
-- New collections record created_by_user_id and created_by_email when they are made on
-- /collections/new (POST /api/collections). Older collections are filled in from the Activity
-- log's collection.create rows where one exists; a collection with no such row stays unowned
-- (nobody's own; staff pages are unchanged). Request delivery collections are never "own".
--
-- Additive and idempotent. Nothing is dropped or deleted.

begin;

alter table asset_library.collections
  add column if not exists created_by_user_id uuid;
alter table asset_library.collections
  add column if not exists created_by_email text;

comment on column asset_library.collections.created_by_user_id is
  'app_users.id of the person who made this collection. Null for older collections with no Activity row.';
comment on column asset_library.collections.created_by_email is
  'Lowercased email of the person who made this collection.';

create index if not exists collections_created_by_idx
  on asset_library.collections (created_by_user_id)
  where created_by_user_id is not null;

do $$
begin
  if to_regclass('asset_library.audit_log') is not null then
    update asset_library.collections c
       set created_by_user_id = first_row.actor_user_id,
           created_by_email = lower(first_row.actor_email)
      from (
        select distinct on (l.entity_id)
               l.entity_id,
               l.actor_user_id,
               l.actor_email
          from asset_library.audit_log l
         where l.action = 'collection.create'
           and l.entity_type = 'collection'
           and l.entity_id is not null
           and l.actor_email is not null
         order by l.entity_id, l.occurred_at, l.id
      ) first_row
     where first_row.entity_id = c.id::text
       and c.created_by_user_id is null
       and c.created_by_email is null;
  end if;
end
$$;

grant select, insert, update on asset_library.collections to asset_library_app;

commit;

-- TAIL: nothing to drop or delete in this migration.
