-- Image engine ↔ Cloudinary parity as a batch job (check_media_parity start / continue / status).
--
-- A run lists the files it covers in media_parity_files (one row per file, claimed one at a time
-- by background lanes with a lease), and keeps one row per finished check in
-- media_parity_results, so a run survives function timeouts and is read back by status. The rows
-- are the report: asset ids, version numbers, check names, sizes, and scores only, never URLs,
-- storage keys, or file names. Nothing here changes a file.
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261020120000_cloudinary_originals_backfill.sql. Do not run it from the app.

begin;

create table if not exists asset_library.media_parity_runs (
  id                uuid primary key default gen_random_uuid(),
  status            text not null default 'running' check (status in ('running', 'done', 'stopped')),
  mode              text not null check (mode in ('full', 'sample')),
  kinds             text[] not null default '{}',
  check_groups      text[] not null default '{}',
  lanes             integer not null default 16 check (lanes between 1 and 32),
  engine_version    integer,
  total_files       integer not null default 0,
  created_by_email  text not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  last_lane_at      timestamptz,
  finished_at       timestamptz
);

create index if not exists media_parity_runs_recent_idx on asset_library.media_parity_runs (created_at desc);

create table if not exists asset_library.media_parity_files (
  run_id       uuid not null references asset_library.media_parity_runs (id) on delete cascade,
  asset_id     uuid not null,
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  next_check   integer not null default 0 check (next_check >= 0),
  skip_reason  text,
  attempts     integer not null default 0,
  lease_id     uuid,
  lease_until  timestamptz,
  checks_done  integer not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (run_id, asset_id)
);

create index if not exists media_parity_files_open_idx
  on asset_library.media_parity_files (run_id, asset_id)
  where status in ('queued', 'running');

create table if not exists asset_library.media_parity_results (
  run_id       uuid not null references asset_library.media_parity_runs (id) on delete cascade,
  asset_id     uuid not null,
  version      integer,
  kind         text not null,
  check_group  text not null,
  check_name   text not null,
  pass         boolean not null,
  reasons      text[] not null default '{}',
  cloudinary   jsonb,
  engine       jsonb,
  expected     jsonb,
  diff_pct     real,
  ssim         real,
  created_at   timestamptz not null default now(),
  primary key (run_id, asset_id, check_name)
);

create index if not exists media_parity_results_failed_idx
  on asset_library.media_parity_results (run_id, check_group)
  where not pass;

comment on table asset_library.media_parity_runs is
  'check_media_parity batch runs (engine vs Cloudinary). The report; nothing here changes a file.';
comment on table asset_library.media_parity_files is
  'Files of a parity run, claimed one at a time by background lanes with a lease.';
comment on table asset_library.media_parity_results is
  'One row per finished parity check: ids, check names, sizes, and scores only.';

-- Grants + RLS (same pattern as dropbox_r2_jobs: asset_library_app only, no delete).
do $$
declare
  t text;
begin
  foreach t in array array['media_parity_runs', 'media_parity_files', 'media_parity_results'] loop
    execute format('alter table asset_library.%I enable row level security', t);
    execute format('grant select, insert, update on asset_library.%I to asset_library_app', t);
    execute format('revoke delete, truncate on asset_library.%I from asset_library_app', t);
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_select') then
      execute format('create policy asset_library_app_select on asset_library.%I for select to asset_library_app using (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_insert') then
      execute format('create policy asset_library_app_insert on asset_library.%I for insert to asset_library_app with check (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_update') then
      execute format('create policy asset_library_app_update on asset_library.%I for update to asset_library_app using (true) with check (true)', t);
    end if;
  end loop;
end
$$;

-- Same lockdown as 20261011150200_revoke_public_grants.sql for the new tables.
do $$
declare
  grantees text;
  t text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  foreach t in array array['media_parity_runs', 'media_parity_files', 'media_parity_results'] loop
    execute format('revoke all on table asset_library.%I from %s', t, coalesce(grantees, 'public'));
  end loop;
end
$$;

commit;
