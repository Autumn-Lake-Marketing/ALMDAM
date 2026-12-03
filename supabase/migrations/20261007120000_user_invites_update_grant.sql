-- Invite save uses INSERT ... ON CONFLICT (email) DO UPDATE.
-- asset_library_app had select, insert, and delete, so a repeat invite
-- failed with permission denied for table user_invites.
--
-- Audit of every other UPDATE and ON CONFLICT DO UPDATE in the app against
-- the grants in earlier migrations: user_invites was the only table missing
-- UPDATE. The rest already grant update to asset_library_app (app_users,
-- app_settings, assets, collections, collection_share_links,
-- library_share_links, upload_links, download_presets, core_kits,
-- photo_releases, asset_releases, notifications, embed_links, ai_runs,
-- ai_gateway_status, asset_ai_analysis, asset_requests, request_links,
-- saved_searches). Tables the app only inserts or deletes were left alone.
--
-- Idempotent. Apply out-of-band after merge (Director). Do not apply from the agent.

grant update on asset_library.user_invites to asset_library_app;
