-- Share-link visitor access: link only, password, or sign-in.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006140000_ai_ocr_phi_smart_search.sql.
-- Do not apply from the agent.
--
-- library_share_links.access_mode already means full|watermarked delivery.
-- The visitor gate is viewer_access (link|password|login). Existing rows
-- default to link, so current /s links stay open to anyone with the URL.
-- collection_share_links.access_mode stays the gate and keeps "open" for
-- link-only. Existing password hashes stay valid. password_version starts at 1
-- so cookies issued before a password change still match.
--
-- ip_hash is sha256(ip || server secret). Raw IP addresses are not stored.
-- The nightly asset-expiry cron deletes attempt and open rows older than 90 days.

alter table asset_library.library_share_links
  add column if not exists viewer_access text not null default 'link',
  add column if not exists password_hash text,
  add column if not exists password_version integer not null default 1,
  add column if not exists password_updated_at timestamptz,
  add column if not exists allowed_emails text[] not null default '{}',
  add column if not exists allowed_min_role text;

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_viewer_access_check;
alter table asset_library.library_share_links
  add constraint library_share_links_viewer_access_check
  check (viewer_access in ('link', 'password', 'login'));

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_viewer_password_check;
alter table asset_library.library_share_links
  add constraint library_share_links_viewer_password_check
  check (
    viewer_access <> 'password'
    or (password_hash is not null and btrim(password_hash) <> '')
  );

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_password_version_check;
alter table asset_library.library_share_links
  add constraint library_share_links_password_version_check
  check (password_version >= 1);

alter table asset_library.library_share_links
  drop constraint if exists library_share_links_allowed_min_role_check;
alter table asset_library.library_share_links
  add constraint library_share_links_allowed_min_role_check
  check (
    allowed_min_role is null
    or allowed_min_role in ('viewer', 'contributor', 'approver', 'admin')
  );

comment on column asset_library.library_share_links.viewer_access is
  'Who may open /s/[token]: link (anyone with the URL), password, or login. Delivery stays access_mode full|watermarked.';
comment on column asset_library.library_share_links.password_hash is
  'scrypt hash. Required when viewer_access is password. Never store plaintext.';
comment on column asset_library.library_share_links.password_version is
  'Bumped when the password changes. Cookies carry this value and stop working after a bump.';
comment on column asset_library.library_share_links.allowed_emails is
  'Lowercase emails. Empty means no email restriction. With allowed_min_role, either match is enough.';
comment on column asset_library.library_share_links.allowed_min_role is
  'Optional minimum app role for login mode. Null means no role restriction.';

-- The original column check is named collection_share_links_access_mode_check.
-- Drop any access_mode check that does not yet allow login, then add the widened one.
do $$
declare
  constraint_name text;
begin
  for constraint_name in
    select con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
     where nsp.nspname = 'asset_library'
       and rel.relname = 'collection_share_links'
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%access_mode in%'
       and pg_get_constraintdef(con.oid) not ilike '%login%'
  loop
    execute format(
      'alter table asset_library.collection_share_links drop constraint %I',
      constraint_name
    );
  end loop;
end $$;

alter table asset_library.collection_share_links
  drop constraint if exists collection_share_links_access_mode_check;
alter table asset_library.collection_share_links
  add constraint collection_share_links_access_mode_check
  check (access_mode in ('open', 'password', 'login'));

alter table asset_library.collection_share_links
  add column if not exists password_version integer not null default 1,
  add column if not exists password_updated_at timestamptz,
  add column if not exists allowed_emails text[] not null default '{}',
  add column if not exists allowed_min_role text,
  add column if not exists created_by_email text;

alter table asset_library.collection_share_links
  drop constraint if exists collection_share_links_password_version_check;
alter table asset_library.collection_share_links
  add constraint collection_share_links_password_version_check
  check (password_version >= 1);

alter table asset_library.collection_share_links
  drop constraint if exists collection_share_links_allowed_min_role_check;
alter table asset_library.collection_share_links
  add constraint collection_share_links_allowed_min_role_check
  check (
    allowed_min_role is null
    or allowed_min_role in ('viewer', 'contributor', 'approver', 'admin')
  );

comment on column asset_library.collection_share_links.access_mode is
  'Visitor gate for /c/[token]. open is link-only. password and login match library viewer_access.';
comment on column asset_library.collection_share_links.password_version is
  'Bumped when the password changes so older access cookies stop working.';
comment on column asset_library.collection_share_links.allowed_emails is
  'Lowercase emails for login mode. Empty means no email restriction. Either this or allowed_min_role is enough when both are set.';

create table asset_library.share_link_access_attempts (
  id           bigserial primary key,
  link_kind    text not null check (link_kind in ('library', 'gallery')),
  link_id      uuid not null,
  ip_hash      text not null check (btrim(ip_hash) <> ''),
  attempted_at timestamptz not null default now(),
  ok           boolean not null
);

comment on table asset_library.share_link_access_attempts is
  'Password attempts. ip_hash is sha256(ip || server secret). The cron deletes rows older than 90 days.';

create index share_link_access_attempts_lookup_idx
  on asset_library.share_link_access_attempts (link_kind, link_id, ip_hash, attempted_at desc);

create table asset_library.share_link_opens (
  id           bigserial primary key,
  link_kind    text not null check (link_kind in ('library', 'gallery')),
  link_id      uuid not null,
  opened_at    timestamptz not null default now(),
  viewer_email text,
  access_mode  text not null check (access_mode in ('link', 'password', 'login')),
  ip_hash      text
);

comment on table asset_library.share_link_opens is
  'One row per successful share page open. viewer_email is set for login mode or a signed-in staff session. No filenames. The cron deletes rows older than 90 days.';

create index share_link_opens_link_idx
  on asset_library.share_link_opens (link_kind, link_id, opened_at desc);

alter table asset_library.share_link_access_attempts enable row level security;
alter table asset_library.share_link_opens enable row level security;

grant select, insert, delete on asset_library.share_link_access_attempts to asset_library_app;
grant select, insert, delete on asset_library.share_link_opens to asset_library_app;
grant usage, select on sequence asset_library.share_link_access_attempts_id_seq to asset_library_app;
grant usage, select on sequence asset_library.share_link_opens_id_seq to asset_library_app;

revoke update, truncate on asset_library.share_link_access_attempts from asset_library_app;
revoke update, truncate on asset_library.share_link_opens from asset_library_app;

revoke all on asset_library.share_link_access_attempts from anon, authenticated, public;
revoke all on asset_library.share_link_opens from anon, authenticated, public;
revoke all on sequence asset_library.share_link_access_attempts_id_seq from anon, authenticated, public;
revoke all on sequence asset_library.share_link_opens_id_seq from anon, authenticated, public;

create policy asset_library_app_select on asset_library.share_link_access_attempts
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.share_link_access_attempts
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.share_link_access_attempts
  for delete to asset_library_app using (true);

create policy asset_library_app_select on asset_library.share_link_opens
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.share_link_opens
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.share_link_opens
  for delete to asset_library_app using (true);

insert into asset_library.app_settings (key, value)
values
  ('share_link_password_enabled', 'true'::jsonb),
  ('share_link_login_enabled', 'true'::jsonb)
on conflict (key) do nothing;
