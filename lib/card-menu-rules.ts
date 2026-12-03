/**
 * Client-safe. The one 3-dot menu on a Library or collection card (batch 10-29b, items 7 and 8):
 * what it holds, in order. Download is the original only (Other sizes lives on the file page);
 * there is no "Open details" or full-screen entry, since clicking the card opens the file.
 */
import { cardDownloadAllowed } from "@/lib/card-download";

export type CardMenuItem =
  | "download"
  | "download_kit"
  | "add_to_collection"
  | "request_access"
  | "open_new_tab"
  | "copy_link";

export type CardMenuAsset = {
  status: string;
  restriction_reason?: string | null;
  expired_at?: string | null;
  core_kit_id?: string | null;
  guest_download?: boolean;
};

export function cardMenuItems(
  asset: CardMenuAsset,
  opts: { canDownloadFiles: boolean; allowExpired: boolean; canCollect: boolean; accessRequests: boolean },
): CardMenuItem[] {
  const items: CardMenuItem[] = [];
  if (cardDownloadAllowed(asset, opts.canDownloadFiles, opts.allowExpired)) {
    // A Branding kit file downloads from the kit builder (its colours and sizes are made there).
    items.push(asset.core_kit_id ? "download_kit" : "download");
  }
  if (
    opts.canCollect &&
    !(asset.restriction_reason === "asset_expired" && !opts.allowExpired) &&
    !(asset.status === "archived" && asset.expired_at)
  ) {
    items.push("add_to_collection");
  }
  if (
    opts.accessRequests &&
    (asset.status === "restricted" || asset.restriction_reason === "asset_expired" || Boolean(asset.expired_at))
  ) {
    items.push("request_access");
  }
  items.push("open_new_tab", "copy_link");
  return items;
}
