-- Download sizes: built-in rows, exact transforms, and personal sizes.
--
-- Apply out-of-band after merge (Director), after 20261007140000_guest_watermark_requests_notifications.sql.
-- Do not apply from the agent. Additive and idempotent. Does not delete preset rows.
-- Existing download_events.preset_id values stay valid: Original, Web large, and
-- Social square are updated in place. Email / small is renamed on the same id.

alter table asset_library.download_presets
  add column if not exists built_in boolean not null default false,
  add column if not exists use_line text,
  add column if not exists menu_group text,
  add column if not exists transform text;

alter table asset_library.assets
  add column if not exists width integer,
  add column if not exists height integer;

alter table asset_library.asset_versions
  add column if not exists width integer,
  add column if not exists height integer;

comment on column asset_library.download_presets.built_in is
  'Seeded size. Deactivate instead of deleting so download history keeps the id.';
comment on column asset_library.download_presets.transform is
  'Exact Cloudinary chain without fl_attachment. Null uses the composed width and quality.';
comment on column asset_library.download_presets.menu_group is
  'original, social, web, print, or logo.';
comment on column asset_library.assets.width is
  'Pixel width of the stored file. Null when unknown. Used to hide sizes larger than the file.';
comment on column asset_library.assets.height is
  'Pixel height of the stored file. Null when unknown.';

do $$ begin
  alter table asset_library.download_presets
    add constraint download_presets_menu_group_check
    check (menu_group is null or menu_group in ('original', 'social', 'web', 'print', 'logo'));
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table asset_library.download_presets
    add constraint download_presets_transform_check
    check (transform is null or transform ~ '^[A-Za-z0-9_,:./-]+$');
exception when duplicate_object then null;
end $$;

do $$ begin
  alter table asset_library.assets
    add constraint assets_pixel_size_check
    check (
      (width is null and height is null)
      or (width between 1 and 30000 and height between 1 and 30000)
    );
exception when duplicate_object then null;
end $$;

-- Keep ids. Fill the exact chain only when it is still empty so a later
-- admin edit is not overwritten if this file is applied twice.
update asset_library.download_presets
   set name = 'Original',
       built_in = true,
       menu_group = 'original',
       use_line = coalesce(use_line, 'Hand the file to a designer or agency'),
       format = 'original',
       max_width = null,
       max_height = null,
       quality = null,
       crop_aspect = null,
       sort_order = 0
 where slug = 'original';

update asset_library.download_presets
   set name = 'Web large',
       built_in = true,
       menu_group = 'web',
       use_line = 'Website, Canva, and general use',
       format = 'jpg',
       max_width = 2560,
       max_height = 2560,
       quality = null,
       crop_aspect = null,
       transform = 'c_limit,w_2560,h_2560/f_jpg,q_auto:good/cs_srgb',
       sort_order = 20
 where slug = 'web-large'
   and transform is null;

update asset_library.download_presets
   set name = 'Social square',
       built_in = true,
       menu_group = 'social',
       use_line = 'Instagram grid, Facebook, LinkedIn, and X',
       format = 'jpg',
       max_width = 1080,
       max_height = 1080,
       quality = null,
       crop_aspect = '1:1',
       transform = 'c_lfill,g_auto,w_1080,h_1080/f_jpg,q_auto/cs_srgb',
       sort_order = 11
 where slug = 'social-square'
   and transform is null;

update asset_library.download_presets
   set name = 'Email header',
       slug = 'email-header',
       built_in = true,
       menu_group = 'web',
       use_line = 'Newsletter or facility email banner',
       format = 'jpg',
       max_width = 1200,
       max_height = null,
       quality = null,
       crop_aspect = null,
       transform = 'c_limit,w_1200/f_jpg,q_auto/cs_srgb',
       sort_order = 22
 where slug = 'email-small'
   and not exists (select 1 from asset_library.download_presets where slug = 'email-header');

update asset_library.download_presets
   set built_in = true,
       menu_group = 'web',
       use_line = coalesce(use_line, 'Newsletter or facility email banner'),
       transform = coalesce(transform, 'c_limit,w_1200/f_jpg,q_auto/cs_srgb'),
       max_width = coalesce(max_width, 1200),
       sort_order = 22
 where slug = 'email-header'
   and transform is null;

insert into asset_library.download_presets
  (name, slug, format, max_width, max_height, quality, crop_aspect, sort_order, active, built_in, use_line, menu_group, transform)
