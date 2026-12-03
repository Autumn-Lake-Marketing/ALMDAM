-- Marketing Portal read API: mark Activity rows written by another app calling ALMDAM server to
-- server (a service with its own token), not a person and not an AI app.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Apply out-of-band after merge (Director), after 20261124120000_regions.sql.
-- Do not apply from the agent.
--
-- Widens audit_log_actor_kind_check from ('user', 'ai') to ('user', 'ai', 'service'). Nothing
-- else: no row is written or changed (ALTER TABLE does not fire the append-only row trigger), no
-- grant changes (asset_library_app keeps select and insert only), no new table. Adding the check
-- back validates existing rows, which are all 'user' or 'ai'.
--
-- Before it is applied the app writes the portal's rows with actor_kind 'user' (it retries when
-- the check refuses 'service'); actor_email is 'service:marketing-portal' either way.
--
-- Additive and safe to run twice.
--
-- Verify after applying:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'audit_log_actor_kind_check' and conrelid = 'asset_library.audit_log'::regclass;
--   -- CHECK ((actor_kind = ANY (ARRAY['user'::text, 'ai'::text, 'service'::text])))

begin;

alter table asset_library.audit_log drop constraint if exists audit_log_actor_kind_check;

alter table asset_library.audit_log
  add constraint audit_log_actor_kind_check check (actor_kind in ('user', 'ai', 'service'));

comment on column asset_library.audit_log.actor_kind is
  'user (a person, or a system job), ai (an AI app acting for actor_email through ai_connection_id), or service (another app calling ALMDAM with its own token, such as the Marketing Portal; actor_email names it, e.g. service:marketing-portal).';

commit;

-- TAIL: nothing to drop or delete in this migration.
