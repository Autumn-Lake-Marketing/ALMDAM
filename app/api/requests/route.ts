import { NextResponse } from "next/server";
import {
  ACCESS_REQUESTS_OFF,
  parseAccessRequestBody,
  parseStaffRequestBody,
  REQUESTS_OFF,
  assetNeedsAccessRequest,
  assetVisibleForAccessRequest,
} from "@/lib/asset-request-rules";
import { createAccessRequest, createStaffAssetRequest } from "@/lib/asset-requests";
import { prepareRequestExample, saveRequestExample } from "@/lib/request-example";
import { readRequestPayload } from "@/lib/request-submit";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { getAsset } from "@/lib/assets";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { accessRequestsEnabled, assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { isMissingRelation, pgErrorCode } from "@/lib/pg-errors";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) {
    return NextResponse.json({ error: REQUESTS_OFF }, { status: 403 });
  }
  const payload = await readRequestPayload(request);
  if ("error" in payload) return NextResponse.json({ error: payload.error }, { status: 400 });
  const record = payload.record;
  const prepared = payload.example ? await prepareRequestExample(payload.example) : null;
  if (prepared && "error" in prepared) {
    return NextResponse.json({ error: prepared.error }, { status: prepared.status });
  }
  try {
    if (record.request_type === "access") {
      if (!accessRequestsEnabled(flags)) {
        return NextResponse.json({ error: ACCESS_REQUESTS_OFF }, { status: 403 });
      }
      const parsed = parseAccessRequestBody(record);
      if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
      await Promise.all([
        enforceAssetExpiry({ assetIds: [parsed.input.target_asset_id] }),
        enforceReleaseRestrictions({ assetIds: [parsed.input.target_asset_id] }),
      ]);
      const asset = await getAsset(parsed.input.target_asset_id);
      if (!asset || !assetVisibleForAccessRequest(asset.status, hasRole(auth.role, "approver"))) {
        return NextResponse.json({ error: "Unknown asset." }, { status: 404 });
      }
      if (!assetNeedsAccessRequest(asset)) {
        return NextResponse.json({ error: "Request access is for a restricted or expired asset." }, { status: 400 });
      }
      const created = await createAccessRequest(parsed.input, auth);
      return NextResponse.json({ ok: true, id: created.id, href: `/requests/mine/${created.id}` });
    }
    const parsed = parseStaffRequestBody(record);
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const created = await createStaffAssetRequest(parsed.input, auth);
    if (prepared && !("error" in prepared)) {
      const saved = await saveRequestExample(created.id, prepared);
      if ("error" in saved) {
        return NextResponse.json(
          { error: saved.error, href: `/requests/mine/${created.id}` },
          { status: saved.status },
        );
      }
    }
    return NextResponse.json({ ok: true, id: created.id, href: `/requests/mine/${created.id}` });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Asset requests are not available yet." }, { status: 503 });
    }
    if (pgErrorCode(error) === "23503") {
      return NextResponse.json({ error: "Facility is not valid." }, { status: 400 });
    }
    throw error;
  }
}
