-- AI connector: two-step confirmation for AI tools that change or remove a lot.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app (select, insert, update; no delete or truncate)
-- Apply out-of-band after merge (Director), after 20261014120000_ai_connections.sql.
-- Do not apply from the agent.
--
-- The first call to such a tool returns a preview and a confirm_token. The second call, with the
-- same tool and arguments plus that token, does the work. A token lasts five minutes, works once
-- (used_at is set in the same statement that accepts it), and only for the same connection,
-- tool, and arguments (args_hash). Only sha256 of the token is stored.
--
-- Phase 1 tools are read-only, so nothing issues tokens yet; the table and helper are ready for
-- the Contribute, Review, and Admin tools.
--
-- Additive and idempotent.

begin;

create table if not exists asset_library.ai_confirm_tokens (
  token_hash     text primary key,
  connection_id  uuid not null references asset_library.ai_connections (id),
  tool           text not null check (char_length(tool) between 1 and 80),
  args_hash      text not null,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  used_at        timestamptz
);

create index if not exists ai_confirm_tokens_connection_idx
  on asset_library.ai_confirm_tokens (connection_id, created_at desc);

comment on table asset_library.ai_confirm_tokens is
  'Single-use, five-minute confirmation codes for destructive AI tool calls. sha256 only.';

alter table asset_library.ai_confirm_tokens enable row level security;

grant select, insert, update on asset_library.ai_confirm_tokens to asset_library_app;
revoke delete, truncate on asset_library.ai_confirm_tokens from asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_confirm_tokens' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.ai_confirm_tokens
      for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_confirm_tokens' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.ai_confirm_tokens
      for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_confirm_tokens' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.ai_confirm_tokens
      for update to asset_library_app using (true) with check (true);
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
  execute format('revoke all on table asset_library.ai_confirm_tokens from %s', coalesce(grantees, 'public'));
end
$$;

commit;

-- TAIL: nothing to drop or delete in this migration.
