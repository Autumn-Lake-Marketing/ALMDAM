-- Review needs to replace an asset's descriptive tag set (delete join rows,
-- then insert the new set). DELETE is granted only on the join table — not
-- on assets, facilities, or the tag vocabulary.
--
-- Project: shared-internal-tools (ref <project-ref>)

grant delete on asset_library.asset_descriptive_tags to asset_library_app;

create policy asset_library_app_delete on asset_library.asset_descriptive_tags
  for delete to asset_library_app using (true);
