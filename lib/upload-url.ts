/**
 * Checks the Cloudinary URL a browser reports after a direct upload (F-06). The server
 * fetches this URL to hash the bytes, so it must be our own cloud's plain upload URL for the
 * public id the server signed, never an arbitrary host.
 */

/** `asset-library/<facility slug or unassigned>/<uuid>`, as minted by POST /api/upload/sign. */
const SIGNED_PUBLIC_ID_RE =
  /^asset-library\/[a-z0-9]+(?:-[a-z0-9]+)*\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const UPLOAD_URL_ERROR = "The upload could not be confirmed. Try again.";
export const UPLOAD_TYPE_ERROR = "The file type does not match what was uploaded.";

export type UploadResourceType = "image" | "video" | "raw";

export function isSignedUploadPublicId(publicId: string): boolean {
  return SIGNED_PUBLIC_ID_RE.test(publicId);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Accepts only `https://res.cloudinary.com/<cloudName>/<image|video|raw>/upload/[v123/]<publicId>[.ext]`
 * with no transformation, query, credentials, or port.
 */
export function checkUploadedFileUrl(input: {
  url: string;
  publicId: string;
  cloudName: string;
}): { ok: true; resourceType: UploadResourceType } | { ok: false; error: string } {
  const cloudName = input.cloudName.trim();
  if (!cloudName || !isSignedUploadPublicId(input.publicId)) return { ok: false, error: UPLOAD_URL_ERROR };
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return { ok: false, error: UPLOAD_URL_ERROR };
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "res.cloudinary.com" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return { ok: false, error: UPLOAD_URL_ERROR };
  }
  const path = new RegExp(
    `^/${escapeRegExp(cloudName)}/(image|video|raw)/upload/(?:v\\d+/)?${escapeRegExp(input.publicId)}(?:\\.[a-z0-9]{1,10})?$`,
    "i",
  ).exec(parsed.pathname);
  if (!path) return { ok: false, error: UPLOAD_URL_ERROR };
  return { ok: true, resourceType: path[1].toLowerCase() as UploadResourceType };
}

/**
 * The declared type must fit how Cloudinary stored the file, so a type allow-list on an outside
 * upload link can't be passed by naming a different type. Videos are `video/*` or `audio/*`;
 * images are never `video/*` or `audio/*`; raw files are never `image/*` or `video/*`.
 */
export function mimeFitsResourceType(mime: string, resourceType: UploadResourceType): boolean {
  const lower = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  const av = lower.startsWith("video/") || lower.startsWith("audio/");
  if (resourceType === "video") return av;
  if (resourceType === "image") return !av;
  return !lower.startsWith("image/") && !lower.startsWith("video/");
}
