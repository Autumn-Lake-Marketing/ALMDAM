-- Review page fixes (Oct 26, 2026): AI tags from the image reading, Creators on every upload path,
-- and people's names instead of emails.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261025120200_review_requests.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: two new tables, two new nullable columns, policies, and grants. Nothing
-- is dropped, renamed, or rewritten, and no existing row changes (every new column starts NULL).
-- Safe to run while the app runs (ADD COLUMN without a default is a catalog-only change; each takes
-- a brief lock) and safe to run twice (IF NOT EXISTS and guarded policy creation). Before it is
-- applied the app still works: removed AI tags are not remembered (a later re-reading of the file
-- can bring one back), big Dropbox copies credit the person who started them, and nobody is asked
-- for a display name (headers and Creators keep showing the part of the email before the @).
--
--   asset_ai_tag_removals      one row per AI tag a person removed from a file (Edit tags). When the
--                              image reading finishes, its keywords become the file's AI tags
--                              (lib/ai-tag-sync.ts) except the ones listed here, so a removed chip
--                              stays removed. Rows are never deleted by the app.
--   dropbox_r2_jobs.creators   "Who made this?" for a big Dropbox file copied in the background,
--                              recorded on the file when the copy finishes. Null on older jobs (the
--                              person who started the copy is credited, as before).
--   app_users.display_name     the name a person goes by (Jane Doe). Asked for on their next
--                              sign-in, editable on Account and by admins (Admin → Access). Creators
--                              linked to the person show it. Null until they set it.
--   creator_match_dismissals   an admin said a typed Creator name ("Jane Doe" on files uploaded
--                              through an outside link) is not this person. Confirming a match links
--                              those Creator rows to the person instead (delete + insert, so no
--                              UPDATE grant on asset_creators is needed); nothing links on its own.
--
-- asset_library_app already has select, insert, update on app_users (20261005000000) and on
-- dropbox_r2_jobs (20261012160100), so the new columns need no grant.
--
-- Verification (after applying):
--   -- all four exist (expect 4)
--   select (to_regclass('asset_library.asset_ai_tag_removals') is not null)::int
--        + (to_regclass('asset_library.creator_match_dismissals') is not null)::int
--        + (select count(*) from information_schema.columns
--            where table_schema = 'asset_library'
--              and ((table_name = 'app_users' and column_name = 'display_name')
--                or (table_name = 'dropbox_r2_jobs' and column_name = 'creators')))::int;
--   -- nothing was written (expect 0, 0, 0, 0)
--   select (select count(*) from asset_library.asset_ai_tag_removals),
--          (select count(*) from asset_library.creator_match_dismissals),
--          (select count(*) from asset_library.app_users where display_name is not null),
--          (select count(*) from asset_library.dropbox_r2_jobs where creators is not null);
--   -- the app role can read and add, never change or delete (expect t, t, f, f for each table)
--   select has_table_privilege('asset_library_app', 'asset_library.asset_ai_tag_removals', 'select'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_ai_tag_removals', 'insert'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_ai_tag_removals', 'update'),
--          has_table_privilege('asset_library_app', 'asset_library.asset_ai_tag_removals', 'delete');
--   select has_table_privilege('asset_library_app', 'asset_library.creator_match_dismissals', 'select'),
--          has_table_privilege('asset_library_app', 'asset_library.creator_match_dismissals', 'insert'),
--          has_table_privilege('asset_library_app', 'asset_library.creator_match_dismissals', 'update'),
--          has_table_privilege('asset_library_app', 'asset_library.creator_match_dismissals', 'delete');

begin;

set local lock_timeout = '10s';

-- AI tags a person removed from a file (item 3 of the Review page fixes).
create table if not exists asset_library.asset_ai_tag_removals (
  asset_id          uuid        not null references asset_library.assets (id) on delete cascade,
  name_key          text        not null check (name_key = lower(btrim(name_key)) and char_length(name_key) between 1 and 200),
  removed_by_email  text,
  removed_at        timestamptz not null default now(),
  primary key (asset_id, name_key)
);

comment on table asset_library.asset_ai_tag_removals is
  'AI tags a person removed from a file. The image reading''s keywords become AI tags except these, so a removed chip stays removed.';

-- "Who made this?" for big Dropbox copies.
alter table asset_library.dropbox_r2_jobs
  add column if not exists creators jsonb check (creators is null or jsonb_typeof(creators) = 'array');

comment on column asset_library.dropbox_r2_jobs.creators is
  'Who made this? for the file this copy creates: [{user_id?, name, email?}]. Null: the person who started the copy.';

-- The name a person goes by.
alter table asset_library.app_users
  add column if not exists display_name text
    check (display_name is null or (display_name = btrim(display_name) and char_length(display_name) between 1 and 80));

comment on column asset_library.app_users.display_name is
  'The name this person goes by. Asked for at sign-in; editable on Account and by admins. Creators linked to the person show it.';

-- Typed Creator names an admin said are not this person.
create table if not exists asset_library.creator_match_dismissals (
  user_id             uuid        not null references asset_library.app_users (id) on delete cascade,
  name_key            text        not null check (name_key = lower(btrim(name_key)) and char_length(name_key) between 1 and 120),
  dismissed_by_email  text        not null,
  dismissed_at        timestamptz not null default now(),
  primary key (user_id, name_key)
);

comment on table asset_library.creator_match_dismissals is
  'Admin → Access: a typed Creator name an admin said is not this person, so it is no longer offered as a possible match.';

alter table asset_library.asset_ai_tag_removals enable row level security;
alter table asset_library.creator_match_dismissals enable row level security;

grant select, insert on asset_library.asset_ai_tag_removals to asset_library_app;
grant select, insert on asset_library.creator_match_dismissals to asset_library_app;
revoke update, delete, truncate on asset_library.asset_ai_tag_removals from asset_library_app;
revoke update, delete, truncate on asset_library.creator_match_dismissals from asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_ai_tag_removals' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.asset_ai_tag_removals for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_ai_tag_removals' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.asset_ai_tag_removals for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'creator_match_dismissals' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.creator_match_dismissals for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'creator_match_dismissals' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.creator_match_dismissals for insert to asset_library_app with check (true);
  end if;
end $$;

-- Same lockdown as 20261011150200_revoke_public_grants.sql.
do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.asset_ai_tag_removals from %s', coalesce(grantees, 'public'));
  execute format('revoke all on table asset_library.creator_match_dismissals from %s', coalesce(grantees, 'public'));
end $$;

commit;