select v.name, v.slug, v.format, v.max_width, v.max_height, v.quality, v.crop_aspect, v.sort_order, v.active,
       true, v.use_line, v.menu_group, v.transform
  from (
    values
      ('Social 4:5', 'social-4-5', 'jpg', 1080, 1350, null::int, '4:5', 10, true, 'Instagram and Facebook feed post', 'social', 'c_lfill,g_auto,w_1080,h_1350/f_jpg,q_auto/cs_srgb'),
      ('Story / Reel', 'story-reel', 'jpg', 1080, 1920, null, '9:16', 12, true, 'Instagram and Facebook Stories and Reels', 'social', 'c_lfill,g_auto,w_1080,h_1920/f_jpg,q_auto/cs_srgb'),
      ('X post', 'x-post', 'jpg', 1200, 675, null, '16:9', 13, true, 'An image for X', 'social', 'c_lfill,g_auto,w_1200,h_675/f_jpg,q_auto/cs_srgb'),
      ('Link / LinkedIn', 'link-linkedin', 'jpg', 1200, 630, null, '1200:630', 14, true, 'Blog, LinkedIn, and Facebook link preview', 'social', 'c_lfill,g_auto,w_1200,h_630/f_jpg,q_auto/cs_srgb'),
      ('16:9 HD', 'hd-16-9', 'jpg', 1920, 1080, null, '16:9', 21, true, 'Web hero, slides, or a YouTube thumbnail', 'web', 'c_lfill,g_auto,w_1920,h_1080/f_jpg,q_auto:good/cs_srgb'),
      ('Small preview', 'small-preview', 'jpg', 640, 640, null, null, 23, true, 'Slack, internal docs, or a quick look', 'web', 'c_limit,w_640,h_640/f_jpg,q_auto/cs_srgb'),
      ('Print (300 DPI)', 'print-300', 'jpg', 3508, 3508, 95, null, 30, true, 'Flyers, posters, and office printing', 'print', 'c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb'),
      ('Logo PNG', 'logo-png', 'png', 1000, 1000, null, null, 40, true, 'Logos and marks on any background', 'logo', 'c_limit,w_1000,h_1000/f_png/cs_srgb'),
      ('Meta ad 4:5', 'meta-ad-4-5', 'jpg', 1440, 1800, null, '4:5', 15, false, 'Facebook ad image', 'social', 'c_lfill,g_auto,w_1440,h_1800/f_jpg,q_auto')
  ) as v(name, slug, format, max_width, max_height, quality, crop_aspect, sort_order, active, use_line, menu_group, transform)
 where not exists (
   select 1 from asset_library.download_presets p where p.slug = v.slug
 );

-- Personal sizes. One person's menu only. The app filters by the signed-in email.
create table if not exists asset_library.user_download_sizes (
  id          uuid        primary key default gen_random_uuid(),
  user_email  text        not null check (position('@' in user_email) > 1),
  name        text        not null check (char_length(btrim(name)) between 1 and 80),
  crop_aspect text        check (crop_aspect is null or crop_aspect ~ '^[1-9][0-9]*:[1-9][0-9]*$'),
  max_width   int         check (max_width is null or max_width between 1 and 8000),
  max_height  int         check (max_height is null or max_height between 1 and 8000),
  format      text        not null check (format in ('jpg', 'png', 'webp')),
  transform   text        not null check (transform ~ '^[A-Za-z0-9_,:./-]+$'),
  created_at  timestamptz not null default now(),
  check (max_width is not null or max_height is not null)
);

comment on table asset_library.user_download_sizes is
  'Download sizes saved by one person. Shown only in that person''s menus.';

alter table asset_library.user_download_sizes enable row level security;

grant select, insert, delete on asset_library.user_download_sizes to asset_library_app;
revoke delete, truncate on asset_library.user_download_sizes from public;
revoke all on asset_library.user_download_sizes from anon, authenticated;

do $$ begin
  create policy asset_library_app_select on asset_library.user_download_sizes
    for select to asset_library_app using (true);
exception when duplicate_object then null;
end $$;

do $$ begin
  create policy asset_library_app_insert on asset_library.user_download_sizes
    for insert to asset_library_app with check (true);
exception when duplicate_object then null;
end $$;

do $$ begin
  create policy asset_library_app_delete on asset_library.user_download_sizes
    for delete to asset_library_app using (true);
exception when duplicate_object then null;
end $$;
