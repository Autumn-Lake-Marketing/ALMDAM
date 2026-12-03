import "server-only";

import type { AppRole } from "./auth-rules";
import { pictureRoleFor, type Access } from "./access-grant-rules";
import { presentMediaForRole } from "./guest-preview";
import { buildMediaUrls, EMPTY_MEDIA, type WithMedia, type WithMediaCover } from "./media";
import { isVideoMime } from "./video-media-rules";
import { CLOUDINARY_MEDIA, type MediaDelivery } from "./media-delivery";
import { parsePurgedAt } from "./rejected-purge";
import { derivativeUrl, protectedPreviewUrl } from "./cloudinary";
import { pdfPageTransforms } from "./pdf-pages-rules";

export type { WithMedia, WithMediaCover };
export type { MediaDelivery };

type Presentable = {
  cloudinary_url: string;
  mime_type: string;
  id?: string;
  /** Set on a version row, whose `id` is the version's. */
  asset_id?: string;
  filename?: string | null;
  cloudinary_public_id?: string;
  status?: string | null;
  expired_at?: string | null;
  restriction_reason?: string | null;
  purged_at?: string | null;
};

/**
 * The one way a file's picture leaves the server: pick what this role may see
 * (clean, guest mark, or tiled mark), then attach display URLs from `media` (signed Cloudinary
 * URLs, or signed image-engine links for files in R2 when the engine is on; see
 * lib/media-delivery.ts). Pass `await mediaDelivery({ assetIds })`; without it every URL is
 * the old link format (not configured). `cloudinary_url` on the result is a finished URL too;
 * browsers must not add transforms to it. It is never a stored original link, except a video's
 * when no preview is ready yet (the same link as `media.original`, for playback).
 */
export function presentForClient<T extends Presentable>(
  role: AppRole,
  item: T,
  media: MediaDelivery = CLOUDINARY_MEDIA,
): WithMedia<T> {
  if (parsePurgedAt(item.purged_at)) {
    const shown = { ...item, cloudinary_url: "", cloudinary_public_id: "" };
    return { ...shown, media: EMPTY_MEDIA };
  }
  // A file kept only in storage gets a real preview from the engine when it can read it.
  const engineOnly = media.storageOnlySource(item);
  const base = engineOnly ? { ...item, cloudinary_url: engineOnly } : item;
  const shown = presentMediaForRole(role, base);
  const clean = shown.cloudinary_url === base.cloudinary_url;
  const ref = { assetId: item.asset_id ?? item.id, mime: item.mime_type };
  const sign = (url: string) => media.url(url, ref, { audience: { kind: "role", role } });
  const urls = buildMediaUrls({ url: shown.cloudinary_url, mime: shown.mime_type, filename: item.filename, clean }, sign);
  // A clean video's `cloudinary_url` is its player source (preview, else a playable original;
  // lib/media.ts videoPlayback); every other file's is its full-size preview.
  const cloudinaryUrl = engineOnly
    ? ""
    : clean && isVideoMime(shown.mime_type) && shown.cloudinary_url.includes("/upload/")
      ? urls.original
      : clean && shown.cloudinary_url.includes("/upload/")
        ? urls.full
        : sign(shown.cloudinary_url);
  return { ...shown, cloudinary_url: cloudinaryUrl, media: urls };
}

/**
 * presentForClient with this person's picture role for that one file (pictureRoleFor): a file they
 * were asked to review, or (Guests) a file shared with them, is shown as for the role it opens as.
 * Lists use this so a shared file looks the same in the Library, a collection, and on its page.
 */
export function presentForPerson<T extends Presentable>(access: Access, item: T, media: MediaDelivery = CLOUDINARY_MEDIA): WithMedia<T> {
  return presentForClient(pictureRoleFor(access, item.asset_id ?? item.id), item, media);
}

/** Same, for an optional cover, with this person's picture role for the cover file. */
export function presentCoverForPerson<T extends Presentable>(
  access: Access,
  cover: T | null | undefined,
  media: MediaDelivery = CLOUDINARY_MEDIA,
): WithMedia<T> | null {
  return cover ? presentForPerson(access, cover, media) : null;
}

/** A row with an optional `cover`, presented for this person. */
export function presentWithCoverForPerson<C extends Presentable, T extends { cover?: C | null }>(
  access: Access,
  row: T,
  media: MediaDelivery = CLOUDINARY_MEDIA,
): WithMediaCover<T> {
  return { ...row, cover: presentCoverForPerson(access, row.cover ?? null, media) } as WithMediaCover<T>;
}

/** Same, for an optional cover. */
export function presentCoverForClient<T extends Presentable>(
  role: AppRole,
  cover: T | null | undefined,
  media: MediaDelivery = CLOUDINARY_MEDIA,
): WithMedia<T> | null {
  return cover ? presentForClient(role, cover, media) : null;
}

/** A row with an optional `cover` (collection, Core kit), with the cover presented. */
export function presentWithCover<C extends Presentable, T extends { cover?: C | null }>(
  role: AppRole,
  row: T,
  media: MediaDelivery = CLOUDINARY_MEDIA,
): WithMediaCover<T> {
  return { ...row, cover: presentCoverForClient(role, row.cover ?? null, media) } as WithMediaCover<T>;
}

/** One page of a PDF on the file page: its preview and its zoom picture, finished and signed. */
export type PdfPageMedia = { page: number; detail: string; full: string };

/**
 * Every shown page of a PDF (Oct 27, 2026, item 10), with the same rule as the file's other
 * pictures (presentForClient): clean when this role sees the file clean, otherwise each page with
 * the protected watermark. [] for a deleted file or one with no picture.
 */
export function pdfPagesForClient<T extends Presentable>(
  role: AppRole,
  item: T,
  pages: readonly number[],
  media: MediaDelivery = CLOUDINARY_MEDIA,
): PdfPageMedia[] {
  if (parsePurgedAt(item.purged_at)) return [];
  const engineOnly = media.storageOnlySource(item);
  const base = engineOnly ? { ...item, cloudinary_url: engineOnly } : item;
  if (!base.cloudinary_url.includes("/upload/")) return [];
  const shown = presentMediaForRole(role, base);
  const clean = shown.cloudinary_url === base.cloudinary_url;
  const assetId = item.asset_id ?? item.id;
  const ref = { assetId, mime: item.mime_type };
  const sign = (url: string) => media.url(url, ref, { audience: { kind: "role", role } });
  return pages.map((page) => {
    if (clean) {
      const sizes = pdfPageTransforms(page);
      return {
        page,
        detail: sign(derivativeUrl(base.cloudinary_url, item.mime_type, sizes.detail, item.filename ?? undefined)),
        full: sign(derivativeUrl(base.cloudinary_url, item.mime_type, sizes.full, item.filename ?? undefined)),
      };
    }
    const marked = sign(protectedPreviewUrl(base.cloudinary_url, item.mime_type, { assetId, page }));
    return { page, detail: marked, full: marked };
  });
}
