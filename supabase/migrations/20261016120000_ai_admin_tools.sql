-- AI connector, phase 4 (Admin): what the admin tools need in the database.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261015120100_collection_owner.sql.
-- Do not apply from the agent.
--
-- 1. Collections can be archived and deleted by admins (Collections → Edit, and the admin AI
--    tools). Archiving hides a collection from Collections, the featured row, and Add to
--    collection, and turns off its live share and gallery links; unarchiving shows it again.
--    Deleting removes the collection row; its file list and its share and gallery links go with
--    it through the existing ON DELETE CASCADE foreign keys. The files stay in the library.
--    The app never deletes a request delivery collection. asset_library_app gets DELETE on
--    collections (and a delete policy) for that.
-- 2. Core kits can be deleted by admins. The kit's variant rows go with it (ON DELETE CASCADE);
--    the files stay. asset_library_app gets DELETE on core_kits (and a delete policy).
-- 3. asset_library.ai_jobs: background jobs an AI app starts (today only Core kit imports from a
--    Dropbox folder). One row per job with the planned files, a cursor, counts, and a lease so
--    one runner works on it at a time. select, insert, update only; no delete.
--
-- Additive and idempotent. Nothing is dropped or deleted.

begin;

-- 1. Collections: archive and delete --------------------------------------------------------

alter table asset_library.collections
  add column if not exists archived_at timestamptz;
alter table asset_library.collections
  add column if not exists archived_by_email text;

comment on column asset_library.collections.archived_at is
  'When an admin archived this collection. Archived collections are hidden from Collections, the featured row, and Add to collection. Null when live.';
comment on column asset_library.collections.archived_by_email is
  'Lowercased email of the admin who archived it.';

create index if not exists collections_archived_idx
  on asset_library.collections (archived_at)
  where archived_at is not null;

grant select, insert, update, delete on asset_library.collections to asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'collections' and policyname = 'asset_library_app_delete') then
    create policy asset_library_app_delete on asset_library.collections
      for delete to asset_library_app using (true);
  end if;
end
$$;

-- 2. Core kits: delete ----------------------------------------------------------------------

grant select, insert, update, delete on asset_library.core_kits to asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'core_kits' and policyname = 'asset_library_app_delete') then
    create policy asset_library_app_delete on asset_library.core_kits
      for delete to asset_library_app using (true);
  end if;
end
$$;

-- 3. AI jobs ----------------------------------------------------------------------------------

create table if not exists asset_library.ai_jobs (
  id             uuid primary key default gen_random_uuid(),
  connection_id  uuid not null references asset_library.ai_connections (id),
  user_id        uuid not null references asset_library.app_users (id),
  user_email     text not null,
  kind           text not null check (kind in ('core_import')),
  status         text not null default 'queued'
                   check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  input          jsonb not null default '{}'::jsonb,
  progress       jsonb not null default '{}'::jsonb,
  next_index     integer not null default 0 check (next_index >= 0),
  total          integer not null default 0 check (total >= 0),
  lease_until    timestamptz,
  error          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  finished_at    timestamptz
);

comment on table asset_library.ai_jobs is
  'Background jobs an AI app started over MCP (Core kit import from a Dropbox folder). input holds the folder and planned files; progress holds counts and the first failures. No file bytes.';

create index if not exists ai_jobs_connection_idx
  on asset_library.ai_jobs (connection_id, created_at desc);
create index if not exists ai_jobs_open_idx
  on asset_library.ai_jobs (updated_at)
  where status in ('queued', 'running');

grant select, insert, update on asset_library.ai_jobs to asset_library_app;
revoke delete, truncate on asset_library.ai_jobs from asset_library_app;

alter table asset_library.ai_jobs enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_jobs' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.ai_jobs
      for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_jobs' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.ai_jobs
      for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_jobs' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.ai_jobs
      for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.ai_jobs from %s', coalesce(grantees, 'public'));
end
$$;

commit;

-- TAIL: nothing to drop or delete in this migration.
