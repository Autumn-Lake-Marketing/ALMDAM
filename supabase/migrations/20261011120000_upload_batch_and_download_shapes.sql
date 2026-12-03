-- Upload batches, shaped download chains, and quieter screen-or-document PHI flags.
-- Additive and idempotent. The Director applies this by hand. Do not run it from the app.

alter table asset_library.assets
  add column if not exists upload_batch_id uuid;

comment on column asset_library.assets.upload_batch_id is
  'One id for every file created by a single upload, Dropbox import, outside link submission, or Core import run.';

create index if not exists assets_upload_batch_id_idx
  on asset_library.assets (upload_batch_id);

-- Pending rows that arrived together (same person, source, and link, gaps under 10 minutes) share a batch.
with ordered as (
  select
    id,
    created_at,
    coalesce(uploaded_by, '') as who,
    source,
    coalesce(upload_link_id::text, '') as link_id,
    case
      when lag(created_at) over (
        partition by coalesce(uploaded_by, ''), source, coalesce(upload_link_id::text, '')
        order by created_at, id
      ) is null
      or created_at - lag(created_at) over (
        partition by coalesce(uploaded_by, ''), source, coalesce(upload_link_id::text, '')
        order by created_at, id
      ) > interval '10 minutes'
      then 1
      else 0
    end as gap_start
  from asset_library.assets
  where status = 'pending'
    and upload_batch_id is null
),
marked as (
  select
    id,
    who,
    source,
    link_id,
    sum(gap_start) over (
      partition by who, source, link_id
      order by created_at, id
    ) as grp
  from ordered
),
batches as (
  select who, source, link_id, grp, gen_random_uuid() as batch_id
  from marked
  group by who, source, link_id, grp
)
update asset_library.assets a
   set upload_batch_id = b.batch_id
  from marked m
  join batches b
    on b.who = m.who
   and b.source = m.source
   and b.link_id = m.link_id
   and b.grp = m.grp
 where a.id = m.id
   and a.upload_batch_id is null;

-- Crop to the shape, then cap. c_lfill would not crop a file smaller than the box.
update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb'
 where slug = 'social-4-5'
   and transform = 'c_lfill,g_auto,w_1080,h_1350/f_jpg,q_auto/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_1:1/c_limit,w_1080,h_1080,f_jpg,q_auto/cs_srgb'
 where slug = 'social-square'
   and transform = 'c_lfill,g_auto,w_1080,h_1080/f_jpg,q_auto/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920,f_jpg,q_auto/cs_srgb'
 where slug = 'story-reel'
   and transform = 'c_lfill,g_auto,w_1080,h_1920/f_jpg,q_auto/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_16:9/c_limit,w_1200,h_675,f_jpg,q_auto/cs_srgb'
 where slug = 'x-post'
   and transform = 'c_lfill,g_auto,w_1200,h_675/f_jpg,q_auto/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_1200:630/c_limit,w_1200,h_630,f_jpg,q_auto/cs_srgb'
 where slug = 'link-linkedin'
   and transform = 'c_lfill,g_auto,w_1200,h_630/f_jpg,q_auto/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_16:9/c_limit,w_1920,h_1080,f_jpg,q_auto:good/cs_srgb'
 where slug = 'hd-16-9'
   and transform = 'c_lfill,g_auto,w_1920,h_1080/f_jpg,q_auto:good/cs_srgb';

update asset_library.download_presets
   set transform = 'c_fill,g_auto,ar_4:5/c_limit,w_1440,h_1800,f_jpg,q_auto'
 where slug = 'meta-ad-4-5'
   and transform = 'c_lfill,g_auto,w_1440,h_1800/f_jpg,q_auto';

-- A screen or document with no readable text is informational. Names and readable health text stay a review.
update asset_library.asset_ai_analysis
   set phi_severity = 'info'
 where phi_severity = 'review'
   and phi_flags <@ array['screen_or_document', 'identifiable_face']::text[]
   and 'screen_or_document' = any (phi_flags)
   and (
     coalesce(visible_text, '') = ''
     or exists (
       select 1
         from unnest(phi_reasons) as reason
        where reason ~* 'not legible|not readable|illegible|unreadable|cannot be read|can''t be read|no readable'
     )
   );
