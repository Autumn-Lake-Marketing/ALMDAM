-- Data model phase 2, M1: who made each file (Creator).
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261022120000_media_parity_lane_relay.sql.
-- Do not apply from the agent.
--
-- Additive and idempotent: new table, functions, triggers, indexes, and policies only; no column
-- or table is dropped or renamed and no existing row is changed. Safe to run while the app runs
-- (the only lock on an existing table is the short one CREATE TRIGGER takes on assets) and safe
-- to run twice (every statement is IF NOT EXISTS / OR REPLACE / guarded, and the backfill skips
-- files that already have a Creator).
--
-- What it adds:
--   * asset_creators: one row per person who made a file. A file can have several. A row links
--     to an app user (user_id + email) or holds a typed name for someone outside the app
--     (freelancer, agency). Creator is not Source: Source stays on assets.source.
--   * creator_from_uploader(): reads assets.uploaded_by the way the app writes it
--     ("Name <email>", a bare email, a submitter name, 'Dropbox', 'core-folder-import').
--   * A deferred trigger on assets: a file inserted without any Creator gets its uploader as
--     Creator when the transaction commits. The app writes the "Who made this?" answer in the
--     same transaction as the file, so the trigger only fills in when nobody did (older app code,
--     scripts, AI apps, public upload links).
--   * A deferred check on asset_creators: a transaction cannot remove a file's last Creator.
--   * Backfill: every existing file gets its original uploader (assets.uploaded_by, else the
--     first version's) as Creator, marked origin = 'backfill'.
--
-- Verification (run after applying; must return 0):
--
--   select count(*) as assets_without_creator
--     from asset_library.assets a
--    where not exists (select 1 from asset_library.asset_creators c where c.asset_id = a.id);
--
-- Breakdown of what the backfill wrote (for the report; fallbacks are listed by name):
--
--   select origin, (user_id is not null) as linked_to_user, count(*)
--     from asset_library.asset_creators group by 1, 2 order by 1, 2;

begin;

-- Short lock waits: if a long transaction holds assets, this fails fast (nothing is applied) and can
-- simply be run again, instead of queueing uploads behind it.
set local lock_timeout = '10s';

create table if not exists asset_library.asset_creators (
  id          uuid        primary key default gen_random_uuid(),
  asset_id    uuid        not null references asset_library.assets (id) on delete cascade,
  position    integer     not null default 0 check (position >= 0 and position < 100),
  user_id     uuid        references asset_library.app_users (id) on delete set null,
  name        text        not null check (name = btrim(name) and char_length(name) between 1 and 120),
  email       text        check (email is null or (email = lower(btrim(email)) and char_length(email) between 3 and 254)),
  origin      text        not null default 'upload' check (origin in ('upload', 'backfill', 'admin')),
  created_at  timestamptz not null default now(),
  created_by  text
);

comment on table asset_library.asset_creators is
  'Who made a file (Creator). One or more per asset, in order. Linked to an app user, or a typed name for someone outside the app. Set at upload; after upload only admins change it.';
comment on column asset_library.asset_creators.user_id is
  'The app user, when the Creator is one. Null for a typed name (freelancer, agency) or an uploader with no app account.';
comment on column asset_library.asset_creators.name is
  'Display name: the typed name, the display name given at upload, or the email.';
comment on column asset_library.asset_creators.origin is
  'upload (chosen or defaulted at upload), backfill (20261023120000, from uploaded_by), admin (changed by an admin after upload).';

create index if not exists asset_creators_asset_idx
  on asset_library.asset_creators (asset_id, position);
create index if not exists asset_creators_user_idx
  on asset_library.asset_creators (user_id) where user_id is not null;
-- For the Creator filter (phase 3): match by name.
create index if not exists asset_creators_name_idx
  on asset_library.asset_creators (lower(name));
-- One row per person per file: the email when there is one, else the name.
create unique index if not exists asset_creators_asset_person_key
  on asset_library.asset_creators (asset_id, (coalesce(email, lower(name))));

-- uploaded_by → (name, email). Mirrors lib/creator-rules.ts creatorFromUploadedBy.
create or replace function asset_library.creator_from_uploader(
  p_uploaded_by text,
  p_link_name text default null
)
returns table (name text, email text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  raw text := btrim(coalesce(p_uploaded_by, ''));
  m text[];
begin
  if raw = '' then
    if btrim(coalesce(p_link_name, '')) <> '' then
      return query select left('Outside upload: ' || btrim(p_link_name), 120), null::text;
    else
      return query select 'Unknown'::text, null::text;
    end if;
    return;
  end if;
  if raw = 'core-folder-import' then
    return query select 'Branding import'::text, null::text;
    return;
  end if;
  m := regexp_match(raw, '^(.*?)\s*<\s*([^<>\s@]+@[^<>\s@]+)\s*>$');
  if m is not null then
    return query select
      left(coalesce(nullif(btrim(m[1]), ''), lower(m[2])), 120),
      lower(m[2]);
    return;
  end if;
  if raw ~ '^[^<>\s@]+@[^<>\s@]+$' then
    return query select left(lower(raw), 120), lower(raw);
    return;
  end if;
  return query select btrim(left(raw, 120)), null::text;
end;
$$;

-- Fills in the uploader as Creator for a file that reaches commit with none.
create or replace function asset_library.asset_creators_default()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from asset_library.assets a where a.id = new.id) then
    return null;
  end if;
  if exists (select 1 from asset_library.asset_creators c where c.asset_id = new.id) then
    return null;
  end if;
  insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin, created_by)
  select new.id, 0, u.id, p.name, p.email, 'upload', 'system:default-creator'
    from asset_library.creator_from_uploader(
           new.uploaded_by,
           (select l.name from asset_library.upload_links l where l.id = new.upload_link_id)
         ) p
    left join asset_library.app_users u on u.email = p.email
  on conflict do nothing;
  return null;
