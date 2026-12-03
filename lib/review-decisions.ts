import "server-only";

import type { AppRole } from "./auth-rules";
import { applyReviewMany, isUuid, liftAssetRestriction } from "./assets";
import { clearExpiryAfterApproval, enforceAssetExpiry, loadExpiryState } from "./asset-expiry";
import { approveExpiryBlock } from "./asset-expiry-rules";
import { assetsWithBlockedRelease } from "./embeds";
import {
  assetExpiryEnabled,
  checklistRequiredOnApprove,
  ocrPhiEnabled,
  releaseRestrictionBlocksApprove,
  type FeatureFlags,
} from "./feature-flags";
import { enforceReleaseRestrictions, privacyGatesForAssets } from "./photo-releases";
import { utcToday } from "./photo-release-rules";
import { phiViewsForAssets, recordPhiReview, recordPhiReviews } from "./phi-reviews";
import { parseRejectionReason } from "./rejection-reason";

/**
 * Review decisions for one file: approve, restrict, reject, lift a restriction, and clear a PHI
 * flag. PATCH /api/review/[id] (the Review page, the file page, and the PHI queue) and the AI
 * connector's Review tools both call these, so the gates are the same everywhere:
 *
 * - Approve: an expired file needs an admin (and clears the expiry); a linked photo release that
 *   has expired or was revoked blocks it; the privacy checklist must be complete while it is
 *   required; an open PHI flag needs "I checked the flagged areas", which is recorded.
 * - Reject needs a reason (lib/rejection-reason.ts).
 * - Lifting a restriction follows the same expiry and photo-release blocks as Approve.
 */

export type ReviewActor = { id: string; email: string; role: AppRole };

export type DecisionOutcome = { ok: true } | { ok: false; error: string; status: number; blockers?: string[] };

const RELEASE_JUST_RESTRICTED = "A linked photo release has expired or was revoked, so this asset is now Restricted.";
const RELEASE_STILL_BLOCKS = "A linked photo release has expired or was revoked. Unlink it before approving.";
export const PHI_UNREVIEWED = "Check the flagged areas before approving.";

function refuse(status: number, error: string, blockers?: string[]): DecisionOutcome {
  return blockers ? { ok: false, error, status, blockers } : { ok: false, error, status };
}

/** Approve, restrict, or reject one file, optionally saving its facilities and tags in the same step. */
export async function decideReview(input: {
  id: string;
  action: "approve" | "restrict" | "reject";
  actor: ReviewActor;
  flags: FeatureFlags;
  facilityIds?: string[];
  tags?: string[];
  /** New file name, already checked with lib/file-rename-rules.ts (Edit tags). */
  filename?: string;
  /** Raw reject reason, checked with the same rules as the Review page. */
  rejectionReason?: unknown;
  /** The person checked the areas a PHI flag points at. */
  phiChecked?: boolean;
  /** The decision came through this review request (lib/review-requests.ts); it closes with it. */
  reviewRequestId?: string;
}): Promise<DecisionOutcome> {
  const { id, action, actor, flags, rejectionReason, ...item } = input;
  const result = await decideReviewMany({ items: [{ id, ...item }], action, actor, flags, rejectionReason });
  const refused = result.failed[0];
  if (!refused) return { ok: true };
  // One file: a save that broke is a server error, as before the batch path existed.
  if (refused.cause !== undefined) throw refused.cause;
  return refuse(refused.status, refused.error, refused.blockers);
}

/** One file in a batch decision: what the Review row sends besides the shared action. */
export type DecisionItem = {
  id: string;
  facilityIds?: string[];
  tags?: string[];
  filename?: string;
  phiChecked?: boolean;
  reviewRequestId?: string;
};

export type DecisionRefusal = { id: string; error: string; status: number; blockers?: string[]; cause?: unknown };

export const DECISION_SAVE_FAILED = "Could not save this file. Try again.";

/**
 * The same decision for many files (Review's Approve all, Restrict all, Reject all) with the same
 * gates as `decideReview`, file by file, checked in a few queries for the whole batch instead of a
 * round trip per file. Files that pass are saved in one transaction (`applyReviewMany`); every file
 * that does not is listed with the reason one file on its own would have been given, and stays as it was.
 */
