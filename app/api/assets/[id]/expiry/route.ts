import { NextResponse } from "next/server";
import { setAssetExpiry } from "@/lib/asset-expiry";
import { expiresAtFromDate, isExpiryAction } from "@/lib/asset-expiry-rules";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const rawDate = record.expires_at;
  const expiresAt = rawDate == null || rawDate === "" ? null : expiresAtFromDate(rawDate);
  if (rawDate != null && rawDate !== "" && !expiresAt) {
    return NextResponse.json({ error: "Expires on is not a valid date." }, { status: 400 });
  }
  const actionRaw = record.expiry_action == null || record.expiry_action === "" ? "restrict" : record.expiry_action;
  if (!isExpiryAction(actionRaw)) {
    return NextResponse.json({ error: "Expiry action must be restrict or archive." }, { status: 400 });
  }

  const result = await setAssetExpiry({
    assetId: id,
    expiresAt,
    expiryAction: actionRaw,
    actor: auth,
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, restored: result.restored });
}
