-- Asset request type (logo, photo, video, flyer, social, other) and one
-- optional example file. The object path stays in the database. Public
-- request pages never select it. Staff open the file through a signed URL.
--
-- Idempotent. Apply out-of-band after merge (Director), after
-- 20261007120000_user_invites_update_grant.sql. Do not apply from the agent.

alter table asset_library.asset_requests
  add column if not exists deliverable_kind text;

alter table asset_library.asset_requests
  drop constraint if exists asset_requests_deliverable_kind_valid;
alter table asset_library.asset_requests
  add constraint asset_requests_deliverable_kind_valid
  check (
    deliverable_kind is null
    or deliverable_kind in ('logo', 'photo', 'video', 'flyer', 'social', 'other')
  );

comment on column asset_library.asset_requests.deliverable_kind is
  'What the requester needs: logo, photo, video, flyer, social, or other. Null on access requests and rows from before this column.';

alter table asset_library.asset_requests
  add column if not exists example_object_path text,
  add column if not exists example_filename text,
  add column if not exists example_mime text,
  add column if not exists example_size_bytes bigint;

comment on column asset_library.asset_requests.example_object_path is
  'Private Storage path for one optional example image or PDF. Never returned to the client.';

-- Private bucket. Skipped where the storage schema does not exist.
-- public = false. No storage.objects policies, so only the service role can read or write.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (
       select 1 from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'storage' and c.relname = 'buckets'
     ) then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values (
      'request-examples',
      'request-examples',
      false,
      8388608,
      array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
    )
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end
$$;
