/** One primary download, plus any extra presets for the options menu. */

export type ShareDownload = { name: string; href: string; group?: string | null; detail?: string | null };

export function shareDownloadActions(downloads: readonly ShareDownload[]): {
  primary: ShareDownload | null;
  extras: ShareDownload[];
} {
  if (downloads.length === 0) return { primary: null, extras: [] };
  const [primary, ...extras] = downloads;
  return { primary, extras };
}

/**
 * Gallery links (`/c/[token]`) and their ZIP carry approved files only. Pending, rejected,
 * restricted (including photo-release and expiry restrictions), and archived files never leave,
 * and neither does a file whose expiry date has passed.
 */
export function isGalleryShareAssetEligible(asset: { status: string; expired_at?: string | null }): boolean {
  return asset.status === "approved" && !asset.expired_at;
}
