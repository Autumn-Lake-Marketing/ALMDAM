import { NextResponse } from "next/server";
import { requireCapability, requireRole } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { removeAiTag } from "@/lib/ai-tags";
import { readingSkipReason } from "@/lib/ai-analysis-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { isCoreAsset, resolveTagSource } from "@/lib/ai-tag-source";
import { getAsset, isUuid } from "@/lib/assets";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Remove one AI tag: Edit tags (Approvers and Admins by default, or an access grant). */
export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCapability("edit_tags");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const existing = await getAsset(id);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const name = typeof body === "object" && body && "name" in body ? String(body.name ?? "").trim() : "";
  if (!name) return NextResponse.json({ error: "Provide name" }, { status: 400 });

  const removed = await removeAiTag(id, name, auth.email);
  if (!removed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "asset.metadata_edit",
    entityType: "asset",
    entityId: id,
    assetId: id,
    before: { ai_tag: name },
    after: { ai_tag: null },
    summary: buildAuditSummary({
      action: "asset.metadata_edit",
      actorEmail: auth.email,
      detail: "ai tag removed",
    }),
  });
  return NextResponse.json({ ok: true });
}

/** Re-run AI tags for one asset: read the picture again. Approvers and Admins; the asset must exist. */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("ai_tagging_enabled"))) {
    return NextResponse.json({ error: "AI tagging is turned off." }, { status: 403 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const existing = await getAsset(id);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (isCoreAsset(existing)) {
    return NextResponse.json({ error: "Branding files are not auto-tagged." }, { status: 400 });
  }
  if (resolveTagSource(existing) === "skip") {
    return NextResponse.json({ error: "This file type is not auto-tagged." }, { status: 400 });
  }

  // AI tags come from the image reading (lib/ai-tag-sync.ts): read the file again, then report what
  // it now has. Tags a person removed stay removed.
  let reading: { status: string; code?: string } | null = null;
  try {
    const { analyzeAsset } = await import("@/lib/ai-analysis");
    reading = await analyzeAsset(existing.id, { force: true });
  } catch {
    console.warn(`[ai] ${existing.id}: other`);
  }
  try {
    const { scheduleEmbedding } = await import("@/lib/embeddings");
    scheduleEmbedding([existing.id]);
  } catch {
    console.warn(`[ai] ${existing.id}: other`);
  }
  const fresh = reading?.status === "done" ? await getAsset(existing.id) : null;
  const outcome: { status: "tagged"; count: number } | { status: "skipped"; reason: string } = fresh
    ? { status: "tagged", count: fresh.ai_tags.length }
    : { status: "skipped", reason: readingSkipReason(reading?.code ?? null) };
  if (outcome.status === "tagged") {
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "asset.ai_tags_rerun",
      entityType: "asset",
      entityId: id,
      assetId: id,
      summary: buildAuditSummary({ action: "asset.ai_tags_rerun", actorEmail: auth.email, count: outcome.count }),
    });
  }
  return NextResponse.json({
    ok: true,
    status: outcome.status,
    count: outcome.status === "tagged" ? outcome.count : 0,
    reason: outcome.status === "skipped" ? outcome.reason : undefined,
  });
}
