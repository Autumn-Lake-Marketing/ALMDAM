-- AI auto-tags (Phase 7). Cloudinary Amazon Rekognition results live in a
-- separate store from user/link descriptive tags. Visible chips stay
-- descriptive_tags only; AI tags power Find/search and appear on asset
-- detail / more-info.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads ai_tags / asset_ai_tags. Do not apply from the agent.

create table asset_library.ai_tags (
  id          uuid        primary key default gen_random_uuid(),
  name        text        not null check (name = btrim(name) and name <> ''),
  created_at  timestamptz not null default now()
);

comment on table asset_library.ai_tags is
  'Vocabulary for Cloudinary Amazon Rekognition auto-tags. Not mixed into descriptive_tags.';

create unique index ai_tags_name_lower_key
  on asset_library.ai_tags (lower(name));

create table asset_library.asset_ai_tags (
  asset_id    uuid    not null references asset_library.assets (id) on delete cascade,
  ai_tag_id   uuid    not null references asset_library.ai_tags (id) on delete cascade,
  confidence  numeric check (confidence is null or (confidence >= 0 and confidence <= 1)),
  created_at  timestamptz not null default now(),
  primary key (asset_id, ai_tag_id)
);

comment on table asset_library.asset_ai_tags is
  'Per-asset Rekognition tags (confidence ≥ 0.6 at ingest). Hidden from default chips; used by search and asset detail.';

comment on column asset_library.asset_ai_tags.confidence is
  'Optional 0–1 score from aws_rek_tagging. Null when the score was not returned.';

create index asset_ai_tags_ai_tag_id_idx
  on asset_library.asset_ai_tags (ai_tag_id);

alter table asset_library.ai_tags       enable row level security;
alter table asset_library.asset_ai_tags enable row level security;

grant select, insert        on asset_library.ai_tags       to asset_library_app;
grant select, insert, delete on asset_library.asset_ai_tags to asset_library_app;

revoke delete, truncate on asset_library.ai_tags       from asset_library_app;
revoke truncate         on asset_library.asset_ai_tags from asset_library_app;

create policy asset_library_app_select on asset_library.ai_tags
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.ai_tags
  for insert to asset_library_app with check (true);

create policy asset_library_app_select on asset_library.asset_ai_tags
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_ai_tags
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.asset_ai_tags
  for delete to asset_library_app using (true);
