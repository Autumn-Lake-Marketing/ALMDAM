-- AI connections: one-time cleanup of duplicate live connections left by reconnecting.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: run by the Director as the migration owner; the app role needs nothing new.
-- Apply out-of-band after merge (Director), after 20261029120000_ai_connection_revoke_reason.sql
-- (it writes revoke_reason; applied before that migration it fails and changes nothing).
-- Do not apply from the agent.
--
-- Before this change, connecting the same AI app again (same person, same client_id) added a new
-- connection and left the earlier one live, so one person could hold several live connections for
-- one app. The app now revokes the earlier one in the same transaction when it issues the new one.
-- This cleans up what is already there.
--
-- What it changes, and nothing else: among LIVE OAuth connections (kind 'oauth', not revoked, and
-- the refresh token not expired), for each person and client_id with more than one, every one but
-- the newest (latest created_at, then id) gets
--     revoked_at       = now()
--     revoked_by_email = 'system:reconnect-cleanup'
--     revoke_reason    = 'replaced by reconnect'
-- The newest live connection of each person and app is kept as it is. Personal keys (kind 'pat'),
-- connections already revoked, connections whose refresh token already expired, and people with a
-- single live connection per app are not touched. No row is deleted, no other column changes, no
-- other table is touched (no Activity rows are written).
--
-- Safe to run twice: the second run finds no person with two live connections for one app, so it
-- updates nothing.
--
-- Count first (rows this will revoke):
--   with live as (
--     select row_number() over (partition by user_id, client_id order by created_at desc, id desc) as rn
--       from asset_library.ai_connections
--      where kind = 'oauth' and client_id is not null and revoked_at is null and refresh_expires_at > now()
--   )
--   select count(*) from live where rn > 1;
--
-- Verify after applying (expect 0 rows):
--   select user_id, client_id, count(*)
--     from asset_library.ai_connections
--    where kind = 'oauth' and revoked_at is null and refresh_expires_at > now()
--    group by user_id, client_id
--   having count(*) > 1;

begin;

with live as (
  select id,
         row_number() over (partition by user_id, client_id order by created_at desc, id desc) as rn
    from asset_library.ai_connections
   where kind = 'oauth'
     and client_id is not null
     and revoked_at is null
     and refresh_expires_at > now()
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
