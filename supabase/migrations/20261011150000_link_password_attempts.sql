-- Password attempt limits for every link type, and password versions for
-- upload links (/u) and request links (/r).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply by hand after 20261011140000_share_watermark_tiled.sql.
-- Do not run from the agent. Safe to run more than once.
--
-- 1. share_link_access_attempts.link_kind also allows 'upload' and 'request',
--    so /u and /r passwords (and /u invite emails) use the same limiter as /s
--    and /c: 5 failures per IP per 15 minutes, 50 failures per link per hour.
-- 2. A partial index for the per-link count (all IPs, failures only).
-- 3. upload_links.password_version and request_links.password_version. Access
--    cookies carry the version; changing the password bumps it and older
--    cookies stop working. Existing rows start at 1. Cookies set before this
--    deploy have no version and ask for the password again.
--
-- No new grants are needed: asset_library_app already has select and insert on
-- share_link_access_attempts and select, insert, update on upload_links and
-- request_links. Nothing is granted to anon or authenticated.

begin;

alter table asset_library.share_link_access_attempts
  drop constraint if exists share_link_access_attempts_link_kind_check;

alter table asset_library.share_link_access_attempts
  add constraint share_link_access_attempts_link_kind_check
  check (link_kind in ('library', 'gallery', 'upload', 'request'));

comment on column asset_library.share_link_access_attempts.link_kind is
  'library = /s, gallery = /c, upload = /u (password or invite email), request = /r.';

create index if not exists share_link_access_attempts_link_failures_idx
  on asset_library.share_link_access_attempts (link_kind, link_id, attempted_at desc)
  where not ok;

alter table asset_library.upload_links
  add column if not exists password_version integer not null default 1;

alter table asset_library.upload_links
  drop constraint if exists upload_links_password_version_check;

alter table asset_library.upload_links
  add constraint upload_links_password_version_check check (password_version >= 1);

comment on column asset_library.upload_links.password_version is
  'Bumped when the password changes so older /u access cookies stop working.';

alter table asset_library.request_links
  add column if not exists password_version integer not null default 1;

alter table asset_library.request_links
  drop constraint if exists request_links_password_version_check;

alter table asset_library.request_links
  add constraint request_links_password_version_check check (password_version >= 1);

comment on column asset_library.request_links.password_version is
  'Bumped when the password changes so older /r access cookies stop working. Request link passwords cannot be changed today; the column is ready for it.';

revoke all on asset_library.share_link_access_attempts from anon, authenticated;
revoke all on asset_library.upload_links from anon, authenticated;
revoke all on asset_library.request_links from anon, authenticated;

commit;
