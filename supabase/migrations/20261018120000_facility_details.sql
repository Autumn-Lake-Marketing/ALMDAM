-- Facility details for the Core brand template generator (letterhead, email
-- signature, name tag). One row per facility: the name we print, its mailing
-- address, website, phones, and the Core facility kit its logos come from.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Schema: asset_library
-- Role: asset_library_app
-- Apply out-of-band after merge (Director), after
-- 20261017120000_ai_tool_switches.sql. Do not apply from the agent.
-- Idempotent: the table and policies are created only when missing, and the
-- seed skips rows that already exist.
--
-- Seed: addresses and websites were read from the 65 facility letterhead PDFs
-- (Brand Refresh). They are placeholders until an admin checks them
-- (needs_review stays true). Phones and fax are left blank: no file has them.
-- Alice Manor has no letterhead of its own (its folder holds Arlington West's
-- file), so its address is blank and flagged.

create table if not exists asset_library.facility_details (
  id               uuid        primary key default gen_random_uuid(),
  facility_id      uuid        references asset_library.facilities (id) on delete set null,
  core_kit_id      uuid        references asset_library.core_kits (id) on delete set null,
  display_name     text        not null check (display_name = btrim(display_name) and char_length(display_name) between 1 and 120),
  street           text        check (street is null or (street = btrim(street) and char_length(street) between 1 and 200)),
  city             text        check (city is null or (city = btrim(city) and char_length(city) between 1 and 100)),
  state            text        check (state is null or state ~ '^[A-Z]{2}$'),
  zip              text        check (zip is null or zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  website          text        check (website is null or (website = btrim(website) and char_length(website) between 1 and 200)),
  main_phone       text        check (main_phone is null or (main_phone = btrim(main_phone) and char_length(main_phone) between 1 and 40)),
  fax              text        check (fax is null or (fax = btrim(fax) and char_length(fax) between 1 and 40)),
  notes            text        check (notes is null or char_length(notes) <= 2000),
  needs_review     boolean     not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  updated_by_email text
);

comment on table asset_library.facility_details is
  'Printed facility details for Core brand templates. Admins edit them on /admin/facilities.';
comment on column asset_library.facility_details.facility_id is
  'The facilities row (tags and filters). Null when the name does not match one yet.';
comment on column asset_library.facility_details.core_kit_id is
  'The Core facility kit (Facility · <name>) the template logos come from. Null until linked.';
comment on column asset_library.facility_details.display_name is
  'Name shown in the template picker and file names. The printed facility name is part of the logo art.';
comment on column asset_library.facility_details.needs_review is
  'True until an admin has checked the details. Seeded rows are placeholders read from the letterheads.';

create unique index if not exists facility_details_display_name_key
  on asset_library.facility_details (lower(display_name));

create unique index if not exists facility_details_facility_id_key
  on asset_library.facility_details (facility_id)
  where facility_id is not null;

create index if not exists facility_details_core_kit_id_idx
  on asset_library.facility_details (core_kit_id);

drop trigger if exists facility_details_set_updated_at on asset_library.facility_details;
create trigger facility_details_set_updated_at
  before update on asset_library.facility_details
  for each row execute function asset_library.set_updated_at();

alter table asset_library.facility_details enable row level security;

revoke all on asset_library.facility_details from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on asset_library.facility_details from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on asset_library.facility_details from authenticated;
  end if;
end $$;

grant select, insert, update on asset_library.facility_details to asset_library_app;
revoke delete, truncate on asset_library.facility_details from asset_library_app;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'asset_library' and tablename = 'facility_details' and policyname = 'asset_library_app_select'
  ) then
    create policy asset_library_app_select on asset_library.facility_details
      for select to asset_library_app using (true);
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'asset_library' and tablename = 'facility_details' and policyname = 'asset_library_app_insert'
  ) then
    create policy asset_library_app_insert on asset_library.facility_details
      for insert to asset_library_app with check (true);
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'asset_library' and tablename = 'facility_details' and policyname = 'asset_library_app_update'
  ) then
    create policy asset_library_app_update on asset_library.facility_details
      for update to asset_library_app using (true) with check (true);
  end if;
