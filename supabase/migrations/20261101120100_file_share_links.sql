-- A link for one file from the file page's Share dialog (batch 10-28, item 5).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261101120000_guest_access_requests.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: one nullable column and one partial unique index. Nothing is dropped or
-- renamed and no row is written or changed. Safe while the app runs, and safe to run twice.
--
--   collections.file_link_asset_id   Set on a hidden collection that exists only to hold one file
--                                    for its "Anyone with the link" share link (the existing /s/<token>
--                                    links, library_share_links). At most one per file. Like request
--                                    deliveries (collections.request_id), these never show in the
--                                    Collections list, pickers, search, counts, or suggestions, and
--                                    opening one by address goes to the file's page. Turning the link
--                                    off revokes the link (library_share_links.active = false); the
--                                    hidden collection stays for the next time.
--
-- The app reads the column through to_jsonb, so it works before this is applied; until then the
-- dialog's "Anyone with the link" says to apply this migration (409) and nothing else changes.
--
-- Verification (after applying):
--   -- the column exists and nothing uses it yet (expect 0)
--   select count(*) from asset_library.collections where file_link_asset_id is not null;

begin;

alter table asset_library.collections
  add column if not exists file_link_asset_id uuid references asset_library.assets (id) on delete cascade;

comment on column asset_library.collections.file_link_asset_id is
  'Set when this collection exists only to hold one file for its file-page share link. Null for a real collection. Staff lists omit rows where this is set.';

create unique index if not exists collections_file_link_asset_id_key
  on asset_library.collections (file_link_asset_id)
  where file_link_asset_id is not null;

commit;
