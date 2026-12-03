-- AI connections: one-time cleanup of duplicate live connections of one app under different client_ids.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: run by the Director as the migration owner; the app role needs nothing new.
-- Apply out-of-band after merge (Director), after 20261029120100_ai_connection_reconnect_cleanup.sql
-- (it writes revoke_reason, added by 20261029120000; applied before that it fails and changes nothing).
-- Do not apply from the agent.
--
-- Reconnecting replaced only the earlier connection with the same client_id. Some apps (Cursor)
-- register a new client_id every time they connect, so one person could still hold several live
-- connections for one app. The app now also replaces live connections with the same app name
-- (the connection's name, which is the app's client_name: trimmed, runs of whitespace read as one
-- space, case ignored). This cleans up what is already there.
--
-- What it changes, and nothing else: among LIVE OAuth connections (kind 'oauth', not revoked, and
-- the refresh token not expired) with a non-empty name, for each person and normalized name with
-- more than one, every one but the newest (latest created_at, then id) gets
--     revoked_at       = now()
--     revoked_by_email = 'system:reconnect-cleanup'
--     revoke_reason    = 'replaced by reconnect'
-- The newest live connection of each person and app name is kept as it is. Other people, other app
-- names (a "Claude" connection next to a "Cursor" one), personal keys (kind 'pat'), connections
-- already revoked or with an expired refresh token, and connections with an empty name are not
-- touched. No row is deleted, no other column changes, no other table is touched (no Activity
-- rows are written).
--
-- Safe to run twice: the second run finds no person with two live connections under one name, so
-- it updates nothing.
--
-- Count first (rows this will revoke):
--   with live as (
--     select row_number() over (
--              partition by user_id, lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g')))
--              order by created_at desc, id desc) as rn
--       from asset_library.ai_connections
--      where kind = 'oauth' and revoked_at is null and refresh_expires_at > now()
--        and lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g'))) <> ''
--   )
--   select count(*) from live where rn > 1;
--
-- Verify after applying (expect 0 rows):
--   select user_id, lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g'))) as app, count(*)
--     from asset_library.ai_connections
--    where kind = 'oauth' and revoked_at is null and refresh_expires_at > now()
--      and lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g'))) <> ''
--    group by 1, 2
--   having count(*) > 1;

begin;

with live as (
  select id,
         row_number() over (
           partition by user_id, lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g')))
           order by created_at desc, id desc
         ) as rn
    from asset_library.ai_connections
   where kind = 'oauth'
     and revoked_at is null
     and refresh_expires_at > now()
     and lower(btrim(regexp_replace(left(name, 100), '\s+', ' ', 'g'))) <> ''
)
update asset_library.ai_connections c
   set revoked_at = now(),
       revoked_by_email = 'system:reconnect-cleanup',
       revoke_reason = 'replaced by reconnect'
  from live
 where c.id = live.id
   and live.rn > 1;

commit;

-- TAIL: nothing to drop. The rows it revokes stay (revoked_at set); nothing is deleted.