end $$;

-- Letters and digits only, lower case: "Facility · Bucks Hill" and "BucksHill" match.
create or replace function asset_library.facility_match_key(value text)
returns text
language sql
immutable
as $$
  select regexp_replace(
           lower(regexp_replace(coalesce(value, ''), '^[[:space:]]*facility[[:space:]]*·[[:space:]]*', '', 'i')),
           '[^a-z0-9]+', '', 'g')
$$;

revoke all on function asset_library.facility_match_key(text) from public;

with seed (display_name, facility_name, kit_aliases, street, city, state, zip, website, notes) as (
  values
  ('Advanced Rehab', 'Advanced Rehab', array['Advanced Rehab at Autumn Lake']::text[], '515 Brightfield Road', 'Lutherville', 'MD', '21093', 'www.advancedrehabautumnlake.com', null),
  ('Alice Manor', 'Alice Manor', '{}'::text[], null, null, null, null, null, 'No Alice Manor letterhead was found: its folder holds Arlington West''s file. Add the address and website.'),
  ('Arcola', 'Arcola', '{}'::text[], '901 Arcola Avenue', 'Silver Spring', 'MD', '20902', 'www.autumnlakearcola.com', null),
  ('Arlington West', 'Arlington West', '{}'::text[], '3939 Penhurst Avenue', 'Baltimore', 'MD', '21215', 'www.autumnlakearlingtonwest.com', null),
  ('Ballenger Creek', 'Ballenger Creek', '{}'::text[], '347 Ballenger Center Drive', 'Frederick', 'MD', '21703', 'www.autumnlakeballengercreek.com', null),
  ('Baltimore Washington', 'Baltimore Washington', '{}'::text[], '313 Hospital Drive', 'Glen Burnie', 'MD', '21061', 'www.autumnlakebaltimorewashington.com', null),
  ('Beloit', 'Beloit', '{}'::text[], '2121 Pioneer Dr', 'Beloit', 'WI', '53511', 'www.autumnlakebeloit.com', null),
  ('Berkeley Heights', 'Berkeley Heights', '{}'::text[], '35 Cottage Street', 'Berkeley Heights', 'NJ', '07922', 'www.autumnlakeberkeleyheights.com', null),
  ('Birch Manor', 'Birch Manor', '{}'::text[], '7309 Second Avenue', 'Sykesville', 'MD', '21784', 'www.autumnlakebirchmanor.com', null),
  ('Braddock Heights', 'Braddock Heights', '{}'::text[], '6012 Jefferson Blvd', 'Frederick', 'MD', '21703', 'www.autumnlakebraddockheights.com', null),
  ('Bradford Oaks', 'Bradford Oaks', array['Brandford Oaks']::text[], '7520 Surratts Road', 'Clinton', 'MD', '20735', 'www.autumnlakebradfordoaks.com', null),
  ('Bridgepark', 'Bridgepark', '{}'::text[], '4017 Liberty Heights Ave', 'Baltimore', 'MD', '21207', 'www.autumnlakebridgepark.com', null),
  ('Bucks Hill', 'Bucks Hill', array['Buckhill']::text[], '2817 N. Main Street', 'Waterbury', 'CT', '06704', 'www.autumnlakebuckshill.com', null),
  ('Calvert Manor', 'Calvert Manor', '{}'::text[], '1881 Telegraph Road', 'Rising Sun', 'MD', '21911', 'www.autumnlakecalvertmanor.com', null),
  ('Catonsville', 'Catonsville', '{}'::text[], '16 Fusting Avenue', 'Catonsville', 'MD', '21228', 'www.autumnlakecatonsville.com', null),
  ('Cherry Hill', 'Cherry Hill', '{}'::text[], '3025 Chapel Ave W', 'Cherry Hill', 'NJ', '08002', 'www.autumnlakecherryhill.com', null),
  ('Cherry Lane', 'Cherry Lane', '{}'::text[], '9001 Cherry Lane', 'Laurel', 'MD', '20708', 'www.autumnlakecherrylane.com', null),
  ('Chesapeake Woods', 'Chesapeake Woods', '{}'::text[], '525 Glenburn Avenue', 'Cambridge', 'MD', '21613', 'www.autumnlakechesapeakewoods.com', null),
  ('Chevy Chase', 'Chevy Chase', '{}'::text[], '8700 Jones Mill Road', 'Chevy Chase', 'MD', '20815', 'www.autumnlakechevychase.com', null),
  ('Crofton', 'Crofton', '{}'::text[], '2131 Davidsonville Road', 'Crofton', 'MD', '21114', 'www.autumnlakecrofton.com', null),
  ('Cromwell', 'Cromwell', '{}'::text[], '385 Main Street', 'Cromwell', 'CT', '06416', 'www.autumnlakecromwell.com', null),
  ('Crystal Springs', 'Crystal Springs', '{}'::text[], '200 Whitman Street', 'Elkins', 'WV', '26241', 'www.autumnlakecrystalsprings.com', null),
  ('Glade Valley', 'Glade Valley', '{}'::text[], '56 West Frederick Street', 'Walkersville', 'MD', '21793', 'www.autumnlakegladevalley.com', null),
  ('Glen Burnie', 'Glen Burnie', '{}'::text[], '7355 Furnace Branch Road East', 'Glen Burnie', 'MD', '21060', 'www.autumnlakeglenburnie.com', null),
  ('Glen Hill', 'Glen Hill', '{}'::text[], '1 Glen Hill Rd', 'Danbury', 'CT', '06811', 'www.autumnlakeglenhill.com', null),
  ('Greenfield', 'Greenfield', '{}'::text[], '5790 South 27th Street', 'Milwaukee', 'WI', '53221', 'www.autumnlakegreenfield.com', 'The Suites at Greenfield letterhead uses the same address and website.'),
  ('Homewood', 'Homewood', '{}'::text[], '6000 Bellona Avenue', 'Baltimore', 'MD', '21212', 'www.autumnlakehomewood.com', null),
  ('King David', 'King David Nursing and Rehabilitation Center', array['King David Nursing and Rehabilitation Center','King David Rehab']::text[], '4204 Old Milford Mill Road', 'Pikesville', 'MD', '21208', 'www.kingdavidrehab.com', null),
  ('Linwood', 'Linwood', '{}'::text[], '201 New Road', 'Linwood', 'NJ', '08221', 'www.autumnlakelinwood.com', null),
  ('Loch Raven', 'Loch Raven', '{}'::text[], '8720 Emge Road', 'Baltimore', 'MD', '21234', 'www.autumnlakelochraven.com', null),
  ('Long Green', 'Long Green', '{}'::text[], '115 East Melrose Avenue', 'Baltimore', 'MD', '21212', 'www.autumnlakelonggreen.com', null),
  ('Long View', 'Long View', array['Longview']::text[], '3332 Main Street', 'Manchester', 'MD', '21102', 'www.autumnlakelongview.com', null),
  ('Madison', 'Madison', '{}'::text[], '34 Wildwood Ave', 'Madison', 'CT', '06443', 'www.autumnlakemadison.com', null),
  ('Memorial Bridge', 'Memorial Bridge', '{}'::text[], '201 5th Ave', 'Carneys Point', 'NJ', '08069', 'www.autumnlakememorialbridge.com', null),
  ('Nella''s', 'Nella''s', array['Nellas']::text[], '399 Ferguson Road', 'Elkins', 'WV', '26241', 'www.nellasautumnlake.com', null),
  ('New Britain', 'New Britain', '{}'::text[], '400 Brittany Farms Road', 'New Britain', 'CT', '06053', 'www.autumnlakenewbritain.com', null),
  ('Norwalk', 'Norwalk', '{}'::text[], '34 Midrocks Drive', 'Norwalk', 'CT', '06851', 'www.autumnlakenorwalk.com', null),
  ('Oak Manor', 'Oak Manor', '{}'::text[], '3415 Greencastle Road', 'Burtonsville', 'MD', '20866', 'www.autumnlakeoakmanor.com', null),
  ('Oakview', 'Oakview', array['Oak View']::text[], '2700 Barker Street', 'Silver Spring', 'MD', '20910', 'www.autumnlakeoakview.com', null),
  ('Oceanview', 'Oceanview', '{}'::text[], '2721 Route 9', 'Oceanview', 'NJ', '08230', 'www.autumnlakeoceanview.com', 'Same address and website as The Resort at Oceanview on the letterheads.'),
  ('Old Bridge', 'Old Bridge', '{}'::text[], '111 Route 516', 'Old Bridge', 'NJ', '08857', 'www.autumnlakeoldbridge.com', null),
  ('Overlea', 'Overlea', '{}'::text[], '6116 Belair Road', 'Baltimore', 'MD', '21206', 'www.autumnlakeoverlea.com', null),
  ('Parkville', 'Parkville', '{}'::text[], '8710 Emge Road', 'Baltimore', 'MD', '21234', 'www.autumnlakeparkville.com', null),
  ('Patuxent River', 'Patuxent River', '{}'::text[], '14200 Laurel Park Drive', 'Laurel', 'MD', '20707', 'www.autumnlakepatuxentriver.com', null),
  ('Perring Parkway', 'Perring Parkway', '{}'::text[], '1801 Wentworth Road', 'Baltimore', 'MD', '21234', 'www.autumnlakeperringparkway.com', null),
  ('Pikesville', 'Pikesville', '{}'::text[], '7 Sudbrook Lane', 'Pikesville', 'MD', '21208', 'www.autumnlakepikesville.com', null),
  ('Post-Acute Care Center', 'Post-Acute Care Center', array['Post Acute','Post Acute Care']::text[], '5009 Frankford Avenue', 'Baltimore', 'MD', '21206', 'www.autumnlakepostacute.com', null),
  ('Riverview', 'Riverview', '{}'::text[], '1 Eastern Blvd', 'Essex', 'MD', '21221', 'www.autumnlakeriverview.com', null),
  ('Ruxton', 'Ruxton', '{}'::text[], '7001 Charles Street', 'Towson', 'MD', '21204', 'www.autumnlakeruxton.com', null),
  ('Salem County', 'Salem County', '{}'::text[], '438 Salem-Woodstown Road (Rt 45)', 'Salem', 'NJ', '08079', 'www.autumnlakesalemcounty.com', null),
  ('Scotch Plains', 'Scotch Plains', '{}'::text[], '1610 Raritan Rd', 'Scotch Plains', 'NJ', '07076', 'autumnlakescotchplains.com', 'The letterhead prints the website as https://autumnlakescotchplains.com/.'),
  ('Southgate', 'Southgate', '{}'::text[], '449 S. Pennsville-Auburn Road', 'Carneys Point', 'NJ', '08069', 'www.autumnlakesouthgate.com', null),
  ('Spa Creek', 'Spa Creek', '{}'::text[], '35 Milkshake Lane', 'Annapolis', 'MD', '21403', 'www.autumnlakespacreek.com', null),
  ('Summit Park', 'Summit Park', '{}'::text[], '1502 Frederick Road', 'Catonsville', 'MD', '21228', 'www.autumnlakesummitpark.com', null),
  ('The Residence at Glen Hill', 'The Residence at Glen Hill', array['Residence at Glen Hill']::text[], '3 Glen Hill Rd', 'Danbury', 'CT', '06811', 'www.theresidenceatglenhill.com', null),
  ('The Resort at Oceanview', 'The Resort at Oceanview', array['Resort at Oceanview']::text[], '2721 Route 9', 'Oceanview', 'NJ', '08230', 'www.autumnlakeoceanview.com', 'Same address and website as Oceanview on the letterheads.'),
  ('The Subacute', 'The Subacute', array['Subacute']::text[], '113 NJ-73', 'Voorhees Township', 'NJ', '08043', 'www.subacuteautumnlake.com', null),
  ('The Suites at Beloit', 'The Suites at Beloit', array['Suites at Beloit']::text[], '2122 Pioneer Dr', 'Beloit', 'WI', '53511', 'www.autumnlakebeloit.com', 'Website is the same as Beloit on the letterhead.'),
  ('The Suites at Greenfield', 'The Suites at Greenfield Assisted Living', array['Suites at Greenfield','The Suites at Greenfield Assisted Living']::text[], '5790 South 27th Street', 'Milwaukee', 'WI', '53221', 'www.autumnlakegreenfield.com', 'Same address and website as Greenfield on the letterheads.'),
  ('The Willows', 'The Willows', array['Willows']::text[], '225 Amity Rd', 'Woodbridge', 'CT', '06525', 'www.autumnlakethewillows.com', null),
  ('Union', 'Union', '{}'::text[], '234 Chestnut St', 'Union', 'NJ', '07083', 'autumnlakeunion.com', 'The letterhead prints the website as https://autumnlakeunion.com/.'),
  ('Vineland', 'Vineland', '{}'::text[], '1640 South Lincoln Ave', 'Vineland', 'NJ', '08360', 'www.autumnlakevineland.com', null),
  ('Voorhees', 'Voorhees', '{}'::text[], '1086 Dumont Cir', 'Voorhees Township', 'NJ', '08043', 'www.autumnlakevoorhees.com', null),
  ('Waugh Chapel', 'Waugh Chapel', '{}'::text[], '1221 Waugh Chapel Road', 'Gambrills', 'MD', '21054', 'www.autumnlakewaughchapel.com', null),
  ('West Hartford', 'West Hartford', '{}'::text[], '1 Emily Way', 'West Hartford', 'CT', '06107', 'www.autumnlakewesthartford.com', null),
  ('Windsor', 'Windsor', '{}'::text[], '581 Poquonock Ave', 'Windsor', 'CT', '06095', 'www.autumnlakewindsor.com', null)
),
kits as (
  select k.id, asset_library.facility_match_key(k.name) as key
    from asset_library.core_kits k
   where btrim(k.name) ~* '^facility[[:space:]]*·'
),
matched as (
  select s.*,
         (select f.id from asset_library.facilities f where lower(f.name) = lower(s.facility_name)) as facility_id,
         (select case when count(distinct kits.id) = 1 then min(kits.id::text)::uuid end
            from kits
           where kits.key = any (
             select asset_library.facility_match_key(candidate)
               from unnest(array[s.display_name, s.facility_name] || s.kit_aliases) as candidate
           )) as core_kit_id
    from seed s
)
insert into asset_library.facility_details
  (facility_id, core_kit_id, display_name, street, city, state, zip, website, notes, needs_review)
