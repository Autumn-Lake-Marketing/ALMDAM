-- Nested assets-only view_count check in set_updated_at.
-- The previous AND-chain referenced new.view_count in one expression, which
-- errors on core_kits / upload_links (no view_count) and blocked cover updates.
-- Already applied live for the Corporate cover backfill; CREATE OR REPLACE is
-- idempotent. No table changes.

create or replace function asset_library.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'assets' and tg_op = 'UPDATE' then
    if new.view_count is distinct from old.view_count
       and new.cloudinary_public_id is not distinct from old.cloudinary_public_id
       and new.cloudinary_url is not distinct from old.cloudinary_url
       and new.filename is not distinct from old.filename
       and new.mime_type is not distinct from old.mime_type
       and new.file_size_bytes is not distinct from old.file_size_bytes
       and new.status is not distinct from old.status
       and new.source is not distinct from old.source
       and new.uploaded_by is not distinct from old.uploaded_by
       and new.submitted_at is not distinct from old.submitted_at
       and new.approved_at is not distinct from old.approved_at
       and new.approved_by is not distinct from old.approved_by
       and new.current_version_id is not distinct from old.current_version_id
       and new.content_sha256 is not distinct from old.content_sha256
       and new.upload_link_id is not distinct from old.upload_link_id
    then
      new.updated_at = old.updated_at;
      return new;
    end if;
  end if;
  new.updated_at = now();
  return new;
end
$$;
