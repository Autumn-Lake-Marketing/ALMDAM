import { NextResponse } from "next/server";
import { ASSIGNEE_ERROR, parseRequestPatch, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { GUEST_ACCESS_ANSWER, updateStaffRequest } from "@/lib/asset-requests";
import { isUuid } from "@/lib/assets";
import { requireCapability } from "@/lib/auth";
import { assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";

export const runtime = "nodejs";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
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
  const parsed = parseRequestPatch(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const updated = await updateStaffRequest(id, parsed.patch, auth);
    if (updated === "closed") {
      return NextResponse.json({ error: "This request is already closed." }, { status: 409 });
    }
    if (updated === "guest_access") {
      return NextResponse.json({ error: GUEST_ACCESS_ANSWER }, { status: 409 });
    }
    if (updated === "assignee") {
      return NextResponse.json({ error: ASSIGNEE_ERROR }, { status: 400 });
    }
    if (!updated) return NextResponse.json({ error: "Unknown request." }, { status: 404 });
    return NextResponse.json({ ok: true, status: updated.status });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Asset requests are not available yet." }, { status: 503 });
    }
    throw error;
  }
}
