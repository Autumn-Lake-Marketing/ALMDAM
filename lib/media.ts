/**
 * Display URLs for one file, built and signed on the server. Browsers receive these finished
 * URLs and never add Cloudinary transformations themselves (F-01): a client-side edit would
 * break the signature.
 */

import {
  CLOUDINARY_CORE_THUMB,
  CLOUDINARY_DETAIL,
  CLOUDINARY_FULL,
  CLOUDINARY_GRID,
  CLOUDINARY_GRID_LARGE,
  CLOUDINARY_REVIEW,
  derivativeUrl,
} from "./cloudinary";
import { browserMayPlayVideo, isVideoMime, videoPreviewUrl } from "./video-media-rules";

export type MediaUrls = {
  /** Library / list thumbnail. */
  grid: string;
  /** The same thumbnail at 800 × 600, for large tiles (srcset; item 4). */
  gridLarge: string;
  /** Asset page preview, 1600 long edge. */
  detail: string;
  /** Lightbox, 2560 long edge. */
  full: string;
  /** Core cover: fit inside the box, no crop. */
  core: string;
  /** Review lightbox, 1200 long edge. */
  review: string;
  /**
   * Videos: what the player loads, from R2 (Cloudinary removal, part C): the 720p preview once the
   * video worker made it, else the stored original when a browser can usually play its type, else
   * "" (the file-type card). Other files: the full-size preview, never the stored original
   * (original downloads go through the download routes). Empty when this person may only see a
   * marked preview.
   */
  original: string;
};

export type WithMedia<T> = T & { media: MediaUrls };

/** Replace an optional `cover` with its presented form. */
export type WithMediaCover<T extends { cover?: unknown }> = Omit<T, "cover"> & {
  cover: WithMedia<NonNullable<T["cover"]>> | null;
};

export type MediaVariant = Exclude<keyof MediaUrls, "original">;

export const EMPTY_MEDIA: MediaUrls = { grid: "", gridLarge: "", detail: "", full: "", core: "", review: "", original: "" };

const VARIANT_TRANSFORMS: Record<MediaVariant, string> = {
  grid: CLOUDINARY_GRID,
  gridLarge: CLOUDINARY_GRID_LARGE,
  detail: CLOUDINARY_DETAIL,
  full: CLOUDINARY_FULL,
  core: CLOUDINARY_CORE_THUMB,
  review: CLOUDINARY_REVIEW,
};

/**
 * `url` is what this person may see: the stored file when `clean`, otherwise the marked
 * (guest or tiled) preview chain. Each variant adds its size transform, then `sign` runs.
 * Non-Cloudinary URLs (local brand files, blob previews) pass through unchanged.
 */
export function buildMediaUrls(
  input: { url: string; mime: string; filename?: string | null; clean: boolean },
  sign: (url: string) => string,
): MediaUrls {
  const url = input.url ?? "";
  if (!url) return EMPTY_MEDIA;
  const cloudinary = url.includes("/upload/");
  const variant = (key: MediaVariant) =>
    cloudinary ? sign(derivativeUrl(url, input.mime, VARIANT_TRANSFORMS[key], input.filename ?? undefined)) : url;
  return {
    grid: variant("grid"),
    gridLarge: variant("gridLarge"),
    detail: variant("detail"),
    full: variant("full"),
    core: variant("core"),
    review: variant("review"),
    original: !input.clean ? "" : !cloudinary ? url : isVideoMime(input.mime) ? videoPlayback(url, input.mime, sign) : variant("full"),
  };
}

/**
 * The player's source for a clean video: the preview when it is ready (`sign` answers "" until
 * then), else the original when a browser can usually play it, else "".
 */
export function videoPlayback(url: string, mime: string, sign: (url: string) => string): string {
  const preview = videoPreviewUrl(url);
  const fromPreview = preview ? sign(preview) : "";
  if (fromPreview) return fromPreview;
  return browserMayPlayVideo(mime) ? sign(url) : "";
}