end;
$$;

-- A transaction may replace a file's Creators but not leave it with none.
create or replace function asset_library.asset_creators_keep_one()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from asset_library.assets a where a.id = old.asset_id)
     and not exists (select 1 from asset_library.asset_creators c where c.asset_id = old.asset_id) then
    raise exception 'A file needs at least one Creator.' using errcode = 'check_violation';
  end if;
  return null;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'assets_default_creator'
       and tgrelid = 'asset_library.assets'::regclass
  ) then
    create constraint trigger assets_default_creator
      after insert on asset_library.assets
      deferrable initially deferred
      for each row execute function asset_library.asset_creators_default();
  end if;
  if not exists (
    select 1 from pg_trigger
     where tgname = 'asset_creators_keep_one'
       and tgrelid = 'asset_library.asset_creators'::regclass
  ) then
    create constraint trigger asset_creators_keep_one
      after delete or update of asset_id on asset_library.asset_creators
      deferrable initially deferred
      for each row execute function asset_library.asset_creators_keep_one();
  end if;
end $$;

-- Backfill: the original uploader of every file that has no Creator yet.
insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin, created_by)
select a.id, 0, u.id, p.name, p.email, 'backfill', 'migration:20261023120000'
  from asset_library.assets a
  left join asset_library.upload_links l on l.id = a.upload_link_id
  cross join lateral asset_library.creator_from_uploader(
    coalesce(
      nullif(btrim(a.uploaded_by), ''),
      (select nullif(btrim(v.uploaded_by), '')
         from asset_library.asset_versions v
        where v.asset_id = a.id
        order by v.version_number
        limit 1)
    ),
    l.name
  ) p
  left join asset_library.app_users u on u.email = p.email
 where not exists (select 1 from asset_library.asset_creators c where c.asset_id = a.id)
on conflict do nothing;

alter table asset_library.asset_creators enable row level security;

grant select, insert, delete on asset_library.asset_creators to asset_library_app;
revoke update, truncate on asset_library.asset_creators from asset_library_app;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_creators' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.asset_creators for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_creators' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.asset_creators for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'asset_creators' and policyname = 'asset_library_app_delete') then
    create policy asset_library_app_delete on asset_library.asset_creators for delete to asset_library_app using (true);
  end if;
end $$;

revoke all on function asset_library.creator_from_uploader(text, text) from public;
revoke all on function asset_library.asset_creators_default() from public;
revoke all on function asset_library.asset_creators_keep_one() from public;
grant execute on function asset_library.creator_from_uploader(text, text) to asset_library_app;
grant execute on function asset_library.asset_creators_default() to asset_library_app;
grant execute on function asset_library.asset_creators_keep_one() to asset_library_app;

-- Same lockdown as 20261011150200_revoke_public_grants.sql.
do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.asset_creators from %s', coalesce(grantees, 'public'));
end $$;

commit;
