-- AI connector, phase 2 (Contribute): uploads started by an AI app.
--
-- Project: shared-internal-tools
-- Schema: asset_library
-- Role: asset_library_app (select, insert, update; no delete or truncate)
-- Apply out-of-band after merge (Director), after 20261014120300_ai_connector_settings.sql,
-- then 20261015120100_collection_owner.sql. Do not apply from the agent.
--
-- An AI app never sends file bytes through MCP. start_upload (or add_version) records one row
-- here and returns presigned R2 URLs: one PUT for files the Upload page sends straight to
-- Cloudinary, multipart part URLs for anything bigger (same thresholds as the page). The AI
-- PUTs the bytes, then finish_upload completes the upload, checks size and SHA-256, and records
-- the asset (or new version) exactly as the Upload page does. cancel_upload aborts it; the daily
-- Dropbox-jobs cron marks rows older than 48 hours expired and removes what they left in R2.
--
-- r2_key and preview_key are opaque (originals/<slot>/<uuid>) and never leave the server except
-- inside the presigned URLs the AI app PUTs to. No names or paths.
--
-- Additive and idempotent. Nothing is dropped or deleted.

begin;

create table if not exists asset_library.ai_uploads (
  id               uuid primary key default gen_random_uuid(),
  connection_id    uuid not null references asset_library.ai_connections (id),
  user_id          uuid not null references asset_library.app_users (id),
  user_email       text not null,
  slot_id          uuid not null,
  target_asset_id  uuid,
  filename         text not null check (char_length(filename) between 1 and 255),
  mime_type        text not null check (char_length(mime_type) between 1 and 200),
  size_bytes       bigint not null check (size_bytes > 0),
  content_sha256   text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  route            text not null check (route in ('direct', 'reduce', 'storage_only')),
  r2_key           text not null unique,
  r2_upload_id     text,
  part_size        integer check (part_size is null or part_size > 0),
  preview_key      text unique,
  facility_ids     uuid[] not null default '{}',
  tags             text[] not null default '{}',
  uploaded_by      text not null,
  expires_at       timestamptz,
  expiry_action    text not null default 'restrict' check (expiry_action in ('restrict', 'archive')),
  original_width   integer check (original_width is null or original_width > 0),
  original_height  integer check (original_height is null or original_height > 0),
  status           text not null default 'open'
                     check (status in ('open', 'finishing', 'finished', 'cancelled', 'expired')),
  error            text,
  result_asset_id  uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz,
  constraint ai_uploads_multipart_check
    check ((route = 'direct') = (r2_upload_id is null) and (r2_upload_id is null) = (part_size is null)),
  constraint ai_uploads_preview_check check (preview_key is null or route = 'reduce')
);

comment on table asset_library.ai_uploads is
  'Uploads an AI app started over MCP: presigned R2 PUTs, then finish_upload records the asset like the Upload page. Open rows expire after 48 hours.';

create index if not exists ai_uploads_connection_idx
  on asset_library.ai_uploads (connection_id, created_at desc);
create index if not exists ai_uploads_open_idx
  on asset_library.ai_uploads (created_at)
  where status in ('open', 'finishing');

grant select, insert, update on asset_library.ai_uploads to asset_library_app;
revoke delete, truncate on asset_library.ai_uploads from asset_library_app;

alter table asset_library.ai_uploads enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_uploads' and policyname = 'asset_library_app_select') then
    create policy asset_library_app_select on asset_library.ai_uploads
      for select to asset_library_app using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_uploads' and policyname = 'asset_library_app_insert') then
    create policy asset_library_app_insert on asset_library.ai_uploads
      for insert to asset_library_app with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'asset_library' and tablename = 'ai_uploads' and policyname = 'asset_library_app_update') then
    create policy asset_library_app_update on asset_library.ai_uploads
      for update to asset_library_app using (true) with check (true);
  end if;
end
$$;

do $$
declare
  grantees text;
begin
  select string_agg(quote_ident(rolname), ', ') || ', public'
    into grantees
    from pg_roles
   where rolname in ('anon', 'authenticated');
  execute format('revoke all on table asset_library.ai_uploads from %s', coalesce(grantees, 'public'));
end
$$;

commit;

-- TAIL: nothing to drop or delete in this migration.
