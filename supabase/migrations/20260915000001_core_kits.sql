-- Core Assets (Phase 8). Kits group ordered file variants (logos, wordmarks,
-- reusable graphics). Download builder is AR-locked resize + optional unicolor
-- generate from a master SVG. Normal assets stay unchanged; kit membership is
-- a join table. Optional upload_links.core so a drop batch becomes one kit.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), with or immediately before the
-- app deploy that reads core_kits / core_kit_variants / upload_links.core.
-- Do not apply from the agent.

create table asset_library.core_kits (
  id                   uuid        primary key default gen_random_uuid(),
  name                 text        not null check (name = btrim(name) and name <> ''),
  description          text,
  cover_asset_id       uuid        references asset_library.assets (id) on delete set null,
  tintable             boolean     not null default false,
  master_svg_asset_id  uuid        references asset_library.assets (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint core_kits_tintable_needs_master check (
    not tintable or master_svg_asset_id is not null
  )
);

comment on table asset_library.core_kits is
  'Core Asset kit: a named family of logo/wordmark variants. Download uses the builder, not a blind original.';

comment on column asset_library.core_kits.cover_asset_id is
  'Optional cover. When null, the UI falls back to the first variant by position.';

comment on column asset_library.core_kits.tintable is
  'When true, Download builder offers brand-swatch single-color generates from master_svg_asset_id.';

comment on column asset_library.core_kits.master_svg_asset_id is
  'Variant used as the SVG generate source. Must be a kit member (enforced in app).';

create index core_kits_created_at_idx
  on asset_library.core_kits (created_at desc);

create index core_kits_updated_at_idx
  on asset_library.core_kits (updated_at desc);

create trigger core_kits_set_updated_at
  before update on asset_library.core_kits
  for each row execute function asset_library.set_updated_at();

create table asset_library.core_kit_variants (
  kit_id    uuid    not null references asset_library.core_kits (id) on delete cascade,
  asset_id  uuid    not null references asset_library.assets (id) on delete cascade,
  label     text    not null check (label = btrim(label) and label <> '' and char_length(label) <= 64),
  position  integer not null check (position >= 0),
  primary key (kit_id, asset_id)
);

comment on table asset_library.core_kit_variants is
  'Ordered uploaded variants in a Core kit. One asset belongs to at most one kit. Generated tints are not stored here.';

comment on column asset_library.core_kit_variants.label is
  'Role/label shown in the Download builder (multicolor, black, white, orange, master_svg, or custom).';

-- An asset is a variant of at most one kit (promote/attach is unambiguous).
create unique index core_kit_variants_asset_id_key
  on asset_library.core_kit_variants (asset_id);

create index core_kit_variants_order_idx
  on asset_library.core_kit_variants (kit_id, position, asset_id);

alter table asset_library.upload_links
  add column core boolean not null default false;

comment on column asset_library.upload_links.core is
  'When true, each drop batch is recorded as a Core kit (files become ordered variants).';

alter table asset_library.core_kits          enable row level security;
alter table asset_library.core_kit_variants  enable row level security;

grant select, insert, update on asset_library.core_kits         to asset_library_app;
grant select, insert, delete on asset_library.core_kit_variants to asset_library_app;

revoke delete, truncate on asset_library.core_kits         from asset_library_app;
revoke truncate         on asset_library.core_kit_variants from asset_library_app;

create policy asset_library_app_select on asset_library.core_kits
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.core_kits
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.core_kits
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.core_kit_variants
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.core_kit_variants
  for insert to asset_library_app with check (true);
create policy asset_library_app_delete on asset_library.core_kit_variants
  for delete to asset_library_app using (true);
