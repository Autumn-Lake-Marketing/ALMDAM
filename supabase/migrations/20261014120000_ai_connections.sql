-- AI connector, phase 1: AI apps (Claude, ChatGPT, Cursor, scripts) connect to ALMDAM over MCP.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app (select, insert, update on each new table; no delete or truncate)
-- Apply out-of-band after merge (Director), after 20261013140000_rejected_file_auto_delete.sql,
-- then 20261014120100, 20261014120200, and 20261014120300 in order. Do not apply from the agent.
--
-- Additive and idempotent. Nothing is dropped or deleted.
--
-- Tokens, refresh tokens, authorization codes, and client secrets are stored as sha256 hex only.
-- The plain values are shown once (or sent once to the AI app) and never stored or logged.
--
--   ai_oauth_clients   one row per AI app that registered itself (RFC 7591 dynamic registration).
--   ai_oauth_codes     single-use authorization codes from the consent screen (5 minutes, PKCE S256).
--   ai_connections     one row per connected app or personal key. Revoke sets revoked_at.
--   ai_user_overrides  admin's per-person limit. max_level null means "use the role's limit".
--   ai_rate_windows    one counter per connection and bucket (fixed minute or UTC-day window).

begin;

create table if not exists asset_library.ai_oauth_clients (
  id                          uuid primary key default gen_random_uuid(),
  client_id                   text not null unique,
  client_name                 text not null check (char_length(client_name) between 1 and 100),
  redirect_uris               text[] not null check (cardinality(redirect_uris) between 1 and 10),
  token_endpoint_auth_method  text not null default 'none'
                                check (token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')),
  client_secret_hash          text,
  created_at                  timestamptz not null default now(),
  last_used_at                timestamptz,
  constraint ai_oauth_clients_secret_check
    check ((token_endpoint_auth_method = 'none') = (client_secret_hash is null))
);

comment on table asset_library.ai_oauth_clients is
  'AI apps registered through OAuth dynamic client registration. The name is the app''s own claim; the consent screen also shows where it redirects.';

create table if not exists asset_library.ai_oauth_codes (
  code_hash       text primary key,
  client_id       text not null references asset_library.ai_oauth_clients (client_id),
  user_id         uuid not null references asset_library.app_users (id),
  levels          text[] not null
                    check (cardinality(levels) > 0 and levels <@ array['read', 'contribute', 'review', 'admin']::text[]),
  redirect_uri    text not null,
  code_challenge  text not null,
  resource        text,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  used_at         timestamptz
);

comment on table asset_library.ai_oauth_codes is
  'Single-use OAuth authorization codes (sha256 only). Exchanged once at /api/mcp/oauth/token with the PKCE verifier.';

create table if not exists asset_library.ai_connections (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references asset_library.app_users (id),
  kind                text not null check (kind in ('oauth', 'pat')),
  client_id           text references asset_library.ai_oauth_clients (client_id),
  name                text not null check (char_length(name) between 1 and 100),
  levels              text[] not null
                        check (cardinality(levels) > 0 and levels <@ array['read', 'contribute', 'review', 'admin']::text[]),
  token_hash          text not null unique,
  token_hint          text,
  token_expires_at    timestamptz,
  refresh_hash        text unique,
  refresh_expires_at  timestamptz,
  created_at          timestamptz not null default now(),
  last_used_at        timestamptz,
  revoked_at          timestamptz,
  revoked_by_email    text,
  constraint ai_connections_client_check check ((kind = 'oauth') = (client_id is not null)),
  constraint ai_connections_refresh_check check (kind = 'oauth' or refresh_hash is null)
);

comment on table asset_library.ai_connections is
  'Connected AI apps (kind oauth) and personal keys (kind pat). levels is what the person granted; every call is also capped by their role and the admin limits.';

create index if not exists ai_connections_user_idx
  on asset_library.ai_connections (user_id, created_at desc);
create index if not exists ai_connections_active_idx
  on asset_library.ai_connections (created_at desc)
  where revoked_at is null;

create table if not exists asset_library.ai_user_overrides (
  user_id           uuid primary key references asset_library.app_users (id),
  max_level         text check (max_level in ('none', 'read', 'contribute', 'review', 'admin')),
  updated_at        timestamptz not null default now(),
  updated_by_email  text
);

comment on table asset_library.ai_user_overrides is
  'Admin''s AI limit for one person. Replaces their role''s limit; never above what the role can do. Null max_level means no override.';

create table if not exists asset_library.ai_rate_windows (
  connection_id  uuid not null references asset_library.ai_connections (id),
  bucket         text not null check (bucket in ('read', 'write', 'download_link')),
  window_start   timestamptz not null,
  count          integer not null default 0 check (count >= 0),
  primary key (connection_id, bucket)
);

comment on table asset_library.ai_rate_windows is
  'Rate-limit counter per AI connection and bucket. The row is reused: a call in a new window resets count to 1.';

-- Grants: asset_library_app only. Insert and update are granted explicitly (the app upserts
-- overrides and rate counters with ON CONFLICT DO UPDATE, and revokes with UPDATE).
grant select, insert, update on asset_library.ai_oauth_clients to asset_library_app;
grant select, insert, update on asset_library.ai_oauth_codes to asset_library_app;
grant select, insert, update on asset_library.ai_connections to asset_library_app;
grant select, insert, update on asset_library.ai_user_overrides to asset_library_app;
grant select, insert, update on asset_library.ai_rate_windows to asset_library_app;

revoke delete, truncate on asset_library.ai_oauth_clients from asset_library_app;
revoke delete, truncate on asset_library.ai_oauth_codes from asset_library_app;
revoke delete, truncate on asset_library.ai_connections from asset_library_app;
revoke delete, truncate on asset_library.ai_user_overrides from asset_library_app;
revoke delete, truncate on asset_library.ai_rate_windows from asset_library_app;

-- RLS on, with policies for asset_library_app only (same pattern as dropbox_r2_jobs).
do $$
declare
  t text;
begin
  foreach t in array array['ai_oauth_clients', 'ai_oauth_codes', 'ai_connections', 'ai_user_overrides', 'ai_rate_windows']
  loop
    execute format('alter table asset_library.%I enable row level security', t);
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_select') then
      execute format('create policy asset_library_app_select on asset_library.%I for select to asset_library_app using (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_insert') then
      execute format('create policy asset_library_app_insert on asset_library.%I for insert to asset_library_app with check (true)', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = t and policyname = 'asset_library_app_update') then
      execute format('create policy asset_library_app_update on asset_library.%I for update to asset_library_app using (true) with check (true)', t);
    end if;
  end loop;
end
$$;

-- Same lockdown as 20261011150200_revoke_public_grants.sql for the new tables.
do $$
declare
  grantees text;
  t text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  foreach t in array array['ai_oauth_clients', 'ai_oauth_codes', 'ai_connections', 'ai_user_overrides', 'ai_rate_windows']
  loop
    execute format('revoke all on table asset_library.%I from %s', t, coalesce(grantees, 'public'));
  end loop;
end
$$;

commit;

-- TAIL: nothing to drop or delete in this migration.
