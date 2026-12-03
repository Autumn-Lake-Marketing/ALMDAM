-- PERMANENT DATA DELETION: every stored saved search.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261024120000_access_grants.sql.
-- Do not apply from the agent.
--
-- This migration permanently deletes data. It was decided by the product owner on
-- Oct 25, 2026: saved searches are removed from ALMDAM (no page, route, AI tool, or Settings
-- switch uses them any more), and their stored rows are deleted. There is no undo; take a backup
-- first if a copy is wanted.
--
-- What it deletes:
--   * every row of asset_library.saved_searches;
--   * through the existing foreign key (saved_search_hidden.saved_search_id ... on delete cascade),
--     every row of asset_library.saved_search_hidden, which only says "this person hid that
--     shared saved search" and means nothing without it.
--
-- What it does NOT touch: the tables themselves (not dropped), asset_library.search_events (every
-- recorded search stays; it feeds suggestions, Analytics, and Activity), app_settings, or anything
-- else. It is its own migration on purpose, so it can be reviewed and applied (or held back) on
-- its own.
--
-- Before applying, see how many rows it will delete:
--   select (select count(*) from asset_library.saved_searches)      as saved_searches,
--          (select count(*) from asset_library.saved_search_hidden) as saved_search_hidden;
--
-- Safe to run twice: the second run deletes nothing.

begin;

delete from asset_library.saved_searches;

commit;
