-- Staff sign-in: users, roles, allowed email domains, and invites.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Apply out-of-band after merge (Director). Do not apply from the agent.
--
-- The app reads and writes these tables server-side through db() (asset_library_app).
-- No RLS changes. app_users.id equals auth.users.id; the app upserts the row
-- after a successful magic-link callback.

create type asset_library.app_user_role as enum (
  'admin',
  'approver',
  'contributor',
  'viewer'
);

create table asset_library.app_users (
  id uuid primary key,
  email text not null unique check (email = lower(email)),
  role asset_library.app_user_role not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);

create table asset_library.allowed_domains (
  domain text primary key check (domain = lower(domain)),
  created_at timestamptz not null default now()
);

create table asset_library.user_invites (
  email text primary key check (email = lower(email)),
  role asset_library.app_user_role not null,
  invited_by text,
  created_at timestamptz not null default now()
);

insert into asset_library.allowed_domains (domain)
values ('autumnlakemarketing.com'), ('autumnhc.net')
on conflict (domain) do nothing;

-- No RLS. The app reads and writes these tables only through db() as
-- asset_library_app. Grants are required for that role; they are not RLS.
grant usage on type asset_library.app_user_role to asset_library_app;

grant select, insert, update on asset_library.app_users to asset_library_app;
revoke delete, truncate on asset_library.app_users from asset_library_app;

grant select, insert, delete on asset_library.allowed_domains to asset_library_app;
revoke truncate on asset_library.allowed_domains from asset_library_app;

grant select, insert, delete on asset_library.user_invites to asset_library_app;
revoke truncate on asset_library.user_invites from asset_library_app;
