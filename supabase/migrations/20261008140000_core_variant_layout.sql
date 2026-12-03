-- Core brand pages: label each kit file with a layout, and record whether a
-- file really has a see-through background when we have measured it.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director). Do not apply from the agent.
-- Idempotent. The parser matches lib/core-layout.ts.

alter table asset_library.core_kit_variants
  add column if not exists layout text;

comment on column asset_library.core_kit_variants.layout is
  'Logo layout (Stacked, Horizontal, Digital, and the rest). Null until labelled. Other means the name did not match a layout.';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'core_kit_variants_layout_check'
       and conrelid = 'asset_library.core_kit_variants'::regclass
  ) then
    alter table asset_library.core_kit_variants
      add constraint core_kit_variants_layout_check
      check (
        layout is null
        or (layout = btrim(layout) and char_length(layout) between 1 and 64)
      );
  end if;
end $$;

alter table asset_library.assets
  add column if not exists has_alpha boolean;

comment on column asset_library.assets.has_alpha is
  'True when the file has a see-through background. Null means not measured; the app infers from the file type.';

create or replace function asset_library.core_parse_layout(filename text, kit_name text)
returns text
language plpgsql
immutable
as $$
declare
  raw text;
  t text;
begin
  raw := coalesce(filename, '') || ' ' || coalesce(kit_name, '');
  raw := regexp_replace(raw, '([a-z0-9])([A-Z])', '\1 \2', 'g');
  t := lower(raw);
  t := regexp_replace(t, '[^a-z0-9]+', ' ', 'g');
  t := replace(t, 'secondaryhorizontaltagline', 'secondary horizontal tagline');
  t := replace(t, 'secondarystackedtagline', 'secondary stacked tagline');
  t := replace(t, 'secondaryhorizontal', 'secondary horizontal');
  t := replace(t, 'secondarystacked', 'secondary stacked');
  t := replace(t, 'horizontaltagline', 'horizontal tagline');
  t := replace(t, 'stackedtagline', 'stacked tagline');
  t := replace(t, 'facebookcover', 'facebook cover');
  t := replace(t, 'facebookprofile', 'facebook profile');
  t := replace(t, 'fbcover', 'facebook cover');
  t := replace(t, 'fbprofile', 'facebook profile');
  t := replace(t, 'googleprofile', 'google profile');
  t := replace(t, 'gbpprofile', 'google profile');
  t := replace(t, 'gbpcover', 'google cover');
  t := regexp_replace(t, '\ygbp\y', 'google', 'g');
  t := regexp_replace(t, '\yfb\y', 'facebook', 'g');
  t := btrim(regexp_replace(t, '\s+', ' ', 'g'));

  if t ~ '\y(digital|facebook|google)\y' then return 'Digital'; end if;
  if t ~ '\ysecondary horizontal tagline\y' then return 'Secondary Horizontal Tagline'; end if;
  if t ~ '\ysecondary stacked tagline\y' then return 'Secondary Stacked Tagline'; end if;
  if t ~ '\ysecondary horizontal\y' then return 'Secondary Horizontal'; end if;
  if t ~ '\ysecondary stacked\y' then return 'Secondary Stacked'; end if;
  if t ~ '\ystacked tagline\y' then return 'Stacked Tagline'; end if;
  if t ~ '\yhorizontal tagline\y' then return 'Horizontal Tagline'; end if;
  if t ~ '\ystacked\y' then return 'Stacked'; end if;
  if t ~ '\yhorizontal\y' then return 'Horizontal'; end if;
  if t ~ '\yvertical\y' then return 'Vertical'; end if;
  if t ~ '\yicon\y' then return 'Icon'; end if;
  if t ~ '\yword ?mark\y' then return 'Wordmark'; end if;
  if t ~ '\ytagline\y' then return 'Tagline'; end if;
  return 'Other';
end;
$$;

create or replace function asset_library.core_layout_label(p_layout text, p_label text)
returns text
language plpgsql
immutable
as $$
declare
  clean text;
  next text;
begin
  clean := btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g'));
  if p_layout is null or btrim(p_layout) = '' or p_layout = 'Other' then
    if clean = '' then
      clean := 'variant';
    end if;
    return btrim(left(clean, 64));
  end if;
  if clean = '' then
    return btrim(left(p_layout, 64));
  end if;
  if lower(clean) = lower(p_layout)
     or lower(clean) like lower(p_layout) || ' %'
     or lower(clean) like lower(p_layout) || '·%'
     or lower(clean) like lower(p_layout) || ' ·%' then
    return btrim(left(clean, 64));
  end if;
  next := p_layout || ' · ' || clean;
  return btrim(left(next, 64));
end;
$$;

update asset_library.core_kit_variants v
   set layout = parsed.layout,
       label = parsed.label
  from (
    select v2.kit_id,
           v2.asset_id,
           asset_library.core_parse_layout(a.filename, k.name) as layout,
           asset_library.core_layout_label(
             asset_library.core_parse_layout(a.filename, k.name),
             v2.label
           ) as label
      from asset_library.core_kit_variants v2
      join asset_library.assets a on a.id = v2.asset_id
      join asset_library.core_kits k on k.id = v2.kit_id
  ) parsed
 where v.kit_id = parsed.kit_id
   and v.asset_id = parsed.asset_id
   and (v.layout is distinct from parsed.layout or v.label is distinct from parsed.label);

-- Windsor files were imported without a facility because the folder name did
-- not match a facilities row exactly. Link them only when one facilities row
-- matches a looser name. Zero or several matches: leave the files unassigned.
do $$
declare
  match_count int;
  facility uuid;
begin
  select count(*) into match_count
    from asset_library.facilities
   where name ilike '%windsor%';
  if match_count = 1 then
    select id into facility
      from asset_library.facilities
     where name ilike '%windsor%';
    insert into asset_library.asset_facilities (asset_id, facility_id)
    select distinct v.asset_id, facility
      from asset_library.core_kit_variants v
      join asset_library.core_kits k on k.id = v.kit_id
     where k.name ilike '%windsor%'
       and not exists (
         select 1
           from asset_library.asset_facilities af
          where af.asset_id = v.asset_id
       )
    on conflict (asset_id, facility_id) do nothing;
  end if;
end $$;

revoke all on function asset_library.core_parse_layout(text, text) from public;
revoke all on function asset_library.core_layout_label(text, text) from public;
