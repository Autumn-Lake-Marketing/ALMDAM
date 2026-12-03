-- Let a watermarked share use the repeated Autumn Lake logo.
-- Apply by hand after 20261011120000_upload_batch_and_download_shapes.sql.
-- Do not run from the agent.

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_watermark_style_check;

alter table asset_library.library_share_links
  add constraint library_share_links_watermark_style_check
  check (watermark_style in ('corner', 'cover', 'tiled'));

comment on column asset_library.library_share_links.watermark_style is
  'corner = small corner words. cover = large diagonal words. tiled = repeated Autumn Lake logo. Watermarked links always show a mark.';
