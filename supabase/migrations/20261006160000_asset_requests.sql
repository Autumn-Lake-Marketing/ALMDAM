-- Asset requests (staff queue + public request links).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006150000_share_link_access.sql.
-- Do not apply from the agent.
--
-- Public form: /r/[token]. Public status: /r/status/[status_token].
-- Fulfilment stores a collection id and a library_share_links id. The share
-- link is created through the existing library share path (viewer_access gate).
-- Asana is a stub flag, seeded off. Nothing in the app reads it except Settings.

create table asset_library.request_links (
  id               uuid        primary key default gen_random_uuid(),
  token            text        not null unique check (token = btrim(token) and token <> ''),
  name             text        not null check (name = btrim(name) and char_length(name) between 1 and 120),
  facility_id      uuid        references asset_library.facilities (id) on delete set null,
  access_mode      text        not null default 'open' check (access_mode in ('open', 'password')),
  password_hash    text,
  expires_at       timestamptz,
  active           boolean     not null default true,
  created_by_email text        not null check (btrim(created_by_email) <> ''),
  created_at       timestamptz not null default now(),
  revoked_at       timestamptz,
  constraint request_links_password check (
    (access_mode = 'open' and password_hash is null)
    or (access_mode = 'password' and password_hash is not null and btrim(password_hash) <> '')
  )
);

comment on table asset_library.request_links is
  'Public request URLs at /r/[token]. access_mode open|password. Token is the capability. Revoke with active=false.';

comment on column asset_library.request_links.facility_id is
  'Optional preset facility shown on the public form. The form does not list other facilities.';

comment on column asset_library.request_links.password_hash is
  'scrypt hash from lib/link-access.ts. Never returned to the client.';

create index request_links_created_at_idx
  on asset_library.request_links (created_at desc);

create table asset_library.asset_requests (
  id                      uuid        primary key default gen_random_uuid(),
  request_type            text        not null default 'asset' check (request_type in ('asset', 'access')),
  title                   text        not null check (char_length(btrim(title)) between 1 and 160),
  details                 text        check (details is null or char_length(details) <= 4000),
  facility_id             uuid        references asset_library.facilities (id) on delete set null,
  due_on                  date,
  identifiable_residents  text        not null default 'unsure' check (identifiable_residents in ('yes', 'no', 'unsure')),
  intended_uses           text[]      not null default '{}'
                            check (intended_uses <@ array['internal', 'social', 'print', 'paid_ads']::text[]),
  status                  text        not null default 'new' check (status in ('new', 'in_progress', 'fulfilled', 'declined')),
  source                  text        not null check (source in ('staff', 'public_link')),
  requester_user_id       uuid,
  requester_email         text,
  requester_name          text        check (requester_name is null or char_length(requester_name) <= 120),
  request_link_id         uuid        references asset_library.request_links (id) on delete set null,
  status_token            text        not null unique check (status_token = btrim(status_token) and status_token <> ''),
  target_asset_id         uuid        references asset_library.assets (id) on delete set null,
  assignee_email          text,
  internal_notes          text        check (internal_notes is null or char_length(internal_notes) <= 4000),
  fulfilled_collection_id uuid        references asset_library.collections (id) on delete set null,
  fulfilled_share_link_id uuid        references asset_library.library_share_links (id) on delete set null,
  fulfilled_at            timestamptz,
  fulfilled_by_email      text,
  decline_reason          text        check (decline_reason is null or char_length(decline_reason) <= 2000),
  declined_at             timestamptz,
  declined_by_email       text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

comment on table asset_library.asset_requests is
  'Staff and public asset requests. status_token is the /r/status capability. Public pages never read library rows.';

comment on column asset_library.asset_requests.status_token is
  'Unguessable capability for the requester status page. Not the request link token.';

comment on column asset_library.asset_requests.fulfilled_share_link_id is
  'library_share_links.id created by the existing share-link path when an asset request is fulfilled.';

create index asset_requests_status_due_idx
  on asset_library.asset_requests (status, due_on);

create index asset_requests_requester_idx
  on asset_library.asset_requests (requester_user_id, created_at desc);

create index asset_requests_link_idx
  on asset_library.asset_requests (request_link_id)
  where request_link_id is not null;

create table asset_library.request_link_submissions (
  id              uuid        primary key default gen_random_uuid(),
  request_link_id uuid        not null references asset_library.request_links (id) on delete cascade,
  ip_hash         text        not null check (ip_hash = btrim(ip_hash) and ip_hash <> ''),
  created_at      timestamptz not null default now()
);

comment on table asset_library.request_link_submissions is
  'Counts public submits for the 10-per-hour limit. Stores a hash of the IP, never the address.';

create index request_link_submissions_window_idx
  on asset_library.request_link_submissions (request_link_id, ip_hash, created_at desc);

create trigger asset_requests_set_updated_at
  before update on asset_library.asset_requests
  for each row execute function asset_library.set_updated_at();

alter table asset_library.request_links enable row level security;
alter table asset_library.asset_requests enable row level security;
alter table asset_library.request_link_submissions enable row level security;

grant select, insert, update on asset_library.request_links to asset_library_app;
grant select, insert, update on asset_library.asset_requests to asset_library_app;
grant select, insert on asset_library.request_link_submissions to asset_library_app;

revoke delete, truncate on asset_library.request_links from asset_library_app;
revoke delete, truncate on asset_library.asset_requests from asset_library_app;
revoke update, delete, truncate on asset_library.request_link_submissions from asset_library_app;

revoke all on asset_library.request_links from anon, authenticated, public;
revoke all on asset_library.asset_requests from anon, authenticated, public;
revoke all on asset_library.request_link_submissions from anon, authenticated, public;

create policy asset_library_app_select on asset_library.request_links
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.request_links
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.request_links
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.asset_requests
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_requests
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.asset_requests
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.request_link_submissions
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.request_link_submissions
  for insert to asset_library_app with check (true);

insert into asset_library.app_settings (key, value)
values
  ('asset_requests_enabled', 'true'::jsonb),
  ('public_request_links_enabled', 'true'::jsonb),
  ('access_requests_enabled', 'true'::jsonb),
  ('asana_request_tasks_enabled', 'false'::jsonb)
on conflict (key) do nothing;
