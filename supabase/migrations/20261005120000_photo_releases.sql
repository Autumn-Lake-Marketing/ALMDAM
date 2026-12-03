-- Phase: Photo releases. Consent / photo release records linked to assets,
-- auto-Restrict when a linked release expires or is revoked, and the Review
-- privacy checklist that gates Approve.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the app
-- deploy that reads these tables / columns. Do not apply from the agent.
--
-- Release status is derived, not stored:
--   revoked  when revoked_at is not null (explicit, with reason and actor)
--   expired  when expires_on is not null and expires_on <= today (UTC); the
--            expiry date is the first day the release is no longer valid
--   active   otherwise
-- Signed form files live in the private Supabase Storage bucket
-- "photo-releases". Rows keep only the object path; the app serves the file to
-- approvers/admins through short-lived signed URLs.

-- ---------------------------------------------------------------------------
-- Releases
-- ---------------------------------------------------------------------------

create table asset_library.photo_releases (
  id               uuid        primary key default gen_random_uuid(),
  facility_id      uuid        references asset_library.facilities (id) on delete set null,
  signed_on        date        not null,
  expires_on       date,
  scopes           text[]      not null,
  notes            text,
  form_object_path text,
  form_filename    text,
  form_mime_type   text,
  form_size_bytes  bigint      check (form_size_bytes is null or form_size_bytes >= 0),
  form_uploaded_at timestamptz,
  form_uploaded_by text,
  revoked_at       timestamptz,
  revoked_by       text,
  revoke_reason    text,
  created_by       text        not null check (btrim(created_by) <> ''),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint photo_releases_scopes_valid check (
    cardinality(scopes) > 0
    and scopes <@ array['internal', 'social', 'print', 'paid_ads']::text[]
  ),
  constraint photo_releases_expiry_after_signed check (
    expires_on is null or expires_on > signed_on
  ),
  constraint photo_releases_revoke_complete check (
    (revoked_at is null and revoked_by is null and revoke_reason is null)
    or (
      revoked_at is not null
      and revoked_by is not null and btrim(revoked_by) <> ''
      and revoke_reason is not null and btrim(revoke_reason) <> ''
      and char_length(revoke_reason) <= 2000
    )
  ),
  constraint photo_releases_form_complete check (
    (form_object_path is null and form_filename is null and form_mime_type is null
       and form_size_bytes is null and form_uploaded_at is null and form_uploaded_by is null)
    or (form_object_path is not null and form_filename is not null and form_mime_type is not null
       and form_size_bytes is not null and form_uploaded_at is not null and form_uploaded_by is not null)
  ),
  constraint photo_releases_notes_len check (notes is null or char_length(notes) <= 2000)
);

comment on table asset_library.photo_releases is
  'Photo release / marketing authorization on file. Status is derived: revoked (revoked_at set), expired (expires_on <= today UTC), else active.';
comment on column asset_library.photo_releases.expires_on is
  'Optional. Null = no expiry. The release is no longer valid from this date (UTC).';
comment on column asset_library.photo_releases.scopes is
  'Scope of use the subject agreed to: any of internal, social, print, paid_ads.';
comment on column asset_library.photo_releases.form_object_path is
  'Object path inside the private Storage bucket photo-releases. Never a public URL. Served only via short-lived signed URLs to approver/admin.';

create index photo_releases_expires_on_idx
  on asset_library.photo_releases (expires_on)
  where expires_on is not null and revoked_at is null;

create index photo_releases_revoked_idx
  on asset_library.photo_releases (revoked_at)
  where revoked_at is not null;

create trigger photo_releases_set_updated_at
  before update on asset_library.photo_releases
  for each row execute function asset_library.set_updated_at();

create table asset_library.photo_release_subjects (
  id            uuid    primary key default gen_random_uuid(),
  release_id    uuid    not null references asset_library.photo_releases (id) on delete cascade,
  position      integer not null check (position >= 0),
  full_name     text    not null check (full_name = btrim(full_name) and full_name <> '' and char_length(full_name) <= 200),
  subject_type  text    not null default 'resident'
    check (subject_type in ('resident', 'patient', 'staff', 'family', 'visitor', 'other')),
  is_minor      boolean not null default false,
  guardian_name text    check (guardian_name is null or (guardian_name = btrim(guardian_name) and guardian_name <> '' and char_length(guardian_name) <= 200)),
  constraint photo_release_subjects_guardian_for_minor check (not is_minor or guardian_name is not null),
  unique (release_id, position)
);

comment on table asset_library.photo_release_subjects is
  'People pictured and covered by a release. Minors require the signing guardian name.';

-- ---------------------------------------------------------------------------
-- Asset <-> release links (many-to-many, soft delete)
-- ---------------------------------------------------------------------------

create table asset_library.asset_releases (
  id          uuid        primary key default gen_random_uuid(),
  asset_id    uuid        not null references asset_library.assets (id) on delete cascade,
  release_id  uuid        not null references asset_library.photo_releases (id) on delete cascade,
  linked_by   text        not null check (btrim(linked_by) <> ''),
  linked_at   timestamptz not null default now(),
  removed_at  timestamptz,
  removed_by  text,
  constraint asset_releases_removed_complete check (
    (removed_at is null and removed_by is null)
    or (removed_at is not null and removed_by is not null and btrim(removed_by) <> '')
  )
);

