import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { linkReleaseToAsset, ReleaseError, unlinkReleaseFromAsset } from "@/lib/photo-releases";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

async function readAssetId(request: Request): Promise<string | null> {
  try {
    const body = (await request.json()) as { asset_id?: unknown };
    return typeof body.asset_id === "string" && isUuid(body.asset_id) ? body.asset_id : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const assetId = await readAssetId(request);
  if (!assetId) return NextResponse.json({ error: "asset_id is required." }, { status: 400 });
  try {
    await linkReleaseToAsset(id, assetId, auth.email);
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "release.link",
      entityType: "release",
      entityId: id,
      assetId,
      summary: buildAuditSummary({ action: "release.link", actorEmail: auth.email }),
    });
  } catch (err) {
    if (err instanceof ReleaseError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const assetId = await readAssetId(request);
  if (!assetId) return NextResponse.json({ error: "asset_id is required." }, { status: 400 });
  const removed = await unlinkReleaseFromAsset(id, assetId, auth.email);
  if (!removed) return NextResponse.json({ error: "That release is not linked to this asset." }, { status: 404 });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "release.unlink",
    entityType: "release",
    entityId: id,
    assetId,
    summary: buildAuditSummary({ action: "release.unlink", actorEmail: auth.email }),
  });
  return NextResponse.json({ ok: true });
}
