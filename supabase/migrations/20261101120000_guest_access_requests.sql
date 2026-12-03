-- Guests ask for access to files (batch 10-28, item 3).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261031120000_guest_file_shares.sql (it needs
-- asset_guest_shares, which approving a request writes). Do not apply from the agent.
--
-- Additive and idempotent: one new request type, one new table, its grants, RLS policies, and
-- indexes. Nothing is dropped or renamed and no row is written or changed, so applying it changes
-- nobody's access. Safe while the app runs, and safe to run twice.
--
--   asset_requests.request_type   gains 'guest_access': a Guest asking to see one or more files
--                                  clean (no watermark), optionally with downloads. The check
--                                  constraint is dropped and added again with the new value.
--   asset_request_files           one row per file in a guest_access request:
--                                    level      viewer = see it clean, full = clean and download,
--                                    decision   pending | approved | denied (set once; who and when).
--                                  requester_user_id is copied from the request so one Guest never
--                                  has two pending asks for the same file (partial unique index).
--                                  Approving writes asset_guest_shares (the stronger level wins);
--                                  restricted and expired files stay watermarked for the Guest
--                                  anyway. Rows are never deleted by the app.
--
-- The app connects as one role (asset_library_app), so who may ask and who may decide is checked
-- in the server code on every request (lib/guest-access-request-rules.ts,
-- lib/guest-access-requests.ts). RLS keeps the table to that role.
--
-- Before this is applied: Request access on the file page and in the Library says to apply this
-- migration (409), and the Requests queue works as before.
--
-- Verification (after applying):
--   -- the new type is allowed (expect 1 row naming guest_access)
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'asset_requests_request_type_check' and conrelid = 'asset_library.asset_requests'::regclass;
--   -- the table exists and is empty (expect 0)
--   select count(*) from asset_library.asset_request_files;
--   -- the app role can read, add, and change rows, and cannot delete them (expect t, t, t, f)
--   select has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'select'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'insert'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'update'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'delete');

begin;

alter table asset_library.asset_requests
  drop constraint if exists asset_requests_request_type_check;
alter table asset_library.asset_requests
  add constraint asset_requests_request_type_check
  check (request_type in ('asset', 'access', 'guest_access'));

create table if not exists asset_library.asset_request_files (
  request_id          uuid        not null references asset_library.asset_requests (id) on delete cascade,
  asset_id            uuid        not null references asset_library.assets (id) on delete cascade,
  requester_user_id   uuid        not null references asset_library.app_users (id) on delete cascade,
  level               text        not null check (level in ('viewer', 'full')),
  decision            text        not null default 'pending' check (decision in ('pending', 'approved', 'denied')),
  decided_at          timestamptz,
  decided_by_user_id  uuid,
  decided_by_email    text,
  created_at          timestamptz not null default now(),
  primary key (request_id, asset_id),
  constraint asset_request_files_decided check (
    (decision = 'pending' and decided_at is null) or (decision <> 'pending' and decided_at is not null)
  )
);

comment on table asset_library.asset_request_files is
  'Files a Guest asked to see clean (viewer) or clean and download (full). decision pending|approved|denied; approving writes asset_guest_shares.';

-- One pending ask per Guest and file.
create unique index if not exists asset_request_files_one_pending
  on asset_library.asset_request_files (asset_id, requester_user_id)
  where decision = 'pending';

create index if not exists asset_request_files_requester_idx
  on asset_library.asset_request_files (requester_user_id, asset_id);

grant select, insert, update on asset_library.asset_request_files to asset_library_app;
revoke delete, truncate on asset_library.asset_request_files from asset_library_app;
revoke all on asset_library.asset_request_files from anon, authenticated, public;

alter table asset_library.asset_request_files enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_request_files' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.asset_request_files for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_request_files' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.asset_request_files for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_request_files' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.asset_request_files for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

commit;