select m.facility_id, m.core_kit_id, m.display_name, m.street, m.city, m.state, m.zip, m.website,
       case
         when m.street is null then m.notes
         else coalesce(m.notes || ' ', '') || 'Read from the letterhead PDF; check before use. Phone and fax are not on file.'
       end,
       true
  from matched m
 where not exists (
         select 1 from asset_library.facility_details d
          where lower(d.display_name) = lower(m.display_name)
             or (m.facility_id is not null and d.facility_id = m.facility_id)
       )
on conflict do nothing;

-- Every other facility (no letterhead found) gets a blank, flagged row so the
-- picker lists it and an admin can fill it in. Corporate is the parent brand,
-- not a facility.
insert into asset_library.facility_details (facility_id, core_kit_id, display_name, notes, needs_review)
select f.id,
       (select case when count(distinct k.id) = 1 then min(k.id::text)::uuid end
          from asset_library.core_kits k
         where btrim(k.name) ~* '^facility[[:space:]]*·'
           and asset_library.facility_match_key(k.name) = asset_library.facility_match_key(f.name)),
       f.name,
       'No letterhead was found for this facility. Add the address and website.',
       true
  from asset_library.facilities f
 where lower(f.name) <> 'corporate'
   and not exists (
         select 1 from asset_library.facility_details d
          where d.facility_id = f.id or lower(d.display_name) = lower(f.name)
       )
on conflict do nothing;
