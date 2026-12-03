-- Decisions batch Oct 25, 2026, item 9: per-file review requests.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261025120100_user_profile_facility.sql.
-- Do not apply from the agent.
--
-- Non-approvers no longer get the Review queue (the "Use the Review queue" and "Approve uploads"
-- grants stop counting for them; that is app code, no row is changed here). Instead an Approver or
-- Admin asks one person to review one file. While that request is open the person can open that
-- file (and only that file among files waiting for review), approve it, send it back, or reply
-- with feedback. Closing the request (done, or withdrawn) ends their access.
--
-- Additive and idempotent: two new tables, indexes, grants, RLS policies, and one trigger. Nothing
-- existing is dropped, renamed, or changed, and no row is written, so applying it changes nobody's
-- access. Safe to run while the app runs and safe to run twice (IF NOT EXISTS / OR REPLACE /
-- guarded policy and trigger creation). Before it is applied the app works without review
-- requests (asking someone says to apply this migration).
--
--   review_requests          one row per request: the file, the person asked (reviewer), who asked,
--                            an optional message, and the state: open, done (the reviewer approved
--                            or sent it back, someone else decided the file, or the asker marked it
--                            done), or withdrawn (the asker or another approver took it back). At
--                            most one open request per file and person. Rows are never deleted.
--   review_request_comments  append-only feedback on a request (from the reviewer or the asker).
--                            UPDATE and DELETE are refused by a trigger, and the app role is
--                            granted only SELECT and INSERT.
--
-- Verification (after applying; both 0 until someone asks for a review):
--   select count(*) from asset_library.review_requests;
--   select count(*) from asset_library.review_request_comments;

begin;

create table if not exists asset_library.review_requests (
  id                    uuid primary key default gen_random_uuid(),
  asset_id              uuid not null references asset_library.assets (id) on delete cascade,
  reviewer_user_id      uuid not null references asset_library.app_users (id),
  reviewer_email        text not null,
  requested_by_user_id  uuid references asset_library.app_users (id),
  requested_by_email    text not null,
  message               text check (message is null or char_length(message) <= 1000),
  status                text not null default 'open' check (status in ('open', 'done', 'withdrawn')),
  outcome               text check (outcome is null or outcome in ('approved', 'rejected', 'decided_elsewhere', 'marked_done', 'withdrawn')),
  created_at            timestamptz not null default now(),
  closed_at             timestamptz,
  closed_by_email       text,
  constraint review_requests_closed_check check ((status = 'open') = (closed_at is null))
);

comment on table asset_library.review_requests is
  'An Approver or Admin asked one person to review one file. While open, that person can open, approve, send back, or comment on that file only.';
comment on column asset_library.review_requests.outcome is
  'How it closed: approved / rejected (the reviewer decided), decided_elsewhere (someone else approved, sent back, restricted, or archived the file), marked_done, withdrawn.';

create unique index if not exists review_requests_open_key
  on asset_library.review_requests (asset_id, reviewer_user_id) where status = 'open';
create index if not exists review_requests_reviewer_open_idx
  on asset_library.review_requests (reviewer_user_id) where status = 'open';
create index if not exists review_requests_asset_idx
  on asset_library.review_requests (asset_id, created_at desc);

create table if not exists asset_library.review_request_comments (
  id              bigint generated always as identity primary key,
  request_id      uuid not null references asset_library.review_requests (id) on delete cascade,
  author_user_id  uuid,
  author_email    text not null,
  body            text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at      timestamptz not null default now()
);

comment on table asset_library.review_request_comments is
  'Append-only feedback on a review request: the reviewer''s comments back to the person who asked, and replies.';

create index if not exists review_request_comments_request_idx
  on asset_library.review_request_comments (request_id, created_at);

create or replace function asset_library.review_request_comments_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'review_request_comments is append-only';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'review_request_comments_append_only'
       and tgrelid = 'asset_library.review_request_comments'::regclass
  ) then
    create trigger review_request_comments_append_only
      before update or delete on asset_library.review_request_comments
      for each row
      execute function asset_library.review_request_comments_append_only();
  end if;
end
$$;

-- Grants: asset_library_app only. Requests are opened and closed (insert, update); comments are
-- insert-only. No delete or truncate.
grant select, insert, update on asset_library.review_requests to asset_library_app;
grant select, insert on asset_library.review_request_comments to asset_library_app;
revoke delete, truncate on asset_library.review_requests from asset_library_app;
revoke update, delete, truncate on asset_library.review_request_comments from asset_library_app;

revoke all on asset_library.review_requests from anon, authenticated, public;
revoke all on asset_library.review_request_comments from anon, authenticated, public;
revoke all on function asset_library.review_request_comments_append_only() from public;

alter table asset_library.review_requests enable row level security;
alter table asset_library.review_request_comments enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'review_requests' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.review_requests for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'review_requests' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.review_requests for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'review_requests' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.review_requests for update to asset_library_app using (true) with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'review_request_comments' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.review_request_comments for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'review_request_comments' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.review_request_comments for insert to asset_library_app with check (true);
  end if;
end
$$;

commit;
