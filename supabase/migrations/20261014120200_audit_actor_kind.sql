-- AI connector: mark Activity rows written by an AI app.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app already has select and insert on audit_log (table-level grants cover
--       new columns). No update or delete: audit_log stays append-only.
-- Apply out-of-band after merge (Director), after 20261014120100_ai_confirm_tokens.sql.
-- Do not apply from the agent.
--
-- actor_kind is 'user' for every existing row and for people; 'ai' for a call made by an AI app
-- on someone's behalf (actor_email is still that person). ai_connection_id is the connection
-- that made the call, so Activity can filter by it. No foreign key: history outlives connections.
--
-- Adding a column with a constant default does not rewrite or update rows, so the append-only
-- trigger does not fire. The app writes these columns only on AI rows, so it keeps working
-- before this migration is applied.
--
-- Additive and idempotent.

begin;

alter table asset_library.audit_log
  add column if not exists actor_kind text not null default 'user';

alter table asset_library.audit_log
  add column if not exists ai_connection_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'audit_log_actor_kind_check'
       and conrelid = 'asset_library.audit_log'::regclass
  ) then
    alter table asset_library.audit_log
      add constraint audit_log_actor_kind_check check (actor_kind in ('user', 'ai'));
  end if;
end
$$;

comment on column asset_library.audit_log.actor_kind is
  'user (a person, or a system job) or ai (an AI app acting for actor_email through ai_connection_id).';
comment on column asset_library.audit_log.ai_connection_id is
  'asset_library.ai_connections.id for AI rows. Null for people.';

create index if not exists audit_log_ai_connection_idx
  on asset_library.audit_log (ai_connection_id, occurred_at desc)
  where ai_connection_id is not null;

create index if not exists audit_log_ai_rows_idx
  on asset_library.audit_log (occurred_at desc)
  where actor_kind = 'ai';

commit;

-- TAIL: nothing to drop or delete in this migration.
