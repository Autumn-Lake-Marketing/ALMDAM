-- Cloudflare phase 1: server-to-server Dropbox → R2 imports for big files.
--
-- One row per file. Each run of POST /api/dropbox/r2-jobs/run copies the next parts (ranged
-- reads from a Dropbox temporary link, multipart upload to R2), records progress here, then
-- starts the next run. The asset (or new version) is created only when the copy is complete.
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261012160000_r2_originals.sql. Do not run it from the app.
--
-- source_url_enc holds the Dropbox temporary link encrypted with AES-256-GCM (key derived on the
-- server); it is never returned to a browser and expires in about four hours.
-- hash_state is the saved SHA-256 state so the content hash covers the whole file across runs.

begin;

create table if not exists asset_library.dropbox_r2_jobs (
  id                 uuid primary key default gen_random_uuid(),
  created_by_email   text not null,
  created_by_user_id uuid,
  dropbox_file_id    text,
  dropbox_path       text,
  filename           text not null,
  mime_type          text not null,
  size_bytes         bigint not null check (size_bytes >= 0),
  -- Settings for the asset made at the end.
  asset_id           uuid not null,
  target_asset_id    uuid,
  facility_ids       uuid[] not null default '{}',
  tags               text[] not null default '{}',
  uploaded_by        text,
  expires_at         timestamptz,
  expiry_action      text not null default 'restrict' check (expiry_action in ('restrict', 'archive')),
  upload_batch_id    uuid,
  -- Optional preview from Dropbox's thumbnail (images only), already on Cloudinary.
  preview_public_id  text,
  preview_url        text,
  preview_width      integer,
  preview_height     integer,
  -- Transfer state.
  r2_key             text not null,
  upload_id          text,
  part_size          integer not null check (part_size > 0),
  parts              jsonb not null default '[]'::jsonb,
  bytes_done         bigint not null default 0 check (bytes_done >= 0),
  hash_state         jsonb,
  content_sha256     text,
  source_url_enc     text,
  source_url_expires_at timestamptz,
  status             text not null default 'queued'
                       check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  error              text,
  attempts           integer not null default 0,
  lease_id           uuid,
  lease_until        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  finished_at        timestamptz
);

create index if not exists dropbox_r2_jobs_open_idx
  on asset_library.dropbox_r2_jobs (updated_at)
  where status in ('queued', 'running');
create index if not exists dropbox_r2_jobs_owner_idx
  on asset_library.dropbox_r2_jobs (created_by_email, created_at desc);

comment on table asset_library.dropbox_r2_jobs is
  'Server-to-server Dropbox → R2 copies for big files. Progress per part; the asset is created on completion.';

-- Grants + RLS (same pattern as download_events: asset_library_app only, no delete).
alter table asset_library.dropbox_r2_jobs enable row level security;

grant select, insert, update on asset_library.dropbox_r2_jobs to asset_library_app;
revoke delete, truncate on asset_library.dropbox_r2_jobs from asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'dropbox_r2_jobs' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.dropbox_r2_jobs
      for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'dropbox_r2_jobs' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.dropbox_r2_jobs
      for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'dropbox_r2_jobs' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.dropbox_r2_jobs
      for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

-- Same lockdown as 20261011150200_revoke_public_grants.sql for the new table.
do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.dropbox_r2_jobs from %s', coalesce(grantees, 'public'));
end
$$;

commit;