export async function decideReviewMany(input: {
  items: readonly DecisionItem[];
  action: "approve" | "restrict" | "reject";
  actor: ReviewActor;
  flags: FeatureFlags;
  rejectionReason?: unknown;
}): Promise<{ ok: string[]; failed: DecisionRefusal[] }> {
  const { action, actor, flags } = input;
  const failed: DecisionRefusal[] = [];
  const seen = new Set<string>();
  let items: DecisionItem[] = [];
  for (const item of input.items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (!isUuid(item.id)) failed.push({ id: item.id, error: "Not found", status: 404 });
    else items.push(item);
  }
  const refuseAll = (error: string, status: number) => {
    for (const item of items) failed.push({ id: item.id, error, status });
    items = [];
  };

  let rejectionReason: string | undefined;
  if (action === "reject") {
    const parsed = parseRejectionReason(input.rejectionReason);
    if (!parsed.ok) refuseAll(parsed.error, 400);
    else rejectionReason = parsed.reason;
  }

  const drop = (refusals: Map<string, Omit<DecisionRefusal, "id">>) => {
    if (refusals.size === 0) return;
    items = items.filter((item) => {
      const refusal = refusals.get(item.id);
      if (refusal) failed.push({ id: item.id, ...refusal });
      return !refusal;
    });
  };

  const expiredAt = new Map<string, string>();
  const phiToRecord: { assetId: string; fingerprint: string; categories: string[] }[] = [];
  if (action === "approve" && items.length > 0) {
    const ids = () => items.map((item) => item.id);
    await enforceAssetExpiry({ assetIds: ids() });
    const expiry = await loadExpiryState(ids());
    const expiryOn = assetExpiryEnabled(flags);
    const refusals = new Map<string, Omit<DecisionRefusal, "id">>();
    for (const item of items) {
      const state = expiry.get(item.id) ?? { expiredAt: null, restrictionReason: null };
      const block = approveExpiryBlock(actor.role, state, expiryOn);
      if (block) refusals.set(item.id, { error: block, status: 403 });
      else if (state.expiredAt) expiredAt.set(item.id, state.expiredAt);
    }
    drop(refusals);
    if (releaseRestrictionBlocksApprove(flags) && items.length > 0) {
      const { restricted } = await enforceReleaseRestrictions({ assetIds: ids() });
      drop(new Map(restricted.map((row) => [row.id, { error: RELEASE_JUST_RESTRICTED, status: 409 }])));
      // Already restricted earlier (for example revoked before today): still blocks Approve.
      const blocked = await assetsWithBlockedRelease(ids(), utcToday());
      drop(new Map([...blocked].map((id) => [id, { error: RELEASE_STILL_BLOCKS, status: 409 }])));
    }
    if (checklistRequiredOnApprove(flags) && items.length > 0) {
      const gates = await privacyGatesForAssets(ids());
      const blocked = new Map<string, Omit<DecisionRefusal, "id">>();
      for (const item of items) {
        const gate = gates[item.id];
        if (gate && !gate.canApprove) {
          blocked.set(item.id, { error: `Privacy checklist incomplete: ${gate.blockers.join(" ")}`, status: 409, blockers: gate.blockers });
        }
      }
      drop(blocked);
    }
    if (ocrPhiEnabled(flags) && items.length > 0) {
      const views = await phiViewsForAssets(ids());
      const unchecked = new Map<string, Omit<DecisionRefusal, "id">>();
      for (const item of items) {
        const view = views[item.id];
        if (!view?.open) continue;
        if (item.phiChecked !== true) unchecked.set(item.id, { error: PHI_UNREVIEWED, status: 409, blockers: ["phi_flags_unreviewed"] });
        else if (view.fingerprint) phiToRecord.push({ assetId: item.id, fingerprint: view.fingerprint, categories: view.categories });
      }
      drop(unchecked);
    }
  }

  if (items.length === 0) return { ok: [], failed: orderLike(input.items, failed) };

  await recordPhiReviews(
    phiToRecord.map((row) => ({ ...row, outcome: "checked_on_approve" as const, email: actor.email })),
  );
  const { applied, failed: broke } = await applyReviewMany(
    items.map(({ id, facilityIds, tags, filename, reviewRequestId }) => ({ id, facilityIds, tags, filename, reviewRequestId })),
    {
      status: action === "approve" ? "approved" : action === "restrict" ? "restricted" : "rejected",
      rejectionReason,
      actor: actor.email,
      actorUserId: actor.id,
    },
  );
  for (const row of broke) failed.push({ id: row.id, error: DECISION_SAVE_FAILED, status: 500, cause: row.error });
  // Only reached by an admin when the file had expired (approveExpiryBlock above).
  if (action === "approve") {
    for (const id of applied) {
      if (expiredAt.has(id)) await clearExpiryAfterApproval(id, actor);
    }
  }
  return { ok: applied, failed: orderLike(input.items, failed) };
}

/** Refusals in the order the files were sent. */
function orderLike(items: readonly { id: string }[], failed: DecisionRefusal[]): DecisionRefusal[] {
  const position = new Map(items.map((item, index) => [item.id, index]));
  return [...failed].sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

/** Restricted -> Approved. An expired file needs an admin, and lifting it clears the expiry like extending does. */
export async function liftRestriction(input: { id: string; actor: ReviewActor; flags: FeatureFlags }): Promise<DecisionOutcome> {
  const { id, actor, flags } = input;
  if (!isUuid(id)) return refuse(404, "Not found");
  const expiry = (await loadExpiryState([id])).get(id);
  const expiryBlock = expiry ? approveExpiryBlock(actor.role, expiry, assetExpiryEnabled(flags)) : null;
  if (expiryBlock) return refuse(403, expiryBlock);
  const lifted = await liftAssetRestriction(id, actor, { blockOnRelease: releaseRestrictionBlocksApprove(flags) });
  if ("error" in lifted) return refuse(lifted.status, lifted.error);
  if (expiry?.expiredAt) await clearExpiryAfterApproval(id, actor);
  return { ok: true };
}

/** "No PHI here": closes the open PHI flag for the file's current reading. */
export async function clearPhiFlag(input: { id: string; actor: ReviewActor }): Promise<DecisionOutcome> {
  const { id, actor } = input;
  if (!isUuid(id)) return refuse(404, "Not found");
  const view = (await phiViewsForAssets([id]))[id];
  if (!view?.open || !view.fingerprint) return refuse(404, "No open PHI flag");
  await recordPhiReview({
    assetId: id,
    fingerprint: view.fingerprint,
    outcome: "no_phi",
    email: actor.email,
    categories: view.categories,
  });
  return { ok: true };
}
