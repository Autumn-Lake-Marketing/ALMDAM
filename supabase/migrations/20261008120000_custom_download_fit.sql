-- One-off custom downloads and how a saved size is cut.
--
-- Apply out-of-band after merge (Director), after 20261007150000_download_sizes.sql.
-- Do not apply from the agent. Additive and idempotent.

alter table asset_library.user_download_sizes
  add column if not exists fit text;

comment on column asset_library.user_download_sizes.fit is
  'fill crops to the shape. limit fits the whole image. Null is treated as limit.';

alter table asset_library.user_download_sizes
  alter column fit set default 'limit';

update asset_library.user_download_sizes
   set fit = 'limit'
 where fit is null;

do $$ begin
  alter table asset_library.user_download_sizes
    add constraint user_download_sizes_fit_check
    check (fit is null or fit in ('fill', 'limit'));
exception when duplicate_object then null;
end $$;

alter table asset_library.download_events
  add column if not exists note text;

comment on column asset_library.download_events.note is
  'Short note for a one-off download, such as custom 1080x1350. Null for a named size.';

do $$ begin
  alter table asset_library.download_events
    add constraint download_events_note_check
    check (note is null or char_length(note) between 1 and 80);
exception when duplicate_object then null;
end $$;
