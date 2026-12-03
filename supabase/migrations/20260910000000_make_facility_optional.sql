-- Make facility_id optional on assets so uploads and library rows can have
-- no facility. The FK is kept so rows that DO have a facility still point to a
-- valid facilities row; only the NOT NULL constraint is dropped.
--
-- Project: shared-internal-tools (ref <project-ref>)
-- Apply out-of-band:  psql $DATABASE_URL -f this_file.sql

alter table asset_library.assets
  alter column facility_id drop not null;

-- The existing btree index on (facility_id, created_at desc) already includes
-- NULL facility_id rows in Postgres (NULLs are stored in btree indexes), so no
-- index change is needed for the Unassigned filter.
comment on column asset_library.assets.facility_id is
  'Optional FK to facilities. NULL = not yet assigned / not applicable.';
