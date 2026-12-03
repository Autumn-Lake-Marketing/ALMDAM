-- AI text extraction, PHI flags, and smart-search embeddings.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after 20261006130000_embed_links.sql.
-- Do not apply from the agent.
--
-- pgvector already exists in schema extensions (base migration). This file does
-- not grant USAGE on extensions. Vector reads and writes go through
-- SECURITY DEFINER functions owned by the migration role.

-- pgvector already exists (base migration); this is a no-op guard on the shared project.
create extension if not exists vector with schema extensions;

create table asset_library.asset_ai_analysis (
  asset_id            uuid primary key references asset_library.assets (id) on delete cascade,
  status              text not null check (status in ('queued', 'done', 'skipped', 'error')),
  source_fingerprint  text,
  model               text,
  description         text,
  keywords            text[] not null default '{}',
  visible_text        text,
  visible_text_tsv    tsvector generated always as (
                        to_tsvector('english', coalesce(visible_text, ''))
                      ) stored,
  phi_flags           text[] not null default '{}',
  phi_reasons         text[] not null default '{}',
  phi_severity        text not null default 'none' check (phi_severity in ('none', 'info', 'review')),
  skip_reason         text,
  error_code          text,
  analyzed_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

comment on table asset_library.asset_ai_analysis is
  'One vision analysis per asset. visible_text may contain PHI and stays in this table. Flags ask a human to review; nothing is auto-deleted or auto-restricted.';

comment on column asset_library.asset_ai_analysis.source_fingerprint is
  'current_version_id|content_sha256|model|ANALYSIS_PROMPT_VERSION. Unchanged means skip the model call.';

comment on column asset_library.asset_ai_analysis.phi_reasons is
  'Short kind and location only. Digit runs and dates are masked before insert.';

create index asset_ai_analysis_visible_text_tsv_idx
  on asset_library.asset_ai_analysis using gin (visible_text_tsv);

create index asset_ai_analysis_phi_review_idx
  on asset_library.asset_ai_analysis (asset_id)
  where phi_severity = 'review';

create index asset_ai_analysis_status_idx
  on asset_library.asset_ai_analysis (status);

create trigger asset_ai_analysis_set_updated_at
  before update on asset_library.asset_ai_analysis
  for each row execute function asset_library.set_updated_at();

create table asset_library.asset_phi_reviews (
  id                  uuid primary key default gen_random_uuid(),
  asset_id            uuid not null references asset_library.assets (id) on delete cascade,
  source_fingerprint  text not null,
  outcome             text not null check (outcome in ('no_phi', 'checked_on_approve')),
  reviewed_by_email   text not null,
  reviewed_at         timestamptz not null default now()
);

comment on table asset_library.asset_phi_reviews is
  'Append-only. A row closes the analysis fingerprint it names. No free-text column.';

create index asset_phi_reviews_asset_idx
  on asset_library.asset_phi_reviews (asset_id, reviewed_at desc);

create table asset_library.asset_embeddings (
  asset_id      uuid primary key references asset_library.assets (id) on delete cascade,
  embedding     extensions.vector(1536) not null,
  model         text not null,
  content_hash  text not null,
  embedded_at   timestamptz not null default now()
);

comment on table asset_library.asset_embeddings is
  'Search and similar-asset vectors. asset_library_app cannot select the embedding column; writes go through upsert_asset_embedding.';

create index asset_embeddings_hnsw_idx
  on asset_library.asset_embeddings
  using hnsw (embedding extensions.vector_cosine_ops);

create table asset_library.ai_runs (
  id                  uuid primary key default gen_random_uuid(),
  kind                text not null check (kind in ('backfill', 'bulk_rerun', 'test')),
  trigger             text not null check (trigger in ('cron', 'admin', 'bulk')),
  started_at          timestamptz not null default now(),
  finished_at         timestamptz,
  analyzed            int not null default 0,
  embedded            int not null default 0,
  skipped             int not null default 0,
  failed              int not null default 0,
  error_code          text,
  triggered_by_email  text
);

comment on table asset_library.ai_runs is
  'One row per backfill, bulk re-run, or connection test. Counts only; no prompts or OCR text.';

create table asset_library.ai_gateway_status (
  id               smallint primary key default 1 check (id = 1),
  last_success_at  timestamptz,
  last_error_code  text,
  last_error_at    timestamptz,
  paused_until     timestamptz,
  updated_at       timestamptz not null default now()
);

comment on table asset_library.ai_gateway_status is
  'Single row (id = 1). A pause skips Gateway calls until paused_until.';

insert into asset_library.ai_gateway_status (id) values (1) on conflict do nothing;

alter table asset_library.search_events
  add column if not exists search_mode text
  check (search_mode in ('keyword', 'hybrid'));

comment on column asset_library.search_events.search_mode is
  'keyword when the library used the existing text search. hybrid when rankings were fused.';

comment on column asset_library.assets.embedding is
  'Unused legacy placeholder. Embeddings live in asset_embeddings.';

-- ---------------------------------------------------------------------------
-- Vector access. SECURITY DEFINER, search_path empty, schema-qualified.
-- The migration owner can read and write extensions.vector. The app role cannot.
-- ---------------------------------------------------------------------------

create function asset_library.upsert_asset_embedding(
  p_asset_id uuid,
  p_embedding text,
  p_model text,
  p_content_hash text
) returns void
language sql
security definer
set search_path = ''
as $$
  insert into asset_library.asset_embeddings (asset_id, embedding, model, content_hash, embedded_at)
  values (
    p_asset_id,
    p_embedding::extensions.vector(1536),
    p_model,
    p_content_hash,
    now()
  )
  on conflict (asset_id) do update
    set embedding = excluded.embedding,
        model = excluded.model,
        content_hash = excluded.content_hash,
        embedded_at = now();
$$;

create function asset_library.match_asset_embeddings(
  p_query text,
  p_model text,
  p_limit int
) returns table (asset_id uuid, similarity float8)
language sql
stable
security definer
set search_path = ''
as $$
  select e.asset_id,
         (1 - (e.embedding operator(extensions.<=>) (p_query::extensions.vector(1536))))::float8 as similarity
    from asset_library.asset_embeddings e
   where e.model = p_model
   order by e.embedding operator(extensions.<=>) (p_query::extensions.vector(1536))
   limit least(greatest(coalesce(p_limit, 0), 0), 500);
$$;

create function asset_library.similar_asset_embeddings(
  p_asset_id uuid,
  p_limit int
) returns table (asset_id uuid, similarity float8)
language sql
stable
security definer
set search_path = ''
as $$
  select e.asset_id,
         (1 - (e.embedding operator(extensions.<=>) src.embedding))::float8 as similarity
    from asset_library.asset_embeddings src
    join asset_library.asset_embeddings e
      on e.asset_id <> src.asset_id
     and e.model = src.model
   where src.asset_id = p_asset_id
   order by e.embedding operator(extensions.<=>) src.embedding
   limit least(greatest(coalesce(p_limit, 0), 0), 500);
$$;

revoke all on function asset_library.upsert_asset_embedding(uuid, text, text, text) from public, anon, authenticated;
revoke all on function asset_library.match_asset_embeddings(text, text, int) from public, anon, authenticated;
revoke all on function asset_library.similar_asset_embeddings(uuid, int) from public, anon, authenticated;

grant execute on function asset_library.upsert_asset_embedding(uuid, text, text, text) to asset_library_app;
grant execute on function asset_library.match_asset_embeddings(text, text, int) to asset_library_app;
grant execute on function asset_library.similar_asset_embeddings(uuid, int) to asset_library_app;

-- ---------------------------------------------------------------------------
-- Grants + RLS (asset_library_app only)
-- ---------------------------------------------------------------------------

alter table asset_library.asset_ai_analysis enable row level security;
alter table asset_library.asset_phi_reviews enable row level security;
alter table asset_library.asset_embeddings enable row level security;
alter table asset_library.ai_runs enable row level security;
alter table asset_library.ai_gateway_status enable row level security;

grant select, insert, update on asset_library.asset_ai_analysis to asset_library_app;
revoke delete, truncate on asset_library.asset_ai_analysis from asset_library_app;

grant select, insert on asset_library.asset_phi_reviews to asset_library_app;
revoke update, delete, truncate on asset_library.asset_phi_reviews from asset_library_app;

grant select (asset_id, model, content_hash, embedded_at) on asset_library.asset_embeddings to asset_library_app;
revoke insert, update, delete, truncate on asset_library.asset_embeddings from asset_library_app;

grant select, insert, update on asset_library.ai_runs to asset_library_app;
revoke delete, truncate on asset_library.ai_runs from asset_library_app;

grant select, update on asset_library.ai_gateway_status to asset_library_app;
revoke insert, delete, truncate on asset_library.ai_gateway_status from asset_library_app;

revoke all on asset_library.asset_ai_analysis from anon, authenticated, public;
revoke all on asset_library.asset_phi_reviews from anon, authenticated, public;
revoke all on asset_library.asset_embeddings from anon, authenticated, public;
revoke all on asset_library.ai_runs from anon, authenticated, public;
revoke all on asset_library.ai_gateway_status from anon, authenticated, public;

create policy asset_library_app_select on asset_library.asset_ai_analysis
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_ai_analysis
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.asset_ai_analysis
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.asset_phi_reviews
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.asset_phi_reviews
  for insert to asset_library_app with check (true);

create policy asset_library_app_select on asset_library.asset_embeddings
  for select to asset_library_app using (true);

create policy asset_library_app_select on asset_library.ai_runs
  for select to asset_library_app using (true);
create policy asset_library_app_insert on asset_library.ai_runs
  for insert to asset_library_app with check (true);
create policy asset_library_app_update on asset_library.ai_runs
  for update to asset_library_app using (true) with check (true);

create policy asset_library_app_select on asset_library.ai_gateway_status
  for select to asset_library_app using (true);
create policy asset_library_app_update on asset_library.ai_gateway_status
  for update to asset_library_app using (true) with check (true);

insert into asset_library.app_settings (key, value) values
  ('smart_search_enabled', 'true'::jsonb),
  ('ocr_phi_enabled', 'true'::jsonb),
  ('similar_assets_enabled', 'true'::jsonb),
  ('ai_require_zdr', 'true'::jsonb),
  ('ai_skip_core_variants', 'true'::jsonb),
  ('ai_vision_model', '"openai/gpt-5.4-mini"'::jsonb),
  ('ai_embedding_model', '"openai/text-embedding-3-small"'::jsonb)
on conflict (key) do nothing;
