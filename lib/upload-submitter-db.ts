import "server-only";
import { db } from "./db";
import { isUuid, type AssetStatus } from "./assets";
import { enforceAssetExpiry } from "./asset-expiry";
import { enforceReleaseRestrictions } from "./photo-releases";
import { isMissingRelation } from "./pg-errors";
import { hashShareIp } from "./share-access";
import { isUploadGalleryAssetEligible, isUploadSubmitterKey, uploadSubmitterHashInput } from "./upload-submitter";

/** Keyed sha256 of the submitter key, with the same server secret as share-link IP hashes. */
export function hashUploadSubmitter(key: string | null | undefined): string | null {
  if (!isUploadSubmitterKey(key)) return null;
  return hashShareIp(uploadSubmitterHashInput(key));
}

/** Tags files just created through an upload link with the visitor's submitter hash. */
export async function recordUploadSubmitter(assetIds: string[], linkId: string, hash: string | null): Promise<void> {
  const ids = assetIds.filter((id) => isUuid(id));
  if (!hash || ids.length === 0 || !isUuid(linkId)) return;
  try {
    await db().query(
      `update asset_library.assets
          set upload_submitter_hash = $3
        where id = any($1::uuid[])
          and upload_link_id = $2::uuid
          and upload_submitter_hash is null`,
      [ids, linkId, hash],
    );
  } catch (error) {
    // Column not migrated yet: uploads keep working; the page just lists nothing to resubmit.
    if (!isMissingRelation(error)) throw error;
  }
}

export type UploadLinkPageAsset = {
  id: string;
  filename: string;
  cloudinary_url: string;
  mime_type: string;
  status: AssetStatus;
  rejection_reason: string | null;
  rejected_at: string | null;
  purged_at: string | null;
  expired_at: string | null;
  restriction_reason: string | null;
};

const PAGE_COLUMNS = `a.id::text as id, a.filename, a.cloudinary_url, a.mime_type, a.status::text as status,
            a.rejection_reason, a.rejected_at::text as rejected_at,
            (to_jsonb(a)->>'purged_at') as purged_at,
            a.expired_at::text as expired_at, a.restriction_reason`;

/** Rejected files on this link that this browser sent. No hash, no list. */
export async function listOwnRejectedUploads(linkId: string, hash: string | null): Promise<UploadLinkPageAsset[]> {
  if (!hash || !isUuid(linkId)) return [];
  try {
    const { rows } = await db().query<UploadLinkPageAsset>(
      `select ${PAGE_COLUMNS}
         from asset_library.assets a
        where a.upload_link_id = $1::uuid
          and a.upload_submitter_hash = $2
          and a.status = 'rejected'
        order by a.created_at desc, a.id
        limit 200`,
      [linkId, hash],
    );
    return rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return [];
  }
}

/** Shared gallery on an upload link: approved, unrestricted, unexpired files only. */
export async function listUploadLinkGallery(linkId: string): Promise<UploadLinkPageAsset[]> {
  if (!isUuid(linkId)) return [];
  const sql = `select ${PAGE_COLUMNS}
         from asset_library.assets a
        where a.upload_link_id = $1::uuid
          and a.status = 'approved'
          and a.expired_at is null
        order by a.created_at desc, a.id
        limit 500`;
  const first = await db().query<UploadLinkPageAsset>(sql, [linkId]);
  const ids = first.rows.map((row) => row.id);
  if (ids.length === 0) return [];
  // Photo-release and expiry checks may restrict some of these; read again after they run.
  const [releases, expiry] = await Promise.all([
    enforceReleaseRestrictions({ assetIds: ids }),
    enforceAssetExpiry({ assetIds: ids }),
  ]);
  const rows =
    releases.restricted.length > 0 || expiry.expired.length > 0
      ? (await db().query<UploadLinkPageAsset>(sql, [linkId])).rows
      : first.rows;
  return rows.filter(isUploadGalleryAssetEligible);
}

/**
 * A resubmit through an outside upload link must come from the browser that sent the file.
 * Before the column exists (migration not applied) this allows the resubmit, as before.
 */
export async function submitterOwnsUpload(assetId: string, linkId: string, hash: string | null): Promise<boolean> {
  if (!hash || !isUuid(assetId) || !isUuid(linkId)) return false;
  try {
    const { rows } = await db().query<{ ok: boolean }>(
      `select (a.upload_submitter_hash = $3) as ok
         from asset_library.assets a
        where a.id = $1::uuid and a.upload_link_id = $2::uuid`,
      [assetId, linkId, hash],
    );
    return rows[0]?.ok === true;
  } catch (error) {
    if (isMissingRelation(error)) return true;
    throw error;
  }
}
