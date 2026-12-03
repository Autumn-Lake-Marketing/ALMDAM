-- Bulk archive. Additive enum value only. The Director applies this by hand.
-- Archived assets leave the approved library. They are not Restricted.

alter type asset_library.asset_status add value if not exists 'archived';
