import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { canApproveUploads, CAPABILITY_INFO } from "@/lib/access-grant-rules";
import { currentFilename } from "@/lib/assets";
import { getFeatureFlags } from "@/lib/feature-flags";
import { replaceAssetCreators } from "@/lib/creators";
import { clearPhiFlag, decideReview, liftRestriction, type DecisionOutcome } from "@/lib/review-decisions";
import { needsCapabilityMessage, readDecisionItem } from "@/lib/review-decision-input";

export const runtime = "nodejs";

function reply(outcome: DecisionOutcome) {
  if (outcome.ok) return NextResponse.json({ ok: true });
  return NextResponse.json(
    outcome.blockers ? { error: outcome.error, blockers: outcome.blockers } : { error: outcome.error },
    { status: outcome.status },
  );
}

function needs(label: string) {
  return NextResponse.json({ error: needsCapabilityMessage(label) }, { status: 403 });
}

/**
 * Review decisions for one file. The checks live in lib/review-decisions.ts, which the AI
 * connector's Review tools call too.
 *
 * Who: the Review queue (Approvers and Admins; it can be taken away, never given to anyone else) for every action;
 * approving and lifting a restriction also need Approve uploads; changing facilities, tags, or the
 * file name in the same step needs Edit tags; changing Creators needs `canChangeCreators` (Review page
 * fixes, items 4 and 9). Everything sent is checked before the decision; the Creators are saved after
 * it succeeds, so a refused decision changes nothing.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCapability("review_queue");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { action, facility_ids, tags, rejection_reason, phi_checked, filename, creators } = body as {
    action?: string;
    facility_ids?: unknown;
    tags?: unknown;
    rejection_reason?: unknown;
    phi_checked?: unknown;
    filename?: unknown;
    creators?: unknown;
  };
  const actor = { id: auth.id, email: auth.email, role: auth.role };

  if (action === "clear_phi") return reply(await clearPhiFlag({ id, actor }));

  if ((action === "approve" || action === "unrestrict") && !canApproveUploads(auth)) {
    return needs(CAPABILITY_INFO.approve_uploads.label);
  }

  if (action === "unrestrict") return reply(await liftRestriction({ id, actor, flags: await getFeatureFlags() }));

  if (action !== "approve" && action !== "restrict" && action !== "reject") {
    return NextResponse.json({ error: "action must be approve, restrict, reject, unrestrict, or clear_phi" }, { status: 400 });
  }

  const read = await readDecisionItem(auth, id, { facility_ids, tags, filename, phi_checked, creators }, () => currentFilename(id));
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });

  const outcome = await decideReview({
    ...read.item,
    action,
    actor,
    flags: await getFeatureFlags(),
    rejectionReason: rejection_reason,
  });
  if (outcome.ok && read.creators) {
    await replaceAssetCreators(id, read.creators, { id: auth.id, email: auth.email });
  }
  return reply(outcome);
}
