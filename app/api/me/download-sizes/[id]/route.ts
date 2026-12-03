import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/assets";
import { deletePersonalDownloadSize } from "@/lib/user-download-sizes";

export const runtime = "nodejs";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const removed = await deletePersonalDownloadSize(id, auth.email);
  if (!removed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "preset.personal_delete",
    entityType: "preset",
    entityId: id,
    summary: "Removed a download size",
  });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
