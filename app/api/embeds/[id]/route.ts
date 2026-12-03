import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { hasRole, normalizeAuthEmail } from "@/lib/auth-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/assets";
import { normalizeEmbedReason } from "@/lib/embed-rules";
import { getEmbedById, isMissingRelation, revokeEmbedLink } from "@/lib/embeds";
import { embedLinksEnabled, getFeatureFlags } from "@/lib/feature-flags";

export const runtime = "nodejs";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!embedLinksEnabled(flags)) {
    return NextResponse.json({ error: "Embed links are turned off." }, { status: 403 });
  }

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (record.revoke !== true) {
    return NextResponse.json({ error: "Set revoke to true." }, { status: 400 });
  }
  const reason = normalizeEmbedReason(record.reason);
  if (!reason.ok) return NextResponse.json({ error: reason.error }, { status: 400 });

  let existing;
  try {
    existing = await getEmbedById(id);
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Embed links are not in the database yet." }, { status: 503 });
    }
    throw error;
  }
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const owner = normalizeAuthEmail(existing.created_by_email);
  if (!hasRole(auth.role, "admin") && owner !== auth.email) {
    return NextResponse.json({ error: "You can revoke embeds you created." }, { status: 403 });
  }
  if (existing.revoked_at) {
    return NextResponse.json({ ok: true, revoked_at: existing.revoked_at });
  }

  const revoked = await revokeEmbedLink({ id, revokedByEmail: auth.email, reason: reason.value });
  if (!revoked) {
    const again = await getEmbedById(id);
    if (again?.revoked_at) return NextResponse.json({ ok: true, revoked_at: again.revoked_at });
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "embed.revoke",
    entityType: "embed_link",
    entityId: revoked.id,
    assetId: revoked.asset_id,
    summary: buildAuditSummary({ action: "embed.revoke", actorEmail: auth.email }),
    after: { revoked: true },
  });

  return NextResponse.json({ ok: true, revoked_at: revoked.revoked_at });
}
