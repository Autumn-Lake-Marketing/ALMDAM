// Look up existing assets by exact SHA-256, then filename. Staff: whole library.
// Public drop: only when shared_gallery, scoped to that upload_link_id, and the answer carries
// only id, filename, type, status, and match kind — never an image URL or public id.
// No status filter — pending / approved / restricted / rejected all match.

import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import type { AppRole } from "@/lib/auth-rules";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { findAssetsByContentSha256, findAssetsByFilename } from "@/lib/assets";
import { getFeatureFlag } from "@/lib/feature-flags";
import { asSha256Hex, type DuplicateMatch } from "@/lib/content-sha256";
import { anonymousDuplicateMatch } from "@/lib/upload-submitter";
import {
  ACCESS_REQUIRED,
  accessCookieName,
  cookieHeaderValue,
  readAccessSession,
} from "@/lib/link-access";
import {
  DEFAULT_MAX_FILES,
  getOpenUploadLinkByToken,
  LINK_GONE_MESSAGE,
  maxFiles,
} from "@/lib/upload-links";
import { pictureRole } from "@/lib/access-grant-rules";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { hashes, filenames, upload_link_token } = body as {
    hashes?: unknown;
    filenames?: unknown;
    upload_link_token?: unknown;
  };

  if (!Array.isArray(hashes) || hashes.length === 0) {
    return NextResponse.json({ matches: {} });
  }

  const token =
    typeof upload_link_token === "string" && upload_link_token.trim() ? upload_link_token.trim() : "";
  if (token && !(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }
  const link = token ? await getOpenUploadLinkByToken(token) : null;
  if (token && !link) {
    return NextResponse.json({ error: LINK_GONE_MESSAGE }, { status: 410 });
  }
  let role: AppRole = "viewer";
  if (!token) {
    const auth = await requireCapability("upload");
    if (auth instanceof NextResponse) return auth;
    role = pictureRole(auth);
  }

  if (link) {
    const access = readAccessSession(
      link,
      cookieHeaderValue(request, accessCookieName(link.token)),
    );
    if (!access.granted) {
      return NextResponse.json({ error: ACCESS_REQUIRED }, { status: 403 });
    }
    if (!link.shared_gallery) {
      return NextResponse.json({ matches: {} });
    }
  }

  const cap = link ? maxFiles(link) : DEFAULT_MAX_FILES;
  if (hashes.length > cap) {
    return NextResponse.json({ error: `Too many files (max ${cap}).` }, { status: 400 });
  }

  const hexes: string[] = [];
  for (const raw of hashes) {
    const hex = asSha256Hex(raw);
    if (!hex) return NextResponse.json({ error: "Invalid content hash." }, { status: 400 });
    hexes.push(hex);
  }
  const names = Array.isArray(filenames)
    ? filenames.map((n) => (typeof n === "string" ? n : ""))
    : [];

  const scope = { uploadLinkId: link ? link.id : undefined };
  const byHash = await findAssetsByContentSha256(hexes, scope);
  const unmatchedNames = hexes
    .map((hash, i) => (byHash[hash] ? "" : (names[i] ?? "")))
    .filter(Boolean);
  const byName =
    unmatchedNames.length > 0 ? await findAssetsByFilename(unmatchedNames, scope) : {};

  const matches: Record<string, DuplicateMatch> = { ...byHash };
  for (let i = 0; i < hexes.length; i++) {
    const hash = hexes[i];
    if (matches[hash]) continue;
    const nameHit = byName[(names[i] ?? "").trim().toLowerCase()];
    if (nameHit) matches[hash] = nameHit;
  }
  const media = link ? null : await mediaDelivery({ assetIds: mediaIdsOf(Object.values(matches)) });
  for (const hash of Object.keys(matches)) {
    matches[hash] = link || !media ? anonymousDuplicateMatch(matches[hash]) : presentForClient(role, matches[hash], media);
  }
  return NextResponse.json({ matches });
}
