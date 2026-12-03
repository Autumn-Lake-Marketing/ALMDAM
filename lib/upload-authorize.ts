import "server-only";
import { NextResponse } from "next/server";
import { type SessionUser, requireCapability } from "./auth";
import { getResubmitTarget } from "./assets";
import { getFeatureFlag } from "./feature-flags";
import {
  ACCESS_REQUIRED,
  accessCookieName,
  cookieHeaderValue,
  readAccessSession,
} from "./link-access";
import { getOpenUploadLinkByToken, LINK_GONE_MESSAGE, maxFileBytes, type UploadLink } from "./upload-links";
import { uploadSubmitterCookieName } from "./upload-submitter";
import { hashUploadSubmitter, submitterOwnsUpload } from "./upload-submitter-db";

export type UploadAuthorization =
  | { ok: true; link: UploadLink | null; staff: SessionUser | null }
  | { ok: false; response: NextResponse };

/**
 * The checks every upload step runs before any work (signatures, multipart parts, completion):
 *
 * - No token: `requireCapability("upload")` (Contributors and up by default; access grants can add or remove it).
 * - Token: outside upload links on, link open, the visitor's password or invite cookie, and for
 *   a replacement (`assetId`), the file is this link's rejected file and this browser uploaded it.
 */
export async function authorizeUpload(
  request: Request,
  input: { token: string; assetId: string | null },
): Promise<UploadAuthorization> {
  const deny = (error: string, status: number): UploadAuthorization => ({
    ok: false,
    response: NextResponse.json({ error }, { status }),
  });
  if (!input.token) {
    const auth = await requireCapability("upload");
    if (auth instanceof NextResponse) return { ok: false, response: auth };
    return { ok: true, link: null, staff: auth };
  }
  if (!(await getFeatureFlag("public_upload_links_enabled"))) return deny("Uploads are turned off.", 403);
  const link = await getOpenUploadLinkByToken(input.token);
  if (!link) return deny(LINK_GONE_MESSAGE, 410);
  const access = readAccessSession(link, cookieHeaderValue(request, accessCookieName(link.token)));
  if (!access.granted) return deny(ACCESS_REQUIRED, 403);
  if (input.assetId) {
    const target = await getResubmitTarget(input.assetId, link.id);
    const owner = target
      ? await submitterOwnsUpload(
          input.assetId,
          link.id,
          hashUploadSubmitter(cookieHeaderValue(request, uploadSubmitterCookieName(link.token))),
        )
      : false;
    if (!target || !owner) return deny("This file cannot be replaced on this link.", 400);
  }
  return { ok: true, link, staff: null };
}

/** Per-file cap: the link's limit (clamped) or the global one for staff. */
export function uploadSizeCap(link: UploadLink | null, globalMax: number): number {
  return link ? Math.min(maxFileBytes(link), globalMax) : globalMax;
}
