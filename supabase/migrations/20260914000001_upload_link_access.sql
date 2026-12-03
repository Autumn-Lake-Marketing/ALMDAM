-- Per-link access gates: open (default) | password | invite-only.
-- Password is stored hashed (never plaintext). Invite-only is an email
-- allowlist checked at unlock; no magic-link / notify send in this cut.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads access_mode / password_hash / invite_emails.
-- No new tables: column privileges follow the existing
-- grant select, insert, update on asset_library.upload_links to asset_library_app.

alter table asset_library.upload_links
  add column access_mode text not null default 'open'
    check (access_mode in ('open', 'password', 'invite_only')),
  add column password_hash text,
  add column invite_emails text[] not null default '{}';

alter table asset_library.upload_links
  add constraint upload_links_password_hash_for_mode
  check (
    access_mode <> 'password'
    or (password_hash is not null and btrim(password_hash) <> '')
  );

comment on column asset_library.upload_links.access_mode is
  'open: anyone with the URL. password: scrypt hash in password_hash. invite_only: visitor email must match invite_emails. No notify/magic-link.';

comment on column asset_library.upload_links.password_hash is
  'scrypt hash of the link password. Null unless access_mode is password. Never store plaintext.';

comment on column asset_library.upload_links.invite_emails is
  'Lowercased allowlist for invite_only. Empty = nobody can unlock. No email is sent.';
