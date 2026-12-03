-- Review's "how many are waiting?" (the header badge, lib/review-count.ts) counts pending files,
-- and the Review list reads pending and sent-back files newest change first
-- (lib/review-intake.ts: status in ('pending','rejected') order by updated_at desc). Neither had
-- an index on status, so both read through the whole (mostly approved) library as it grows.
-- One upload or person on Review (`/review/[batch]`, `/review/person/[key]`) reads that group's
-- pending and sent-back files oldest first, which the second index also serves.
--
-- Additive and idempotent: two partial indexes, no row changes. Plain create index (not
-- concurrently) so it can run inside begin/commit; the partial indexes cover only files waiting
-- for review, so the build is short.
--
-- Verify after applying:
--   select indexname from pg_indexes where schemaname = 'asset_library'
--      and indexname in ('assets_pending_idx', 'assets_review_queue_updated_idx');   -- 2 rows

begin;

create index if not exists assets_pending_idx
  on asset_library.assets (id)
  where status = 'pending';

create index if not exists assets_review_queue_updated_idx
  on asset_library.assets (updated_at desc, id desc)
  where status in ('pending', 'rejected');

commit;
