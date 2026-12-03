import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { canApproveUploads, CAPABILITY_INFO } from "@/lib/access-grant-rules";
import { currentFilenames } from "@/lib/assets";
import { getFeatureFlags, bulkActionsEnabled } from "@/lib/feature-flags";
import { replaceAssetCreators } from "@/lib/creators";
import type { CreatorDraft } from "@/lib/creator-rules";
import { decideReviewMany, type DecisionItem, type DecisionRefusal } from "@/lib/review-decisions";
import { needsCapabilityMessage, readDecisionItem, type RawDecisionItem } from "@/lib/review-decision-input";
import { REVIEW_DECISION_BATCH_MAX } from "@/lib/review-bulk-rules";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Review's Approve all, Restrict all, and Reject all in one request (Nov 9, 2026). Each item is what
 * PATCH /api/review/[id] takes for one file (its labels, name, Creators, and PHI tick); the action and
 * the reject reason are shared. Same people and the same per-file gates as the one-file route
 * (lib/review-decisions.ts `decideReviewMany`), so a file refused here is refused there with the same
 * words. The answer lists what changed (`ok`) and every file that did not, with its reason (`failed`).
 */
export async function POST(request: Request) {
  const auth = await requireCapability("review_queue");
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { action, rejection_reason, items } = (body ?? {}) as { action?: unknown; rejection_reason?: unknown; items?: unknown };

  if (action !== "approve" && action !== "restrict" && action !== "reject") {
    return NextResponse.json({ error: "action must be approve, restrict, or reject" }, { status: 400 });
  }
  if (action === "approve" && !canApproveUploads(auth)) {
    return NextResponse.json({ error: needsCapabilityMessage(CAPABILITY_INFO.approve_uploads.label) }, { status: 403 });
  }
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.some((item) => !item || typeof item !== "object" || typeof (item as { id?: unknown }).id !== "string" || !(item as { id: string }).id)
  ) {
    return NextResponse.json({ error: "items must be a non-empty list of { id, … }" }, { status: 400 });
  }
  if (items.length > REVIEW_DECISION_BATCH_MAX) {
    return NextResponse.json({ error: `Send at most ${REVIEW_DECISION_BATCH_MAX} files at a time.` }, { status: 400 });
  }
  const flags = await getFeatureFlags();
  if (items.length > 1 && !bulkActionsEnabled(flags)) {
    return NextResponse.json({ error: "Bulk actions are turned off." }, { status: 403 });
  }

  const raws = items as (RawDecisionItem & { id: string })[];
  const names = raws.some((raw) => raw.filename !== undefined) ? await currentFilenames(raws.map((raw) => raw.id)) : new Map<string, string>();
  const read = await Promise.all(
    raws.map((raw) => readDecisionItem(auth, raw.id, raw, async () => names.get(raw.id) ?? null)),
  );
  const ready: DecisionItem[] = [];
  const creators = new Map<string, CreatorDraft[]>();
  const refused: DecisionRefusal[] = [];
  read.forEach((result, index) => {
    const id = raws[index].id;
    if (!result.ok) {
      refused.push({ id, error: result.error, status: result.status });
      return;
    }
    ready.push(result.item);
    if (result.creators) creators.set(id, result.creators);
  });

  const actor = { id: auth.id, email: auth.email, role: auth.role };
  const decided = ready.length > 0
    ? await decideReviewMany({ items: ready, action, actor, flags, rejectionReason: rejection_reason })
    : { ok: [], failed: [] };
  for (const id of decided.ok) {
    const drafts = creators.get(id);
    if (drafts) await replaceAssetCreators(id, drafts, { id: auth.id, email: auth.email });
  }

  const position = new Map(raws.map((raw, index) => [raw.id, index]));
  const failed = [...refused, ...decided.failed]
    .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0))
    .map(({ id, error, status, blockers }) => (blockers ? { id, error, status, blockers } : { id, error, status }));
  return NextResponse.json({ ok: decided.ok, failed });
}
