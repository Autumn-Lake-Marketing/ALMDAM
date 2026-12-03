-- Videos on R2 with no Cloudinary (Cloudinary removal, part C, Nov 18, 2026). One row per video
-- file version whose original is in R2: its 720p streaming preview and poster frame, made by
-- ALMDAM's own video worker (scripts/video-worker.mjs, run by .github/workflows/video-previews.yml
-- or any machine with ffmpeg), or a poster frame the browser took at upload. The objects live in
-- R2 under the original's `derived/<source hash>/` prefix, so deleting a file removes them with
-- its other copies (lib/rejected-purge-db.ts). lib/video-previews.ts reads and writes this table.
--
-- Columns hold R2 keys (never shown to anyone), sizes, a lease for the worker, and short codes.
-- `poster_rev` changes whenever a new poster is stored, so sizes made from an older poster are
-- never served again (lib/video-media-rules.ts videoStillKey).
--
-- Additive and safe to run twice. Writes no row (the worker adds rows for existing videos the
-- first time it asks for work). The Director applies it by hand after
-- 20261118120000_media_warm_runs.sql. Do not run it from the app.
--
-- Verify:
--   select count(*) from asset_library.video_previews;   -- 0
--   select relrowsecurity from pg_class where oid = 'asset_library.video_previews'::regclass;  -- true
--   select has_table_privilege('asset_library_app', 'asset_library.video_previews', 'update');  -- true
--   select has_table_privilege('asset_library_app', 'asset_library.video_previews', 'delete');  -- false

begin;

create table if not exists asset_library.video_previews (
  id               uuid primary key default gen_random_uuid(),
  asset_id         uuid not null references asset_library.assets (id) on delete cascade,
  version_id       uuid not null references asset_library.asset_versions (id) on delete cascade,
  -- The version's cloudinary_public_id (r2/<slot> or storage-only/<slot>): pages find a version's
  -- preview by it. The column name is historic; nothing is on Cloudinary.
  public_id        text not null,
  -- R2 key of the original (originals/<slot>/<uuid>). Never leaves the server.
  source_key       text not null,
  status           text not null default 'queued' check (status in ('queued', 'running', 'ready', 'failed', 'skipped')),
  attempts         smallint not null default 0 check (attempts >= 0),
  -- A failure is queued again on its own once, a day later (lib/video-previews.ts tidyVideoJobs).
  retried          boolean not null default false,
  lease_token      uuid,
  lease_until      timestamptz,
  preview_key      text,
  preview_bytes    bigint check (preview_bytes is null or preview_bytes > 0),
  preview_width    integer check (preview_width is null or preview_width > 0),
  preview_height   integer check (preview_height is null or preview_height > 0),
  duration_seconds numeric(12, 3) check (duration_seconds is null or duration_seconds >= 0),
  poster_key       text,
  poster_rev       text check (poster_rev is null or poster_rev ~ '^[0-9a-f-]{8,64}$'),
  poster_source    text check (poster_source is null or poster_source in ('browser', 'worker')),
  poster_width     integer check (poster_width is null or poster_width > 0),
  poster_height    integer check (poster_height is null or poster_height > 0),
  -- Unfinished multipart uploads of the current lease (aborted on failure or when the file is gone).
  preview_upload_id text,
  poster_upload_id  text,
  -- A short code (not error text): source_unreadable, transcode_failed, too_big, gave_up, deleted, ...
  error_code       text check (error_code is null or char_length(error_code) <= 40),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  ready_at         timestamptz,
  unique (source_key),
  unique (version_id)
);

create index if not exists video_previews_asset_idx on asset_library.video_previews (asset_id);
create index if not exists video_previews_claim_idx on asset_library.video_previews (status, created_at)
  where status in ('queued', 'running');

comment on table asset_library.video_previews is
  'Video file versions in R2: their 720p streaming preview and poster frame (R2 keys, sizes, worker lease). Videos never touch Cloudinary.';

alter table asset_library.video_previews enable row level security;
grant select, insert, update on asset_library.video_previews to asset_library_app;
revoke delete, truncate on asset_library.video_previews from asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'video_previews' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.video_previews for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'video_previews' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.video_previews for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'video_previews' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.video_previews for update to asset_library_app using (true) with check (true);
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
  execute format('revoke all on table asset_library.video_previews from %s', coalesce(grantees, 'public'));
end
$$;

commit;
