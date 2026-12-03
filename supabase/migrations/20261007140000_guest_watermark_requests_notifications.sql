-- Guest role, watermark style, request kinds, and notification preferences.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261007130000_asset_request_kind_example.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent. The new enum value is not used in this file.

alter type asset_library.app_user_role add value if not exists 'guest' before 'viewer';

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_allowed_min_role_check;
alter table asset_library.library_share_links
  add constraint library_share_links_allowed_min_role_check
  check (
    allowed_min_role is null
    or allowed_min_role in ('guest', 'viewer', 'contributor', 'approver', 'admin')
  );

alter table asset_library.collection_share_links
  drop constraint if exists collection_share_links_allowed_min_role_check;
alter table asset_library.collection_share_links
  add constraint collection_share_links_allowed_min_role_check
  check (
    allowed_min_role is null
    or allowed_min_role in ('guest', 'viewer', 'contributor', 'approver', 'admin')
  );

alter table asset_library.library_share_links
  add column if not exists watermark_style text not null default 'corner';

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_watermark_style_check;
alter table asset_library.library_share_links
  add constraint library_share_links_watermark_style_check
  check (watermark_style in ('corner', 'cover'));

comment on column asset_library.library_share_links.watermark_style is
  'corner = small corner mark. cover = large diagonal tile. Watermarked links always show a mark.';

alter table asset_library.asset_requests
  add column if not exists deliverable_kinds text[] not null default '{}';

alter table asset_library.asset_requests
  drop constraint if exists asset_requests_deliverable_kinds_valid;
alter table asset_library.asset_requests
  add constraint asset_requests_deliverable_kinds_valid
  check (
    deliverable_kinds <@ array['logo', 'photo', 'video', 'design', 'document', 'other']::text[]
  );

update asset_library.asset_requests
   set deliverable_kinds = case deliverable_kind
     when 'logo' then array['logo']::text[]
     when 'photo' then array['photo']::text[]
     when 'video' then array['video']::text[]
     when 'flyer' then array['design']::text[]
     when 'social' then array['design']::text[]
     when 'flyer_print' then array['design']::text[]
     when 'social_graphic' then array['design']::text[]
     when 'design' then array['design']::text[]
     when 'document' then array['document']::text[]
     when 'other' then array['other']::text[]
     else '{}'::text[]
   end
 where cardinality(deliverable_kinds) = 0
   and deliverable_kind is not null;

comment on column asset_library.asset_requests.deliverable_kinds is
  'One or more of logo, photo, video, design, document, other. deliverable_kind is kept and no longer written.';

alter table asset_library.asset_requests
  drop constraint if exists asset_requests_intended_uses_check;
alter table asset_library.asset_requests
  add constraint asset_requests_intended_uses_check
  check (
    intended_uses <@ array['internal', 'social', 'print', 'paid_ads', 'website', 'other']::text[]
  );

create table if not exists asset_library.notification_preferences (
  user_id    uuid        not null references asset_library.app_users (id) on delete cascade,
  user_email text        not null check (user_email = lower(user_email)),
  kind       text        not null check (char_length(btrim(kind)) between 1 and 80),
  in_app     boolean     not null default true,
  email      boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind)
);

comment on table asset_library.notification_preferences is
  'Per-user bell preferences. email is stored for a future mail channel and stays false.';
comment on column asset_library.notification_preferences.email is
  'Email delivery is not built. Stored only. The account page shows it as coming soon.';

alter table asset_library.notification_preferences enable row level security;

grant select, insert, update on asset_library.notification_preferences to asset_library_app;
revoke delete, truncate on asset_library.notification_preferences from asset_library_app;
revoke all on asset_library.notification_preferences from anon, authenticated, public;

drop policy if exists notification_preferences_app_select on asset_library.notification_preferences;
drop policy if exists notification_preferences_app_insert on asset_library.notification_preferences;
drop policy if exists notification_preferences_app_update on asset_library.notification_preferences;

create policy notification_preferences_app_select on asset_library.notification_preferences
  for select to asset_library_app using (true);
create policy notification_preferences_app_insert on asset_library.notification_preferences
  for insert to asset_library_app with check (true);
create policy notification_preferences_app_update on asset_library.notification_preferences
  for update to asset_library_app using (true) with check (true);

insert into asset_library.app_settings (key, value)
values ('guest_role_enabled', 'true'::jsonb)
on conflict (key) do nothing;
