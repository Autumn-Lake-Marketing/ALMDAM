import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { parseRevokeReason } from "@/lib/photo-release-rules";
import { ReleaseError, revokeRelease } from "@/lib/photo-releases";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseRevokeReason((body as { reason?: unknown }).reason);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const { restricted } = await revokeRelease(id, parsed.reason, auth.email);
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "release.revoke",
      entityType: "release",
      entityId: id,
      after: { restricted_count: restricted },
      summary: buildAuditSummary({
        action: "release.revoke",
        actorEmail: auth.email,
        count: restricted,
      }),
    });
    return NextResponse.json({ ok: true, restricted });
  } catch (err) {
    if (err instanceof ReleaseError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
