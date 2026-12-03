-- Embed links. Public URLs are /e/<token> with an optional .jpg, .png, or .webp suffix.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006120000_analytics_saved_searches.sql.
-- Do not apply from the agent.
--
-- The token is the capability. Revoke sets revoked_at (do not delete the row).
-- The proxy re-checks asset status on every request. hit rows store a referrer
-- host only: no full URL, no IP, no filename.

create table asset_library.embed_links (
  id               uuid primary key default gen_random_uuid(),
  token            text not null unique check (token = btrim(token) and token <> ''),
  asset_id         uuid not null references asset_library.assets (id) on delete cascade,
  preset_slug      text not null default 'web-large' check (preset_slug = btrim(preset_slug) and preset_slug <> ''),
  alt_text         text,
  created_by_email text not null check (btrim(created_by_email) <> ''),
  created_at       timestamptz not null default now(),
  revoked_at       timestamptz,
  revoked_by_email text,
  revoke_reason    text,
  hit_count        bigint not null default 0,
  last_hit_at      timestamptz
);

comment on table asset_library.embed_links is
  'Per-asset embed URLs at /e/<token>. Served by the app proxy, never by a Cloudinary redirect. Revoke with revoked_at.';

comment on column asset_library.embed_links.token is
  'High-entropy capability (randomBytes(18) base64url). Not sequential.';

comment on column asset_library.embed_links.hit_count is
  'Logged hits. Above 2,000 hits in a minute the app samples, so this can undercount a flood.';

create index embed_links_asset_idx on asset_library.embed_links (asset_id);

create table asset_library.embed_hits (
  id            bigserial primary key,
  embed_link_id uuid not null references asset_library.embed_links (id) on delete cascade,
  hit_at        timestamptz not null default now(),
  referer_host  text,
  served        boolean not null,
  block_reason  text
);

comment on table asset_library.embed_hits is
  'One row per logged embed request. referer_host is the hostname only.';

comment on column asset_library.embed_hits.referer_host is
  'Hostname from the Referer header. No path, query, or client IP.';

create index embed_hits_link_idx on asset_library.embed_hits (embed_link_id, hit_at desc);

alter table asset_library.embed_links enable row level security;
alter table asset_library.embed_hits enable row level security;

grant select, insert, update on asset_library.embed_links to asset_library_app;
revoke delete, truncate on asset_library.embed_links from asset_library_app;

grant select, insert on asset_library.embed_hits to asset_library_app;
grant usage, select on sequence asset_library.embed_hits_id_seq to asset_library_app;
revoke update, delete, truncate on asset_library.embed_hits from asset_library_app;

revoke all on asset_library.embed_links from anon, authenticated, public;
revoke all on asset_library.embed_hits from anon, authenticated, public;
revoke all on sequence asset_library.embed_hits_id_seq from anon, authenticated, public;

create policy asset_library_app_select on asset_library.embed_links
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.embed_links
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.embed_links
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.embed_hits
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.embed_hits
  for insert to asset_library_app with check (true);

insert into asset_library.app_settings (key, value)
values ('embed_links_enabled', 'true'::jsonb)
on conflict (key) do nothing;
