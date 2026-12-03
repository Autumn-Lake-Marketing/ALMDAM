-- Engine warm-up (Cloudinary removal, part B, Nov 18, 2026): the image engine makes every size of
-- every live file ahead of time and keeps it in R2 (lib/media-warm-run.ts). These tables hold the
-- progress so a run is resumable from any call (Settings, the AI tool warm_engine_sizes, or its
-- background lanes), and a second start never repeats work: a size already in R2 is skipped.
--
-- media_warm_runs: one row per run (status, ENGINE_VERSION it warms, lanes, who started it).
-- media_warm_items: one row per file or Branding kit of a run, leased to one lane at a time.
-- media_warm_relay_lane: pg_net posts a lane's next run to <origin>/api/admin/media-warm/run with
-- the token of the existing parity relay row (20261022120000_media_parity_lane_relay.sql), only for
-- the stored origin and a running warm run, so every lane run is a fresh request (Vercel refuses a
-- function's chain of calls to itself after a few hops). Without that row the app calls the run
-- route directly.
--
-- Additive and safe to run twice. Writes no file row and changes no setting. The Director applies
-- it by hand after 20261113120000_search_trigram_indexes.sql. Do not run it from the app.
--
-- Verify:
--   select count(*) from asset_library.media_warm_runs;            -- 0
--   select count(*) from asset_library.media_warm_items;           -- 0
--   select has_function_privilege('asset_library_app', 'asset_library.media_warm_relay_lane(text, uuid, integer)', 'execute');  -- true

begin;

create table if not exists asset_library.media_warm_runs (
  id               uuid primary key default gen_random_uuid(),
  status           text not null default 'running' check (status in ('running', 'done', 'stopped')),
  engine_version   integer not null check (engine_version > 0),
  lanes            smallint not null default 2 check (lanes between 1 and 4),
  items_total      integer not null default 0 check (items_total >= 0),
  started_by_email text,
  started_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz
);

create index if not exists media_warm_runs_status_idx on asset_library.media_warm_runs (status, started_at desc);

create table if not exists asset_library.media_warm_items (
  run_id       uuid not null references asset_library.media_warm_runs (id) on delete cascade,
  kind         text not null check (kind in ('file', 'kit')),
  item_id      uuid not null,
  seq          integer not null,
  status       text not null default 'queued' check (status in ('queued', 'working', 'done', 'failed', 'skipped')),
  lease_id     uuid,
  lease_until  timestamptz,
  attempts     smallint not null default 0,
  jobs         integer not null default 0,
  written      integer not null default 0,
  existed      integer not null default 0,
  failed       integer not null default 0,
  -- A short code (not error text): not_found, deleted, not_in_r2, not_drawable, engine_error, gave_up.
  reason       text check (reason is null or char_length(reason) <= 40),
  updated_at   timestamptz not null default now(),
  primary key (run_id, kind, item_id)
);

create index if not exists media_warm_items_claim_idx on asset_library.media_warm_items (run_id, status, seq);

comment on table asset_library.media_warm_runs is 'Engine warm-up runs: every size of every live file made ahead of time in R2.';
comment on table asset_library.media_warm_items is 'One file or Branding kit of a warm-up run, leased to one lane at a time. Counts and short codes only.';

do $$
declare
  t text;
begin
  foreach t in array array['media_warm_runs', 'media_warm_items'] loop
    execute format('alter table asset_library.%I enable row level security', t);
    execute format('grant select, insert, update on asset_library.%I to asset_library_app', t);
    execute format('revoke delete, truncate on asset_library.%I from asset_library_app', t);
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

-- Queue one lane run of a running warm-up. Returns pg_net's request id, or null when the relay
-- row or pg_net is missing, the origin is not the stored one, or the run is not running.
create or replace function asset_library.media_warm_relay_lane(p_origin text, p_run_id uuid, p_hop integer)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_origin text;
  v_token text;
begin
  if to_regclass('asset_library.media_parity_relay') is null or to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    return null;
  end if;
  execute 'select r.origin, r.token from asset_library.media_parity_relay r where r.id = 1' into v_origin, v_token;
  if v_origin is null or p_origin is distinct from v_origin then
    return null;
  end if;
  if p_hop is null or p_hop < 0 or p_hop > 10000 then
    return null;
  end if;
  if not exists (select 1 from asset_library.media_warm_runs w where w.id = p_run_id and w.status = 'running') then
    return null;
  end if;
  return net.http_post(
    url := v_origin || '/api/admin/media-warm/run',
    body := jsonb_build_object('run_id', p_run_id, 'hop', p_hop),
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Almdam-Relay', v_token),
    timeout_milliseconds := 15000
  );
end
$$;

revoke all on function asset_library.media_warm_relay_lane(text, uuid, integer) from public;
grant execute on function asset_library.media_warm_relay_lane(text, uuid, integer) to asset_library_app;

do $$
declare
  grantees text;
  t text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  foreach t in array array['media_warm_runs', 'media_warm_items'] loop
    execute format('revoke all on table asset_library.%I from %s', t, coalesce(grantees, 'public'));
  end loop;
  execute format('revoke all on function asset_library.media_warm_relay_lane(text, uuid, integer) from %s', coalesce(grantees, 'public'));
end
$$;

commit;
