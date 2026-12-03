-- Dropbox import in the background, every size (Nov 9, 2026).
--
-- Every picked Dropbox file becomes one row in asset_library.dropbox_r2_jobs. Until now only big
-- files did (R2 copies, part by part); small files were downloaded twice inside the request (once
-- to hash, once to import) and a 50-file pick could time out. Now:
--   kind 'r2'      a big file, copied part by part into R2 (as before; the default for old rows)
--   kind 'direct'  a small file, downloaded once by a background run and stored like an upload
-- A few runs work through the waiting rows at a time (lib/dropbox-r2-jobs.ts runDropboxWork).
--
-- Columns added:
--   kind                  'r2' | 'direct' (default 'r2', so existing rows keep their meaning)
--   dropbox_content_hash  Dropbox's own content_hash of the file. With content_sha256 (already
--                         here) it lets a re-pick of the same file be recognised without
--                         downloading it again.
--   allow_duplicate       the person chose "Upload anyway": keep it even when the same bytes are
--                         already in ALMDAM. Otherwise such a file is skipped.
--   duplicate_of          the file it matched when it was skipped.
-- Status 'skipped' is added (already in ALMDAM). r2_key may be null ('direct' rows have no
-- multipart upload).
--
-- Additive and safe to run twice: no row is changed, no column dropped, nothing renamed. Adding
-- columns with constant defaults is catalog-only on Postgres 11+. Grants and RLS are unchanged
-- (asset_library_app already has select, insert, update on the table).
--
-- Write-only: the Director applies this by hand after 20261102120000_access_expiry.sql. Do not
-- apply from the agent. Before it is applied the app keeps the older path: small files are
-- imported inside the request (each downloaded once, a few at a time) and big ones copy as before.
--
-- Verify after applying (each should return one row / true):
--   select count(*) = 4 from information_schema.columns
--    where table_schema = 'asset_library' and table_name = 'dropbox_r2_jobs'
--      and column_name in ('kind', 'dropbox_content_hash', 'allow_duplicate', 'duplicate_of');
--   select pg_get_constraintdef(oid) like '%skipped%' from pg_constraint
--    where conname = 'dropbox_r2_jobs_status_check';
--   select count(*) = 0 from asset_library.dropbox_r2_jobs where kind <> 'r2';  -- right after applying

begin;

alter table asset_library.dropbox_r2_jobs add column if not exists kind text not null default 'r2';
alter table asset_library.dropbox_r2_jobs add column if not exists dropbox_content_hash text;
alter table asset_library.dropbox_r2_jobs add column if not exists allow_duplicate boolean not null default false;
alter table asset_library.dropbox_r2_jobs add column if not exists duplicate_of uuid;
alter table asset_library.dropbox_r2_jobs alter column r2_key drop not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'dropbox_r2_jobs_kind_check'
       and conrelid = 'asset_library.dropbox_r2_jobs'::regclass
  ) then
    alter table asset_library.dropbox_r2_jobs
      add constraint dropbox_r2_jobs_kind_check check (kind in ('r2', 'direct'));
  end if;
end
$$;

-- The status check gains 'skipped'. Dropped and added in the same transaction; every existing
-- value is still allowed, so no row can fail it.
alter table asset_library.dropbox_r2_jobs drop constraint if exists dropbox_r2_jobs_status_check;
alter table asset_library.dropbox_r2_jobs
  add constraint dropbox_r2_jobs_status_check
  check (status in ('queued', 'running', 'done', 'failed', 'cancelled', 'skipped'));

-- Re-pick recognition and the per-import progress list.
create index if not exists dropbox_r2_jobs_content_hash_idx
  on asset_library.dropbox_r2_jobs (dropbox_content_hash)
  where dropbox_content_hash is not null;
create index if not exists dropbox_r2_jobs_batch_idx
  on asset_library.dropbox_r2_jobs (upload_batch_id);

comment on column asset_library.dropbox_r2_jobs.kind is
  'r2: big file copied part by part into R2. direct: small file downloaded once and stored like an upload.';
comment on column asset_library.dropbox_r2_jobs.allow_duplicate is
  'Upload anyway: keep the file even when the same bytes are already in ALMDAM.';

commit;
