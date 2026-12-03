-- Sharing one file with one Guest (batch 10-27b, item 3).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261030120000_ai_connection_reconnect_by_name_cleanup.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: one new table, its grants, RLS policies, and an index. Nothing existing
-- is dropped, renamed, or changed, and no row is written, so applying it changes nobody's access.
-- Safe while the app runs, and safe to run twice (IF NOT EXISTS, guarded policy creation).
--
--   asset_guest_shares   one row per file and Guest an Approver or Admin shared it with. level:
--                          viewer   the Guest sees this file clean (no watermark), no downloads,
--                          full     the Guest sees it clean and can download it,
--                          none     the share was removed (rows are never deleted).
--                        Restricted and expired files stay watermarked for the Guest anyway, and
--                        files waiting for review never open for a Guest. Only Guests are shared
--                        with this way (checked in lib/guest-share-rules.ts on every save);
--                        everyone else already sees every approved file. Every change is also an
--                        Activity row (asset.guest_share).
--
-- Guests added to a collection (Collections → Edit → Who can see this) use the existing
-- collection_members table (20261028120000_collection_access.sql); no change is needed there.
--
-- The app connects as one role (asset_library_app), so who sees which file clean is checked in the
-- server code on every request (lib/guest-share-rules.ts, lib/guest-shares.ts, lib/auth.ts). RLS
-- here keeps the table to that role: anon, authenticated, and PUBLIC get nothing.
--
-- Deleting a file row (never done by the app; files are purged, not deleted) or an account removes
-- its share rows with it (ON DELETE CASCADE).
--
-- Before this is applied the app works as before for files: Share with a person on the file page
-- says to apply this migration, and Guests added to a collection still work.
--
-- Verification (after applying):
--   -- the table exists and nobody has been shared with yet (expect 0)
--   select count(*) from asset_library.asset_guest_shares;
--   -- the app role can read, add, and change rows, and cannot delete them (expect t, t, t, f)
--   select has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'select'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'insert'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'update'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'delete');

begin;

create table if not exists asset_library.asset_guest_shares (
  asset_id            uuid not null references asset_library.assets (id) on delete cascade,
  user_id             uuid not null references asset_library.app_users (id) on delete cascade,
  level               text not null check (level in ('viewer', 'full', 'none')),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  updated_by_user_id  uuid,
  updated_by_email    text not null,
  primary key (asset_id, user_id)
);

comment on table asset_library.asset_guest_shares is
  'Files shared with one Guest. viewer = sees it clean, no downloads; full = clean and downloads; none = removed (rows are never deleted).';

create index if not exists asset_guest_shares_user_idx
  on asset_library.asset_guest_shares (user_id)
  where level <> 'none';

-- Grants: asset_library_app only. Rows are saved with ON CONFLICT DO UPDATE (removing sets
-- level = 'none').
grant select, insert, update on asset_library.asset_guest_shares to asset_library_app;
revoke delete, truncate on asset_library.asset_guest_shares from asset_library_app;
revoke all on asset_library.asset_guest_shares from anon, authenticated, public;

alter table asset_library.asset_guest_shares enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_guest_shares' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.asset_guest_shares for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_guest_shares' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.asset_guest_shares for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_guest_shares' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.asset_guest_shares for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

commit;
