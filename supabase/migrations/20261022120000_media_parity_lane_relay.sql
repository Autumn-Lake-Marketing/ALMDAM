-- check_media_parity lanes hand off through the database (pg_net), not by calling themselves.
--
-- A batch lane runs for up to 300 s, then starts its next run. A function's own fetch to its
-- deployment carries the calling request's x-vercel-id (Vercel's recursion protection), so a chain
-- of lanes calling themselves is refused with 508 INFINITE_LOOP_DETECTED after a few hops ("could
-- not start the next lane run"). With this relay the lane asks the database to send the POST:
-- Supabase's pg_net sends it from outside Vercel, so every lane run is a fresh request.
--
-- media_parity_relay holds one row: the site origin the relay may post to, and a random token
-- the run route accepts in X-Almdam-Relay (instead of CRON_SECRET). No one types or copies the
-- token: the database makes it and the app reads it. The functions only ever post
-- {"run_id", "hop"} to <origin>/api/admin/media-parity/run, only for a running run, so the app
-- role cannot use them to reach anything else. Nothing here changes a file.
--
-- Additive and idempotent. The Director applies this by hand after
-- 20261021120000_media_parity_runs.sql. Do not run it from the app. Previews: the origin is the
-- production site, so a Preview deployment's lanes keep calling themselves directly.

begin;

create extension if not exists pg_net with schema extensions;

create table if not exists asset_library.media_parity_relay (
  id          smallint primary key default 1 check (id = 1),
  origin      text not null check (origin ~ '^https://[a-z0-9.-]+$'),
  token       text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  created_at  timestamptz not null default now()
);

insert into asset_library.media_parity_relay (id, origin)
values (1, 'https://almdam.vercel.app')
on conflict (id) do nothing;

comment on table asset_library.media_parity_relay is
  'check_media_parity lane relay: the origin pg_net posts lane runs to, and the token the run route accepts.';

alter table asset_library.media_parity_relay enable row level security;
grant select on asset_library.media_parity_relay to asset_library_app;
revoke insert, update, delete, truncate on asset_library.media_parity_relay from asset_library_app;
do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'asset_library' and tablename = 'media_parity_relay' and policyname = 'asset_library_app_select'
  ) then
    create policy asset_library_app_select on asset_library.media_parity_relay for select to asset_library_app using (true);
  end if;
end
$$;

-- Queue one lane run of a running parity run. Returns pg_net's request id, or null when the
-- origin is not the stored one or the run is not running.
create or replace function asset_library.media_parity_relay_lane(p_origin text, p_run_id uuid, p_hop integer)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_origin text;
  v_token text;
begin
  select r.origin, r.token into v_origin, v_token from asset_library.media_parity_relay r where r.id = 1;
  if v_origin is null or p_origin is distinct from v_origin then
    return null;
  end if;
  if p_hop is null or p_hop < 0 or p_hop > 10000 then
    return null;
  end if;
  if not exists (select 1 from asset_library.media_parity_runs m where m.id = p_run_id and m.status = 'running') then
    return null;
  end if;
  return net.http_post(
    url := v_origin || '/api/admin/media-parity/run',
    body := jsonb_build_object('run_id', p_run_id, 'hop', p_hop),
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Almdam-Relay', v_token),
    timeout_milliseconds := 15000
  );
end
$$;

-- The status pg_net recorded for a relayed request: null while it is pending, -1 when it failed
-- without an answer (timeout, connection), else the HTTP status. pg_net keeps answers 6 hours.
create or replace function asset_library.media_parity_relay_status(p_request_id bigint)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when r.status_code is null then -1 else r.status_code end
    from net._http_response r
   where r.id = p_request_id
$$;

revoke all on function asset_library.media_parity_relay_lane(text, uuid, integer) from public;
revoke all on function asset_library.media_parity_relay_status(bigint) from public;
grant execute on function asset_library.media_parity_relay_lane(text, uuid, integer) to asset_library_app;
grant execute on function asset_library.media_parity_relay_status(bigint) to asset_library_app;

-- Same lockdown as 20261011150200_revoke_public_grants.sql.
do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.media_parity_relay from %s', coalesce(grantees, 'public'));
  execute format('revoke all on function asset_library.media_parity_relay_lane(text, uuid, integer) from %s', coalesce(grantees, 'public'));
  execute format('revoke all on function asset_library.media_parity_relay_status(bigint) from %s', coalesce(grantees, 'public'));
end
$$;

commit;
