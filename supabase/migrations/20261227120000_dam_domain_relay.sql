-- Move the background lane relay to https://dam.autumnlakemarketing.com.
-- Both previous addresses still work, so lanes started there are relayed to the new address.
-- Preview and other unmatched origins keep calling themselves directly.
-- The relay token and permissions stay unchanged.
--
-- Apply out-of-band after merge (Director), after 20261125120000_audit_actor_kind_service.sql.
-- Do not apply from the agent. Idempotent.

begin;

update asset_library.media_parity_relay
   set origin = 'https://dam.autumnlakemarketing.com'
 where origin in ('https://almdam.vercel.app', 'https://assets.autumnlakemarketing.com');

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
  if v_origin is null or not (
    p_origin is not distinct from v_origin
    or (
      v_origin = 'https://dam.autumnlakemarketing.com'
      and coalesce(p_origin in (
        'https://assets.autumnlakemarketing.com',
        'https://almdam.vercel.app'
      ), false)
    )
  ) then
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
  if v_origin is null or not (
    p_origin is not distinct from v_origin
    or (
      v_origin = 'https://dam.autumnlakemarketing.com'
      and coalesce(p_origin in (
        'https://assets.autumnlakemarketing.com',
        'https://almdam.vercel.app'
      ), false)
    )
  ) then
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

commit;