comment on table asset_library.asset_releases is
  'Which releases cover which assets. Unlink sets removed_at/removed_by; rows are never deleted by the app.';

create unique index asset_releases_active_key
  on asset_library.asset_releases (asset_id, release_id)
  where removed_at is null;

create index asset_releases_release_id_idx
  on asset_library.asset_releases (release_id)
  where removed_at is null;

-- ---------------------------------------------------------------------------
-- Restriction reason on assets (Restricted stays the only status)
-- ---------------------------------------------------------------------------

alter table asset_library.assets
  add column if not exists restriction_reason text,
  add column if not exists restricted_at timestamptz,
  add column if not exists restricted_by text;

alter table asset_library.assets
  drop constraint if exists assets_restriction_reason_valid;
alter table asset_library.assets
  add constraint assets_restriction_reason_valid
  check (restriction_reason is null or restriction_reason in ('manual', 'release_expired', 'release_revoked'));

comment on column asset_library.assets.restriction_reason is
  'Why the asset is Restricted: manual (Review), release_expired, or release_revoked (automatic). Null on older rows and when not restricted.';
comment on column asset_library.assets.restricted_at is
  'When the current restriction was recorded.';
comment on column asset_library.assets.restricted_by is
  'Staff email for manual restricts, or system:photo-releases for automatic ones.';

-- ---------------------------------------------------------------------------
-- Review privacy checklist (append-only)
-- ---------------------------------------------------------------------------

create table asset_library.review_privacy_checks (
  id            uuid        primary key default gen_random_uuid(),
  asset_id      uuid        not null references asset_library.assets (id) on delete cascade,
  version_id    uuid        references asset_library.asset_versions (id) on delete set null,
  item          text        not null
    check (item in ('contains_people', 'release_on_file', 'no_phi_visible', 'scope_matches')),
  checked       boolean     not null,
  intended_uses text[],
  checked_by    text        not null check (btrim(checked_by) <> ''),
  checked_at    timestamptz not null default now(),
  constraint review_privacy_checks_intended_uses check (
    (item = 'scope_matches' and intended_uses is not null
       and intended_uses <@ array['internal', 'social', 'print', 'paid_ads']::text[])
    or (item <> 'scope_matches' and intended_uses is null)
  )
);

comment on table asset_library.review_privacy_checks is
  'Append-only Review privacy checklist. The latest row per (asset, item) for the asset''s current version is the current answer; older rows are history.';
comment on column asset_library.review_privacy_checks.version_id is
  'assets.current_version_id when ticked. A new file version starts the checklist over.';
comment on column asset_library.review_privacy_checks.intended_uses is
  'scope_matches only: the intended use the approver confirmed against the linked releases.';

create index review_privacy_checks_asset_idx
  on asset_library.review_privacy_checks (asset_id, item, checked_at desc);

-- ---------------------------------------------------------------------------
-- Grants + RLS (same belt-and-suspenders pattern as the rest of the schema)
-- ---------------------------------------------------------------------------

alter table asset_library.photo_releases         enable row level security;
alter table asset_library.photo_release_subjects enable row level security;
alter table asset_library.asset_releases         enable row level security;
alter table asset_library.review_privacy_checks  enable row level security;

-- Releases: DELETE only for never-linked releases (enforced in the app); the
-- subject rows are replaced on edit.
grant select, insert, update, delete on asset_library.photo_releases         to asset_library_app;
grant select, insert, delete         on asset_library.photo_release_subjects to asset_library_app;
grant select, insert, update         on asset_library.asset_releases         to asset_library_app;
grant select, insert                 on asset_library.review_privacy_checks  to asset_library_app;

revoke truncate         on asset_library.photo_releases         from asset_library_app;
revoke truncate         on asset_library.photo_release_subjects from asset_library_app;
revoke delete, truncate on asset_library.asset_releases         from asset_library_app;
revoke delete, truncate on asset_library.review_privacy_checks  from asset_library_app;

create policy asset_library_app_select on asset_library.photo_releases
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.photo_releases
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.photo_releases
  for update to asset_library_app using (true) with check (true);
create policy asset_library_app_delete on asset_library.photo_releases
  for delete to asset_library_app using (true);

create policy asset_library_app_select on asset_library.photo_release_subjects
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.photo_release_subjects
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.photo_release_subjects
  for delete to asset_library_app using (true);

create policy asset_library_app_select on asset_library.asset_releases
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_releases
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.asset_releases
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.review_privacy_checks
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.review_privacy_checks
  for insert to asset_library_app with check (true);

-- ---------------------------------------------------------------------------
-- Private Storage bucket for signed forms (Supabase only; skipped elsewhere)
-- ---------------------------------------------------------------------------
-- public = false: no public object URLs. No storage.objects policies are added,
-- so anon/authenticated clients cannot read or write; the app server uses the
-- service role key for upload and to mint short-lived signed URLs.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage')
     and exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'storage' and c.relname = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('photo-releases', 'photo-releases', false, 4194304,
            array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end
$$;
