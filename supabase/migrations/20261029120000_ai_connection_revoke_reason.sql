-- AI connections: record why a connection was revoked.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app (already has select, insert, update on ai_connections; nothing new)
-- Apply out-of-band after merge (Director), after 20261028120000_collection_access.sql, then
-- 20261029120100_ai_connection_reconnect_cleanup.sql. Do not apply from the agent.
--
-- Additive and idempotent: one new nullable text column with no default (a catalog-only change on
-- Postgres 11+: no table rewrite, a brief lock), so it is safe while the app runs and safe to run
-- twice (IF NOT EXISTS, guarded constraint). No row is written and no existing value changes.
--
--   ai_connections.revoke_reason   why the connection was revoked, when it was not a plain
--                                  Disconnect:
--                                    'replaced by reconnect'  the same person connected the same
--                                                             app (client_id) again; the older live
--                                                             connection is revoked in the same
--                                                             transaction (lib/ai-connections.ts
--                                                             createOAuthConnection), and by the
--                                                             one-time cleanup in 20261029120100.
--                                    'disconnect everyone'    an admin used Disconnect everyone in
--                                                             Settings, Integrations, AI apps.
--                                  Null for everything else (plain Disconnect, an app that
--                                  disconnected itself, and every row revoked before this).
--
-- Before it is applied the app still revokes the same rows, only without the reason (it reads the
-- column through to_jsonb and retries an UPDATE without it), so nothing breaks in between.
--
-- Verify after applying:
--   select column_name, data_type, is_nullable
--     from information_schema.columns
--    where table_schema = 'asset_library' and table_name = 'ai_connections' and column_name = 'revoke_reason';
--   -- expect: revoke_reason | text | YES
--   select count(*) from asset_library.ai_connections where revoke_reason is not null;
--   -- expect 0 until the cleanup migration (or the app) revokes something with a reason

begin;

alter table asset_library.ai_connections
  add column if not exists revoke_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'ai_connections_revoke_reason_check'
       and conrelid = 'asset_library.ai_connections'::regclass
  ) then
    alter table asset_library.ai_connections
      add constraint ai_connections_revoke_reason_check
      check (revoke_reason is null or char_length(revoke_reason) between 1 and 200);
  end if;
end
$$;

comment on column asset_library.ai_connections.revoke_reason is
  'Why the connection was revoked when it was not a plain Disconnect: replaced by reconnect, or disconnect everyone. Null otherwise.';

commit;

-- TAIL: nothing to drop or delete in this migration.
