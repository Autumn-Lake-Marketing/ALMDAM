import { NextResponse } from "next/server";
import { parseFulfilBody, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { fulfilAssetRequest } from "@/lib/asset-requests";
import { isUuid } from "@/lib/assets";
import { requireCapability } from "@/lib/auth";
import { CAPABILITY_INFO, canApproveUploads } from "@/lib/access-grant-rules";
import { collectionRightsById } from "@/lib/collection-access";
import {
  assetRequestsEnabled,
  getFeatureFlags,
  releaseRestrictionBlocksApprove,
  shareLinkLoginEnabled,
  shareLinkPasswordEnabled,
  shareLinksEnabled,
} from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";

export const runtime = "nodejs";

/** Fulfil a request: See Requests (Approvers and Admins by default, or an access grant). */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCapability("requests");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) {
    return NextResponse.json({ error: REQUESTS_OFF }, { status: 403 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown request." }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseFulfilBody(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const choice = parsed.choice;
  // Lifting a restriction approves the file again (Review queue + Approve uploads), and delivering
  // an existing collection makes a share link on it (share rights on that collection:
  // lib/collection-access-rules.ts); a delivery made from files needs neither.
  if (choice.kind === "access" && choice.mode !== "link" && !canApproveUploads(auth)) {
    return NextResponse.json({ error: `Lifting a restriction needs “${CAPABILITY_INFO.approve_uploads.label}”.` }, { status: 403 });
  }
  if (choice.kind === "collection") {
    const found = await collectionRightsById(auth, choice.collectionId);
    if (!found || !found.rights.see) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
    if (!found.rights.share) {
      return NextResponse.json({ error: "Delivering this collection needs Full access to it, or View Collections. Ask an admin." }, { status: 403 });
    }
  }
  try {
    const result = await fulfilAssetRequest(
      id,
      choice.kind === "access"
        ? { kind: "access", mode: choice.mode }
        : choice.kind === "assets"
          ? { kind: "assets", assetIds: choice.assetIds }
          : { kind: "collection", collectionId: choice.collectionId },
      choice.kind === "access" ? (choice.mode === "link" ? choice.share : null) : choice.share,
      auth,
      {
        shareLinksEnabled: shareLinksEnabled(flags),
        passwordEnabled: shareLinkPasswordEnabled(flags),
        loginEnabled: shareLinkLoginEnabled(flags),
        blockOnRelease: releaseRestrictionBlocksApprove(flags),
      },
    );
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true, ...result.result });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Asset requests are not available yet." }, { status: 503 });
    }
    throw error;
  }
}
