-- Switch the stored image-reading model from the previous default to Claude Haiku 5.5.
--
-- Apply out-of-band after merge (Director), after 20261008120000_custom_download_fit.sql.
-- Do not apply from the agent. Additive and idempotent.
-- A model an admin already chose is left alone. Search stays on text-embedding-3-small.

update asset_library.app_settings
   set value = '"anthropic/claude-haiku-5.5"'::jsonb,
       updated_at = now()
 where key = 'ai_vision_model'
   and value = '"openai/gpt-5.4-mini"'::jsonb;
