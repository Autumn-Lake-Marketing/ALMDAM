-- Decisions batch Oct 25, 2026, item 3: an optional Facility on each person's profile.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261025120000_delete_saved_searches_data.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: one new nullable column on app_users (with its foreign key) and one
-- index. Nothing is dropped, renamed, or rewritten; every existing person gets NULL (no profile
-- facility), so nobody's search order changes until an admin sets one. Safe to run while the app
-- runs (ADD COLUMN without a default is a catalog-only change; it takes a brief lock on app_users)
-- and safe to run twice (IF NOT EXISTS).
--
--   app_users.facility_id   the facility this person works at, set only by admins (Admin → Access,
--                           one person). Most people leave it blank. When set, Library ranking and
--                           search suggestions boost that facility first (lib/search-ranking.ts).
--                           If the facility is deleted the profile goes back to blank.
--
-- asset_library_app already has select, insert, update on app_users (20261005000000), so no new
-- grant is needed.
--
-- Verification (after applying; 0 until an admin sets someone's facility):
--   select count(*) from asset_library.app_users where facility_id is not null;

begin;

set local lock_timeout = '10s';

alter table asset_library.app_users
  add column if not exists facility_id uuid references asset_library.facilities (id) on delete set null;

comment on column asset_library.app_users.facility_id is
  'Optional profile facility, set by admins. Boosts that facility in Library ranking and search suggestions. Null for most people.';

create index if not exists app_users_facility_idx
  on asset_library.app_users (facility_id) where facility_id is not null;

commit;
