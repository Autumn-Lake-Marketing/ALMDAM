-- Allow Dropbox Chooser and Extension imports to record source = 'dropbox'.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that inserts source = 'dropbox'. Do not apply from the agent.
--
-- No backfill. assets has no Dropbox file id, and uploaded_by = 'Dropbox' is
-- only the default label when staff leave that field empty. Staff can override
-- it on a Dropbox import, or type the same label on a manual upload, so old
-- rows cannot be identified reliably.
--
-- ADD VALUE is the only statement, so one transaction is safe on Postgres 12+.

alter type asset_library.asset_source add value if not exists 'dropbox';
