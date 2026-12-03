/**
 * Client-safe. Whether a Library card offers Download, which the file page's loading view repeats.
 * `guest_download` is set by the server only on a file shared with a Guest with Full access
 * (lib/guest-share-rules.ts); it lets that one card download even though the Guest's role cannot.
 */
export function cardDownloadAllowed(
  asset: { status: string; restriction_reason?: string | null; guest_download?: boolean },
  canDownloadFiles: boolean,
  allowExpired: boolean,
): boolean {
  if (!(canDownloadFiles || asset.guest_download === true) || asset.status === "archived") return false;
  return asset.status !== "restricted" || (allowExpired && asset.restriction_reason === "asset_expired");
}
