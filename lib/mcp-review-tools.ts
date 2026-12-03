import "server-only";

import { z } from "zod";
import { confirmReasons } from "./ai-confirm-rules";
import { collectionRights, type CollectionAccessor } from "./collection-access-rules";
import { keepHiddenLinkCollections, linkCollectionsFor, uploadLinkCollectionsRefusal } from "./collection-access";
import { IDENTIFIABLE_FACE_CHIP, ILLEGIBLE_SCREEN_NOTE, PHI_CATEGORY_LABELS, type PhiAssetView } from "./ai-analysis-rules";
import { parseRequestLinkBody, requestLinkStatus } from "./asset-request-rules";
import { createRequestLink, listRequestLinks, revokeRequestLink, type RequestLinkRow } from "./asset-requests";
import { enforceAssetExpiry, setAssetExpiry } from "./asset-expiry";
import { approveExpiryBlock, expiresAtFromDate, isAutoExpired } from "./asset-expiry-rules";
import { ASSET_SOURCES, getAsset, type Asset, type AssetSource } from "./assets";
import { buildAuditSummary, logAudit } from "./audit";
import { bulkSetExpiry, loadBulkAssets, type BulkAssetRow } from "./bulk-actions";
import {
  createShareLink,
  getCollection,
  getCollectionDetail,
  getShareLinkForCollection,
  listCollectionAssetIds,
  parseShareBody,
  setShareLinkActive,
  updateGalleryShareAccess,
  type CollectionShareLink,
} from "./collections";
import {
  assetExpiryEnabled,
  checklistRequiredOnApprove,
  ocrPhiEnabled,
  photoReleasesEnabled,
  rejectedAutoDeleteEnabled,
  releaseRestrictionBlocksApprove,
  shareLinkLoginEnabled,
  shareLinkPasswordEnabled,
  type FeatureFlags,
} from "./feature-flags";
import { isLibraryShareAssetEligible, libraryShareStatus, parseLibraryShareBody, type LibraryShareLink } from "./library-share";
import {
  ShareAccessSchemaError,
  createLibraryShareLink,
  getLibraryShareLink,
  listLibraryShareLinks,
  revokeLibraryShareLink,
  updateLibraryShareAccess,
} from "./library-shares";
import { hashPassword } from "./link-access";
import { REVIEW_TOOL_RULES, type ReviewToolName } from "./mcp-tool-rules";
import { fulfilShareRecord } from "./mcp-contribute-rules";
import {
  approvalReadiness,
  decisionBatchRefusal,
  expiryChangeReasons,
  gateFromOpener,
  LINK_OPENERS,
  privacyCheckEffect,
  privacyCheckLabel,
  reviewTransition,
  shareLinkWidening,
  sizeWords,
  UPLOAD_ACCESS_MODES,
  uploadLinkWidening,
  versionDiff,
  type ReviewDecision,
  type ShareLinkState,
  type UploadLinkState,
} from "./mcp-review-rules";
import {
  confirmOrPreview,
  confirmTokenField,
  contentType,
  defineTool,
  previewOf,
  READ_ONLY,
  resolveFacilityIds,
  RESTRICTION_WORDS,
  STATUS_WORDS,
  ToolRefusal,
  url,
  type AnyToolSpec,
  type ToolContext,
  type ToolOutput,
  type ToolSpec,
} from "./mcp-tools";
import { pgErrorCode } from "./pg-errors";
import { listOpenPhiQueue, phiViewsForAssets } from "./phi-reviews";
import {
  enforceReleaseRestrictions,
  getRelease,
  linkReleaseToAsset,
  listAssetReleases,
  listPrivacyHistory,
  listPrivacyState,
  privacyGateForAsset,
  recordPrivacyCheck,
  ReleaseError,
  unlinkReleaseFromAsset,
  type LinkedRelease,
} from "./photo-releases";
import {
  aiSuggestsPeople,
  evaluatePrivacyGate,
  expiryWarningDays,
  parsePrivacyCheck,
  PHI_HELPER,
  PRIVACY_ITEM_LABELS,
  PRIVACY_ITEMS,
  RELEASE_SCOPES,
  utcToday,
  type GateRelease,
  type PrivacyState,
} from "./photo-release-rules";
import { daysUntilRejectedDelete, parsePurgedAt, REJECTED_PURGE_AFTER_DAYS, rejectedDeleteLabel } from "./rejected-purge";
import { setRejectedKeep } from "./rejected-purge-db";
import { parseRejectionReason, REJECTION_REASON_MAX } from "./rejection-reason";
import { clearPhiFlag, decideReview, liftRestriction, PHI_UNREVIEWED, type DecisionOutcome, type ReviewActor } from "./review-decisions";
import {
  groupReviewAssets,
  reviewBatchTitle,
  reviewFileCountLine,
  reviewGroupHref,
  reviewSourceLabel,
  reviewSourceSummary,
  reviewStatusChips,
} from "./review-groups";
import { loadReviewIntake, type ReviewIntake } from "./review-intake";
import { findOtherCopies, loadExpiryRows, reviewDecisionHistory } from "./review-item";
import { generateSharePassword } from "./share-access";
import { galleryGate, parseShareAccessBody, sharePasswordError, type ShareGate } from "./share-access-rules";
import { isGalleryShareAssetEligible } from "./share-gallery";
import { listRegions } from "./regions";
import {
  accessFieldsError,
  completeUploadLinkInput,
  createUploadLink,
  getUploadLink,
  isLinkOpen,
  listUploadLinks,
  maxFileBytes,
  MIME_PREFIXES,
  parseUploadLinkBody,
  requireCreatorAudit,
  isLinkMigrationRefusal,
  updateUploadLink,
  type UploadLink,
  type UploadLinkInput,
} from "./upload-links";

/**
 * Review tools for the AI connector (phase 3): the review queue, approve / restrict / reject /
 * lift, privacy and PHI checks, expiry, upload links, request links, photo releases, and share
 * links. Every tool needs the Review level and the Approver role on every call
 * (lib/mcp-tool-rules.ts), the same people who can do it in ALMDAM.
 *
 * Each tool calls the same lib functions as the page or route behind it, so the photo-release,
 * PHI, expiry, watermark, and share-access rules are the ones the UI enforces; nothing here
 * weakens them. Decisions go through lib/review-decisions.ts, which PATCH /api/review/[id] uses
 * too. Rejecting, revoking, detaching, clearing a privacy mark, cutting an expiry, creating or
 * widening a link people outside ALMDAM can open, and bulk changes ask the person first
 * (lib/ai-confirm-rules.ts). Activity rows the changes write carry the AI badge.
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
/** Adds something; doing it twice changes nothing more. */
const ADDS = { ...WRITE, idempotentHint: true } as const;
/** Replaces state (a status, a mark, a setting); the same call twice ends in the same place. */
const CHANGES = { ...WRITE, destructiveHint: true, idempotentHint: true } as const;
/** Replaces state, and a repeat changes it again (a new reject time, a new password). */
const CHANGES_AGAIN = { ...WRITE, destructiveHint: true } as const;
/** Creates something people outside ALMDAM can open. */
const OUTSIDE_LINK = { ...WRITE, openWorldHint: true } as const;
/** Changes a link people outside ALMDAM can open. */
const OUTSIDE_LINK_CHANGE = { ...WRITE, destructiveHint: true, openWorldHint: true } as const;

const RECORDED = "The call is recorded in ALMDAM's Activity log with an AI badge.";
const READS = `Side effects: none. It only reads. ${RECORDED}`;

const MAX_FILES = 50;
const PREVIEW_NAMES = 20;

function rule(name: ReviewToolName) {
  const r = REVIEW_TOOL_RULES[name];
  return { name, level: r.level, minRole: r.minRole, capability: r.capability, module: r.module, write: r.write };
}

function reviewTool<S extends z.ZodRawShape>(
  name: ReviewToolName,
  spec: Omit<ToolSpec<S>, "name" | "level" | "minRole" | "capability" | "module" | "write">,
): AnyToolSpec {
  return defineTool({ ...rule(name), ...spec });
}

function actorOf(ctx: ToolContext): ReviewActor {
  return { id: ctx.principal.userId, email: ctx.principal.email, role: ctx.principal.role };
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function filePage(ctx: ToolContext, id: string): string {
  return url(ctx, `/assets/${id}`);
}

const assetIdsField = z.array(z.string().uuid()).min(1).max(MAX_FILES).describe(`File ids, up to ${MAX_FILES}.`);
const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function phiFlagLabels(view: Pick<PhiAssetView, "categories">): string[] {
  if (view.categories.length === 1 && view.categories[0] === "identifiable_face") return [IDENTIFIABLE_FACE_CHIP];
  return view.categories.map((category) => PHI_CATEGORY_LABELS[category] ?? category);
}

function phiView(view: PhiAssetView | undefined) {
  if (!view || view.severity === "none") return null;
  return {
    open: view.open,
    needs_a_person: view.severity === "review",
    flags: phiFlagLabels(view),
    reasons: view.reasons,
    ...(view.illegibleScreen ? { note: ILLEGIBLE_SCREEN_NOTE } : {}),
  };
}

/** A linked photo release as an AI app may see it: counts and dates, never names or the form. */
function linkedReleaseView(release: LinkedRelease, today: string) {
  const warn = expiryWarningDays(release, today);
  return {
    release_id: release.id,
    facility: release.facility_name,
    signed_on: release.signed_on,
    expires_on: release.expires_on,
    status: release.status,
    scopes: release.scopes,
    has_signed_form: release.has_form,
    people: release.subjects.length,
    minors: release.subjects.filter((subject) => subject.is_minor).length,
    linked_at: release.linked_at,
    linked_by: release.linked_by,
    ...(warn !== null ? { expires_in_days: warn } : {}),
  };
}

/** Readiness for Approve from data already loaded (the server checks again when approving). */
function readinessFor(
  asset: Pick<Asset, "status" | "purged_at" | "expired_at" | "restriction_reason" | "ai_tags">,
  input: {
    ctx: ToolContext;
    releases: readonly (GateRelease & { status: string })[];
    privacy: PrivacyState | undefined;
    phi: PhiAssetView | undefined;
    today: string;
  },
) {
  const flags = input.ctx.flags;
  const releasesOn = photoReleasesEnabled(flags);
  return approvalReadiness({
    status: asset.status,
    purged: Boolean(parsePurgedAt(asset.purged_at)),
    expiryBlock: approveExpiryBlock(
      input.ctx.principal.role,
      { expiredAt: asset.expired_at ?? null, restrictionReason: asset.restriction_reason ?? null },
      assetExpiryEnabled(flags),
    ),
    releaseBlocked: releaseRestrictionBlocksApprove(flags) && input.releases.some((release) => release.status !== "active"),
    checklistRequired: checklistRequiredOnApprove(flags),
    gate: releasesOn
      ? evaluatePrivacyGate({
          state: input.privacy ?? {},
          aiPeople: aiSuggestsPeople(asset.ai_tags.map((tag) => tag.name)),
          releases: input.releases,
          today: input.today,
        })
      : null,
    phiOpen: ocrPhiEnabled(flags) && Boolean(input.phi?.open),
  });
}

function queueStatus(asset: Pick<Asset, "status" | "rejection_reason">): string {
  if (asset.status === "rejected") return "Sent back";
  if (asset.status === "pending" && asset.rejection_reason) return "Resubmitted";
  return STATUS_WORDS[asset.status] ?? asset.status;
}

function rejectedRetention(asset: Pick<Asset, "status" | "rejected_at" | "keep_rejected" | "purged_at">, flags: FeatureFlags) {
  if (parsePurgedAt(asset.purged_at)) return "Stored files deleted (rejected). The record stays.";
  if (!rejectedAutoDeleteEnabled(flags) || asset.status !== "rejected") return null;
  if (asset.keep_rejected) return "Kept. Its stored files will not be deleted.";
  const days = daysUntilRejectedDelete(asset.rejected_at ?? null, new Date());
  return days == null ? null : rejectedDeleteLabel(days);
}

// ---------------------------------------------------------------------------
// Decisions (approve, restrict, reject, lift)
// ---------------------------------------------------------------------------

type Refused = { id: string; filename?: string; reason: string };

/** Files a decision can run on now, and the ones left out with the reason. */
async function planDecision(ctx: ToolContext, decision: ReviewDecision, rawIds: readonly string[]) {
  const ids = unique(rawIds);
  const batch = decisionBatchRefusal(ids.length, ctx.flags);
  if (batch) throw new ToolRefusal(batch);
  const assets = await loadBulkAssets(ids);
  const ready: BulkAssetRow[] = [];
  const refused: Refused[] = [];
  for (const id of ids) {
    const asset = assets.get(id);
    if (!asset) {
      refused.push({ id, reason: "No file has that id." });
      continue;
    }
    const move = reviewTransition(decision, { status: asset.status, purged: Boolean(parsePurgedAt(asset.purged_at)) });
    if (move.ok) ready.push(asset);
    else refused.push({ id, filename: asset.filename, reason: move.reason });
  }
  if (ready.length === 0) {
    throw new ToolRefusal(`Nothing was changed. ${refused.map((row) => `${row.filename ?? row.id}: ${row.reason}`).join(" ")}`);
  }
  return { ready, refused };
}

function outcomeReason(outcome: Extract<DecisionOutcome, { ok: false }>): string {
  if (outcome.error === PHI_UNREVIEWED) {
    return "Possible private health information was flagged. Ask the person to look at the file in ALMDAM, then call approve_assets again with phi_checked: true (it asks to confirm).";
  }
  return outcome.error;
}

async function runDecisions(ctx: ToolContext, ready: readonly BulkAssetRow[], run: (row: BulkAssetRow) => Promise<DecisionOutcome>) {
  const ok: { id: string; filename: string; page_url: string }[] = [];
  const failed: Refused[] = [];
  for (const row of ready) {
    const outcome = await run(row);
    if (outcome.ok) ok.push({ id: row.id, filename: row.filename, page_url: filePage(ctx, row.id) });
    else failed.push({ id: row.id, filename: row.filename, reason: outcomeReason(outcome) });
  }
  return { ok, failed };
}

function names(rows: readonly { filename: string }[]): string[] {
  return rows.slice(0, PREVIEW_NAMES).map((row) => row.filename);
}

function decisionResult(word: string, ready: number, done: { ok: unknown[]; failed: Refused[] }, refused: Refused[]) {
  return {
    [word]: done.ok.length,
    ok: done.ok,
    ...(done.failed.length + refused.length > 0 ? { not_changed: [...refused, ...done.failed] } : {}),
    ...(done.ok.length < ready ? { note: "Files in not_changed kept their status. Each one says why." } : {}),
  };
}

// ---------------------------------------------------------------------------
// Links: shared shaping
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** expires_on (the first day it no longer works, UTC) or expires_in_days, as an ISO time. */
function linkExpiry(args: { expires_on?: string | null; expires_in_days?: number }, now = Date.now()): string | null | undefined {
  if (args.expires_on !== undefined && args.expires_in_days !== undefined) {
    throw new ToolRefusal("Give expires_on or expires_in_days, not both.");
  }
  if (args.expires_on === null) return null;
  if (args.expires_on !== undefined) {
    const iso = expiresAtFromDate(args.expires_on);
    if (!iso) throw new ToolRefusal("expires_on is not a real date.");
    if (new Date(iso).getTime() <= now) throw new ToolRefusal("expires_on must be in the future.");
    return iso;
  }
  if (args.expires_in_days !== undefined) return new Date(now + args.expires_in_days * DAY_MS).toISOString();
  return undefined;
}

function whoCanOpenWords(gate: ShareGate, emails: readonly string[], minRole: string | null): string {
  if (gate === "password") return "Anyone with the link and the password";
  if (gate === "login") {
    if (emails.length > 0 && minRole) return `Signed-in ALMDAM people: ${emails.join(", ")}, or anyone ${minRole} or higher`;
    if (emails.length > 0) return `Signed-in ALMDAM people: ${emails.join(", ")}`;
    if (minRole) return `Signed-in ALMDAM people who are ${minRole} or higher`;
    return "Any signed-in ALMDAM person";
  }
  return "Anyone who has the link";
}

function shareAccessFlags(flags: FeatureFlags) {
  return { passwordEnabled: shareLinkPasswordEnabled(flags), loginEnabled: shareLinkLoginEnabled(flags) };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const QUEUE_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("list_review_queue", {
    title: "List the review queue",
    description: [
      "What is waiting in Review, grouped like the Review page: by upload (default) or by person, newest first, with the same counts and flags (\"needs a privacy check\", \"possible PHI\"). Each file says whether it is ready to approve and, if not, why.",
      "tab \"phi\" lists files with an open privacy (PHI) flag instead, like Review's PHI flags tab. Use get_review_item for everything about one file.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      tab: z.enum(["intake", "phi"]).optional().describe("intake (default): files waiting for review. phi: files with an open PHI flag."),
      group_by: z.enum(["upload", "person"]).optional().describe("Group by upload (default) or by the person or outside link that sent them."),
      source: z.enum(ASSET_SOURCES as [AssetSource, ...AssetSource[]]).optional().describe("Only files from this source."),
      group_key: z.string().max(400).optional().describe("Only this group (key from an earlier call), with all its files."),
    },
    run: async (args, ctx) => {
      const intake = await loadReviewIntake(args.source);
      if (args.tab === "phi") {
        if (!intake.ocrOn) throw new ToolRefusal("PHI flags are turned off in ALMDAM.");
        const rows = await listOpenPhiQueue();
        return {
          data: {
            tab: "phi",
            open_flags: rows.length,
            files: rows.map((row) => ({
              id: row.id,
              filename: row.filename,
              status: STATUS_WORDS[row.status] ?? row.status,
              flags: phiFlagLabels({ categories: row.categories as PhiAssetView["categories"] }),
              reasons: row.reasons,
              page_url: filePage(ctx, row.id),
            })),
            review_page: url(ctx, "/review?tab=phi"),
            next: "A person should look at each file. clear_phi_flag says there is no private health information (it asks to confirm). restrict_assets keeps a file out of use.",
          },
        };
      }
      return { data: queueView(ctx, intake, args.group_by === "person" ? "person" : "upload", args.source ?? null, args.group_key ?? null) };
    },
  }),

  reviewTool("get_review_item", {
    title: "Open a file for review",
    description: [
      "Everything a reviewer sees about one file: status, who sent it and how, facilities and tags, whether Approve is blocked and why, the privacy checklist and its history, possible PHI flags, linked photo releases (counts and dates, never names or forms), other files with the same content or name, the reject reason and 30-day deletion countdown, what changed in the newest version, and the decisions recorded in Activity.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { asset_id: z.string().uuid().describe("File id from list_review_queue or search_library.") },
    run: async (args, ctx) => reviewItem(ctx, args.asset_id),
  }),
];

function queueView(ctx: ToolContext, intake: ReviewIntake, mode: "upload" | "person", source: AssetSource | null, groupKey: string | null) {
  const groups = groupReviewAssets(intake.assets, mode);
  const wanted = groupKey ? groups.filter((group) => group.key === groupKey) : groups;
  if (groupKey && wanted.length === 0) {
    throw new ToolRefusal("No group has that key right now. It may be finished. Call list_review_queue again.");
  }
  const phiOpen = Object.fromEntries(Object.entries(intake.phiByAsset).map(([id, view]) => [id, Boolean(view.open)]));
  const cap = groupKey ? 200 : 25;
  const pending = intake.assets.filter((asset) => asset.status !== "rejected").length;
  return {
    in_review: intake.assets.length,
    pending,
    sent_back: intake.assets.length - pending,
    ...(intake.ocrOn ? { possible_phi_waiting: Object.values(phiOpen).filter(Boolean).length } : {}),
    grouped_by: mode,
    source: source ?? "all",
    ...(intake.assets.length >= 200 ? { note: "Only the newest 200 files are listed, like the Review page." } : {}),
    groups: wanted.map((group) => ({
      key: group.key,
      title: reviewBatchTitle(group.assets[0]),
      sources: reviewSourceSummary(group.assets),
      files_line: reviewFileCountLine(group.assets),
      newest_upload: group.assets.map((asset) => asset.created_at).sort().at(-1) ?? null,
      flags: reviewStatusChips(group.assets, {
        privacyByAsset: intake.privacyByAsset,
        releasesByAsset: intake.releasesByAsset,
        phiOpen,
        today: intake.today,
        releasesEnabled: intake.releasesOn,
        checklistRequired: intake.checklistOn,
      }),
      page_url: url(ctx, reviewGroupHref(mode, group.key, source)),
      files: group.assets.slice(0, cap).map((asset) => {
        const ready = readinessFor(asset, {
          ctx,
          releases: intake.releasesByAsset[asset.id] ?? [],
          privacy: intake.privacyByAsset[asset.id],
          phi: intake.phiByAsset[asset.id],
          today: intake.today,
        });
        return {
          id: asset.id,
          filename: asset.filename,
          type: contentType(asset.mime_type),
          status: queueStatus(asset),
          uploaded_by: asset.uploaded_by ?? null,
          created_at: asset.created_at,
          ready_to_approve: ready.ready,
          ...(ready.blockers.length > 0 ? { blockers: ready.blockers } : {}),
          ...(phiOpen[asset.id] ? { possible_phi: true } : {}),
          ...(asset.rejection_reason ? { reject_reason: asset.rejection_reason } : {}),
        };
      }),
      ...(group.assets.length > cap ? { more_files: group.assets.length - cap, see_all: "Call again with group_key." } : {}),
    })),
  };
}

async function reviewItem(ctx: ToolContext, id: string): Promise<ToolOutput> {
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const asset = await getAsset(id);
  if (!asset) throw new ToolRefusal("No file has that id.");
  const flags = ctx.flags;
  const releasesOn = photoReleasesEnabled(flags);
  const ocrOn = ocrPhiEnabled(flags);
  const today = utcToday();
  const [releaseMap, privacyMap, phiMap, privacyHistory, copies, history] = await Promise.all([
    releasesOn ? listAssetReleases([id]) : Promise.resolve({} as Record<string, LinkedRelease[]>),
    releasesOn ? listPrivacyState([id]) : Promise.resolve({} as Record<string, PrivacyState>),
    ocrOn ? phiViewsForAssets([id]) : Promise.resolve({} as Record<string, PhiAssetView>),
    releasesOn ? listPrivacyHistory(id, 20) : Promise.resolve([]),
    findOtherCopies(id),
    reviewDecisionHistory(id),
  ]);
  const releases = releaseMap[id] ?? [];
  const privacy = privacyMap[id] ?? {};
  const phi = phiMap[id];
  const ready = readinessFor(asset, { ctx, releases, privacy, phi, today });
  const aiPeople = aiSuggestsPeople(asset.ai_tags.map((tag) => tag.name));
  const gate = releasesOn ? evaluatePrivacyGate({ state: privacy, aiPeople, releases, today }) : null;
  const retention = rejectedRetention(asset, flags);
  const versions = asset.versions;
  return {
    assetId: id,
    data: {
      id: asset.id,
      filename: asset.filename,
      type: contentType(asset.mime_type),
      mime_type: asset.mime_type,
      size: sizeWords(asset.file_size_bytes),
      width: asset.width ?? null,
      height: asset.height ?? null,
      status: queueStatus(asset),
      ...(asset.status === "restricted" ? { restriction: RESTRICTION_WORDS[asset.restriction_reason ?? ""] ?? "Restricted" } : {}),
      source: reviewSourceLabel(asset.source),
      ...(asset.upload_link_name ? { outside_upload_link: asset.upload_link_name } : {}),
      uploaded_by: asset.uploaded_by,
      submitted_at: asset.submitted_at,
      approved_at: asset.approved_at,
      approved_by: asset.approved_by,
      facilities: asset.facilities.map((facility) => facility.name),
      tags: asset.tags,
      ai_tags: asset.ai_tags.map((tag) => tag.name),
      ...(asset.embedded_metadata?.keywords?.length ? { keywords_in_file: asset.embedded_metadata.keywords.slice(0, 30) } : {}),
      approval: {
        ready: ready.ready,
        blockers: ready.blockers,
        ...(ready.onlyPhiCheck ? { next: "Only the PHI check is missing. After a person looks at the flagged areas, approve_assets with phi_checked: true (it asks to confirm)." } : {}),
      },
      ...(asset.rejection_reason || asset.status === "rejected"
        ? {
            rejection: {
              reason: asset.rejection_reason,
              rejected_at: asset.rejected_at,
              rejected_by: asset.rejected_by,
              ...(retention ? { stored_files: retention } : {}),
              ...(asset.status === "pending" ? { resubmitted: "A new file was sent after this reason was given." } : {}),
            },
          }
        : {}),
      ...(asset.expires_at || asset.expired_at
        ? { expiry: { expires_on: asset.expires_at, on_expiry: asset.expiry_action ?? "restrict", expired_at: asset.expired_at ?? null } }
        : {}),
      ...(gate
        ? {
            privacy_checklist: {
              required_for_approve: checklistRequiredOnApprove(flags),
              contains_identifiable_people:
                gate.people.value === null ? "Not answered" : `${gate.people.value ? "Yes" : "No"} (${gate.people.source === "ai" ? "suggested by AI tags" : "answered by an approver"})`,
              items: Object.fromEntries(
                PRIVACY_ITEMS.map((item) => {
                  const answer = privacy[item];
                  return [
                    item,
                    answer
                      ? { label: PRIVACY_ITEM_LABELS[item], checked: answer.checked, ...(answer.intended_uses ? { intended_uses: answer.intended_uses } : {}), by: answer.checked_by, at: answer.checked_at }
                      : { label: PRIVACY_ITEM_LABELS[item], checked: null },
                  ];
                }),
              ),
              blockers: gate.blockers,
              ...(gate.uncovered.length > 0 ? { uses_not_covered: gate.uncovered } : {}),
              history: privacyHistory.map((row) => ({
                item: PRIVACY_ITEM_LABELS[row.item],
                checked: row.checked,
                ...(row.intended_uses ? { intended_uses: row.intended_uses } : {}),
                by: row.checked_by,
                at: row.checked_at,
                ...(row.current_version ? {} : { older_version: true }),
              })),
            },
            photo_releases: releases.map((release) => linkedReleaseView(release, today)),
          }
        : {}),
      ...(ocrOn ? { possible_phi: phiView(phi) } : {}),
      other_copies: copies.map((copy) => ({
        id: copy.id,
        filename: copy.filename,
        status: STATUS_WORDS[copy.status] ?? copy.status,
        matched_by: copy.matched_by === "hash" ? "same file content" : "same filename",
        page_url: filePage(ctx, copy.id),
      })),
      versions: {
        count: versions.length,
        newest_change: versionDiff(versions[1], versions[0]),
        list: versions.slice(0, 10).map((version) => ({
          version: version.version_number,
          filename: version.filename,
          type: version.mime_type,
          size: sizeWords(version.file_size_bytes),
          uploaded_by: version.uploaded_by,
          created_at: version.created_at,
        })),
      },
      history: history.map((row) => ({
        when: row.occurred_at,
        what: row.summary,
        ...(row.by_ai_app ? { by_ai_app: true } : {}),
      })),
      page_url: filePage(ctx, asset.id),
      preview_url: previewOf(ctx, asset),
    },
  };
}

const DECISION_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("approve_assets", {
    title: "Approve files",
    description: [
      "Approves files waiting in Review (Pending, or sent back), like Approve on the Review page. Approved files show in the Library and can be downloaded and shared. Restricted files use lift_restriction instead.",
      "Each file is checked the same way as in ALMDAM: an expired file needs an admin; a linked photo release that expired or was withdrawn blocks it; the privacy checklist must be complete while it is required; a possible-PHI flag needs a person to check the flagged areas (phi_checked). Files that fail stay as they are and say why.",
      "Asks to confirm first for more than 10 files, and whenever phi_checked approves a file with a PHI flag. More than one file needs bulk actions on.",
      `Side effects: changes the files' status. There is no Undo; restrict a file to take it back out of use. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: {
      asset_ids: assetIdsField,
      phi_checked: z
        .boolean()
        .optional()
        .describe("Only when a person in ALMDAM has looked at the areas a PHI flag points at and found nothing private. Never set it on your own judgment."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const { ready, refused } = await planDecision(ctx, "approve", args.asset_ids);
      const views = ocrPhiEnabled(ctx.flags) ? await phiViewsForAssets(ready.map((row) => row.id)) : {};
      const flagged = ready.filter((row) => views[row.id]?.open);
      const phiAttested = args.phi_checked === true && flagged.length > 0;
      const reasons = confirmReasons("approve_assets", { count: ready.length, phiAttested });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "approve_assets",
          args as Record<string, unknown>,
          {
            action: "Approve",
            files: ready.length,
            file_names: names(ready),
            ...(phiAttested
              ? {
                  phi_flagged: flagged.map((row) => ({
                    filename: row.filename,
                    flags: phiFlagLabels(views[row.id]!),
                    reasons: views[row.id]!.reasons,
                    page_url: filePage(ctx, row.id),
                  })),
                  ask_the_person: "Have you looked at the flagged areas in ALMDAM and found no private health information?",
                }
              : {}),
            ...(refused.length > 0 ? { left_out: refused } : {}),
            effects: "Approved files show in the Library and can be downloaded and shared.",
          },
          reasons,
        );
        if (preview) return preview;
      }
      const actor = actorOf(ctx);
      const done = await runDecisions(ctx, ready, (row) =>
        decideReview({ id: row.id, action: "approve", actor, flags: ctx.flags, phiChecked: args.phi_checked === true }),
      );
      return { assetId: ready.length === 1 ? ready[0].id : null, data: decisionResult("approved", ready.length, done, refused) };
    },
  }),

  reviewTool("restrict_assets", {
    title: "Restrict files",
    description: [
      "Restricts files, like Restrict on the Review page or the file page: they stay out of downloads and new share links. Works on Pending, sent-back, and Approved files.",
      "Asks to confirm first for more than 1 file. More than one file needs bulk actions on.",
      `Side effects: changes the files' status; lift_restriction undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: { asset_ids: assetIdsField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const { ready, refused } = await planDecision(ctx, "restrict", args.asset_ids);
      const reasons = confirmReasons("restrict_assets", { count: ready.length });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "restrict_assets",
          args as Record<string, unknown>,
          {
            action: "Restrict",
            files: ready.length,
            file_names: names(ready),
            ...(refused.length > 0 ? { left_out: refused } : {}),
            effects: "Restricted files cannot be downloaded or shared, except by the roles ALMDAM allows.",
          },
          reasons,
        );
        if (preview) return preview;
      }
      const actor = actorOf(ctx);
      const done = await runDecisions(ctx, ready, (row) => decideReview({ id: row.id, action: "restrict", actor, flags: ctx.flags }));
      return { assetId: ready.length === 1 ? ready[0].id : null, data: decisionResult("restricted", ready.length, done, refused) };
    },
  }),

  reviewTool("reject_assets", {
    title: "Reject files (send back)",
    description: [
      "Sends files waiting in Review back to the person who uploaded them, with a reason they will see (Reject on the Review page). A sent-back file can be rejected again to change the reason.",
      `A reason is required (up to ${REJECTION_REASON_MAX} characters): say what the uploader should fix. Always asks to confirm first, even for one file.`,
      "While rejected-file cleanup is on, a rejected file's stored copies are deleted after 30 days unless someone keeps it (keep_rejected_file) or it is sent again.",
      `Side effects: changes the files' status and starts the 30-day countdown when cleanup is on. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES_AGAIN,
    input: {
      asset_ids: assetIdsField,
      reason: z.string().max(REJECTION_REASON_MAX).describe("What the uploader should fix. Shown to them."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const parsed = parseRejectionReason(args.reason);
      if (!parsed.ok) throw new ToolRefusal(parsed.error);
      const { ready, refused } = await planDecision(ctx, "reject", args.asset_ids);
      const cleanup = rejectedAutoDeleteEnabled(ctx.flags);
      const preview = await confirmOrPreview(
        ctx,
        "reject_assets",
        args as Record<string, unknown>,
        {
          action: "Reject (send back)",
          files: ready.length,
          file_names: names(ready),
          reason: parsed.reason,
          ...(refused.length > 0 ? { left_out: refused } : {}),
          effects: cleanup
            ? `The uploader sees the reason. Stored copies are deleted ${REJECTED_PURGE_AFTER_DAYS} days after rejection unless the file is kept or sent again.`
            : "The uploader sees the reason and can send a new version.",
        },
        confirmReasons("reject_assets", { count: ready.length }),
      );
      if (preview) return preview;
      const actor = actorOf(ctx);
      const done = await runDecisions(ctx, ready, (row) =>
        decideReview({ id: row.id, action: "reject", actor, flags: ctx.flags, rejectionReason: parsed.reason }),
      );
      return { assetId: ready.length === 1 ? ready[0].id : null, data: decisionResult("rejected", ready.length, done, refused) };
    },
  }),

  reviewTool("lift_restriction", {
    title: "Lift a restriction",
    description: [
      "Makes Restricted files Approved again, like Lift restriction on the file page.",
      "The same blocks as Approve apply: a file restricted because its photo release expired or was withdrawn stays restricted until that release is detached; a file restricted by its own expiry date needs an admin (lifting it clears the expiry).",
      "Asks to confirm first for more than 1 file. More than one file needs bulk actions on.",
      `Side effects: changes the files' status; restrict_assets puts it back. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: { asset_ids: assetIdsField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const { ready, refused } = await planDecision(ctx, "lift", args.asset_ids);
      const reasons = confirmReasons("lift_restriction", { count: ready.length });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "lift_restriction",
          args as Record<string, unknown>,
          {
            action: "Lift restriction",
            files: ready.map((row) => ({ filename: row.filename, restricted_because: RESTRICTION_WORDS[row.restriction_reason ?? ""] ?? "Restricted" })).slice(0, PREVIEW_NAMES),
            ...(refused.length > 0 ? { left_out: refused } : {}),
            effects: "The files become Approved: anyone who can use the Library can download and share them.",
          },
          reasons,
        );
        if (preview) return preview;
      }
      const actor = actorOf(ctx);
      const done = await runDecisions(ctx, ready, (row) => liftRestriction({ id: row.id, actor, flags: ctx.flags }));
      return { assetId: ready.length === 1 ? ready[0].id : null, data: decisionResult("lifted", ready.length, done, refused) };
    },
  }),

  reviewTool("keep_rejected_file", {
    title: "Keep a rejected file",
    description: [
      `While rejected-file cleanup is on, a rejected file's stored copies are deleted ${REJECTED_PURGE_AFTER_DAYS} days after rejection. keep: true keeps them (Keep on the Review card); keep: false undoes that, so the countdown applies again.`,
      "keep: false asks to confirm first when the file is kept now.",
      `Side effects: changes whether the file's stored copies may be deleted. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: {
      asset_id: z.string().uuid(),
      keep: z.boolean().describe("true: keep the stored files. false: stop keeping them (undo keep)."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const asset = await getAsset(args.asset_id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      if (parsePurgedAt(asset.purged_at)) throw new ToolRefusal("This file's stored copies were already deleted.");
      if (asset.status !== "rejected") throw new ToolRefusal("Only a rejected file can be kept.");
      const reasons = confirmReasons("keep_rejected_file", { stopsKeeping: !args.keep && Boolean(asset.keep_rejected) });
      if (reasons.length > 0) {
        const days = daysUntilRejectedDelete(asset.rejected_at ?? null, new Date());
        const preview = await confirmOrPreview(
          ctx,
          "keep_rejected_file",
          args as Record<string, unknown>,
          { file: asset.filename, action: "Stop keeping", after: days == null ? "The countdown applies again." : rejectedDeleteLabel(days) },
          reasons,
        );
        if (preview) return preview;
      }
      const result = await setRejectedKeep(asset.id, args.keep, { id: ctx.principal.userId, email: ctx.principal.email });
      if ("error" in result) throw new ToolRefusal(result.error);
      const days = daysUntilRejectedDelete(asset.rejected_at ?? null, new Date());
      return {
        assetId: asset.id,
        data: {
          status: args.keep ? "kept" : "not_kept",
          stored_files: args.keep ? "Kept. They will not be deleted." : days == null ? "The countdown applies." : rejectedDeleteLabel(days),
          page_url: filePage(ctx, asset.id),
        },
      };
    },
  }),
];

const PRIVACY_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("set_privacy_check", {
    title: "Answer the privacy checklist",
    description: [
      "Records one answer on a file's Review privacy checklist, like ticking it in ALMDAM. Each answer is kept with who and when, and a new file version starts a fresh checklist.",
      "Items: contains_people (checked true = Yes, false = No identifiable people); release_on_file (you verified an active linked photo release with its signed form covers the people: this is how a release is marked verified); no_phi_visible (no names on wristbands, charts, screens, room numbers, whiteboards, or badges); scope_matches (give intended_uses; every use must be in the linked releases' scopes).",
      "Only record what the person told you they checked. Every answer except Yes to contains_people asks to confirm first (ticking says a person checked; unticking or No removes a requirement).",
      `Side effects: changes what Approve requires for this file. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: {
      asset_id: z.string().uuid(),
      item: z.enum(PRIVACY_ITEMS).describe("contains_people, release_on_file, no_phi_visible, or scope_matches."),
      checked: z.boolean().describe("Ticked (true) or not (false). For contains_people: Yes (true) or No (false)."),
      intended_uses: z.array(z.enum(RELEASE_SCOPES)).max(RELEASE_SCOPES.length).optional().describe("scope_matches only: internal, social, print, paid_ads."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const parsed = parsePrivacyCheck({ item: args.item, checked: args.checked, intended_uses: args.intended_uses ?? [] });
      if (!parsed.ok) throw new ToolRefusal(parsed.error);
      const asset = await getAsset(args.asset_id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      const state = (await listPrivacyState([asset.id]))[asset.id] ?? {};
      const effect = privacyCheckEffect(parsed, state);
      const reasons = confirmReasons("set_privacy_check", { clearsMark: effect === "clears", attests: effect === "attests" });
      if (reasons.length > 0) {
        const aiPeople = aiSuggestsPeople(asset.ai_tags.map((tag) => tag.name));
        const linked = photoReleasesEnabled(ctx.flags) ? ((await listAssetReleases([asset.id]))[asset.id] ?? []) : [];
        const preview = await confirmOrPreview(
          ctx,
          "set_privacy_check",
          args as Record<string, unknown>,
          {
            file: asset.filename,
            change: privacyCheckLabel(parsed),
            ...(parsed.intended_uses?.length ? { intended_uses: parsed.intended_uses } : {}),
            ...(parsed.item === "contains_people"
              ? aiPeople
                ? { warning: "ALMDAM's AI tags suggest people are in this file. Answering No means no photo release is needed to approve it." }
                : { effect: "Answering No means no photo release is needed to approve it." }
              : {}),
            ...(parsed.item === "release_on_file" || parsed.item === "scope_matches"
              ? { linked_releases: linked.map((release) => linkedReleaseView(release, utcToday())) }
              : {}),
            ...(parsed.item === "no_phi_visible" ? { check_for: PHI_HELPER } : {}),
            ask_the_person: effect === "attests" ? "Did you check this yourself in ALMDAM?" : "Do you want to clear this answer?",
            page_url: filePage(ctx, asset.id),
          },
          reasons,
        );
        if (preview) return preview;
      }
      try {
        await recordPrivacyCheck(asset.id, parsed, ctx.principal.email);
      } catch (error) {
        if (error instanceof ReleaseError) throw new ToolRefusal(error.message);
        throw error;
      }
      const gate = await privacyGateForAsset(asset.id);
      return {
        assetId: asset.id,
        data: {
          saved: privacyCheckLabel(parsed),
          checklist_complete: gate.canApprove,
          ...(gate.blockers.length > 0 ? { still_needed: gate.blockers } : {}),
          page_url: filePage(ctx, asset.id),
        },
      };
    },
  }),

  reviewTool("clear_phi_flag", {
    title: "Clear a PHI flag",
    description: [
      "Says a file flagged for possible private health information (PHI) has none, like Clear on Review's PHI flags tab. The flag closes for the file's current reading.",
      "Only use it after a person in ALMDAM looked at the flagged areas. Always asks to confirm first, with the flags and the file's page to check.",
      `Side effects: closes the PHI flag, which stops blocking Approve. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: { asset_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const asset = await getAsset(args.asset_id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      const view = (await phiViewsForAssets([asset.id]))[asset.id];
      if (!view?.open) throw new ToolRefusal("This file has no open PHI flag.");
      const preview = await confirmOrPreview(
        ctx,
        "clear_phi_flag",
        args as Record<string, unknown>,
        {
          file: asset.filename,
          flags: phiFlagLabels(view),
          reasons: view.reasons,
          page_url: filePage(ctx, asset.id),
          ask_the_person: "Have you looked at these areas in ALMDAM and found no private health information?",
        },
        confirmReasons("clear_phi_flag"),
      );
      if (preview) return preview;
      const outcome = await clearPhiFlag({ id: asset.id, actor: actorOf(ctx) });
      if (!outcome.ok) throw new ToolRefusal(outcome.error);
      return { assetId: asset.id, data: { status: "cleared", page_url: filePage(ctx, asset.id) } };
    },
  }),
];

const EXPIRY_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("set_expiry", {
    title: "Set, change, or clear expiry",
    description: [
      "Sets the date files expire and what happens then (restrict, the default, or archive, which turns downloads off for everyone), like Set expiry on the file page or the bulk bar. expires_on null removes the expiry.",
      "Removing an expiry, moving it earlier, a date today or earlier (the file expires right away), switching to archive, more than 10 files, or bringing back more than 1 expired file asks to confirm first. Bringing an expired file back needs an admin. More than one file needs bulk actions on.",
      `Side effects: changes the files' expiry; a date in the past expires them now. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: {
      asset_ids: assetIdsField,
      expires_on: dateField.nullable().describe("The first day the file is expired (YYYY-MM-DD, UTC), or null to remove the expiry."),
      expiry_action: z.enum(["restrict", "archive"]).optional().describe("What happens on that day. Default restrict."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const ids = unique(args.asset_ids);
      const batch = decisionBatchRefusal(ids.length, ctx.flags);
      if (batch) throw new ToolRefusal(batch);
      const expiresAt = args.expires_on === null ? null : expiresAtFromDate(args.expires_on);
      if (args.expires_on !== null && !expiresAt) throw new ToolRefusal("Expires on is not a valid date.");
      const action = args.expiry_action ?? "restrict";
      const rows = await loadExpiryRows(ids);
      const missing = ids.filter((id) => !rows.has(id));
      if (missing.length === ids.length) throw new ToolRefusal("No file has those ids.");
      const changes: string[] = [];
      let restores = 0;
      for (const id of ids) {
        const row = rows.get(id);
        if (!row) continue;
        if (isAutoExpired({ status: row.status, restrictionReason: row.restriction_reason, expiredAt: row.expired_at })) restores += 1;
        for (const reason of expiryChangeReasons({
          current: { expiresAt: row.expires_at, action: row.expiry_action },
          next: { expiresAt, action },
        })) {
          changes.push(ids.length > 1 ? `${row.filename}: ${reason}` : reason);
        }
      }
      const reasons = confirmReasons("set_expiry", { count: ids.length - missing.length, expiryChanges: changes, restores });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "set_expiry",
          args as Record<string, unknown>,
          {
            files: names([...rows.values()]),
            new_expiry: expiresAt ? `${args.expires_on} (then ${action})` : "None",
            ...(restores > 0 ? { expired_now: `${restores} of these files have expired. Bringing them back needs an admin.` } : {}),
            ...(missing.length > 0 ? { not_found: missing } : {}),
          },
          reasons,
        );
        if (preview) return preview;
      }
      const actor = actorOf(ctx);
      const found = ids.filter((id) => rows.has(id));
      if (found.length === 1) {
        const result = await setAssetExpiry({ assetId: found[0], expiresAt, expiryAction: action, actor });
        if ("error" in result) throw new ToolRefusal(result.error);
        return {
          assetId: found[0],
          data: { status: "saved", expires_on: args.expires_on, on_expiry: action, ...(result.restored ? { restored: true } : {}), page_url: filePage(ctx, found[0]) },
        };
      }
      const result = await bulkSetExpiry(found, expiresAt, action, actor);
      if ("error" in result && "status" in result) throw new ToolRefusal(result.error);
      return {
        data: {
          changed: result.ok.length,
          ok: result.ok,
          not_changed: [...missing.map((id) => ({ id, reason: "No file has that id." })), ...result.failed],
          expires_on: args.expires_on,
          on_expiry: action,
        },
      };
    },
  }),
];


// ---------------------------------------------------------------------------
// Upload links
// ---------------------------------------------------------------------------

const UPLOAD_WHO = ["anyone_with_link", "password", "invited_only"] as const;
type UploadWho = (typeof UPLOAD_WHO)[number];

const UPLOAD_MODE: Record<UploadWho, (typeof UPLOAD_ACCESS_MODES)[number]> = {
  anyone_with_link: "open",
  password: "password",
  invited_only: "invite_only",
};

const UPLOAD_MODE_WORDS: Record<string, string> = {
  open: "Anyone with the link",
  password: "Anyone with the link and the password",
  invite_only: "Only invited email addresses",
};

function uploadLinkStatus(link: UploadLink): "open" | "paused" | "expired" {
  if (!link.active) return "paused";
  return isLinkOpen(link) ? "open" : "expired";
}

/**
 * An upload link for this person: only the collections they may see are named; the others are
 * counted (`other_collections`).
 */
async function visibleLink(ctx: ToolContext, link: UploadLink): Promise<UploadLink & { hiddenCollections: number }> {
  const linked = await linkCollectionsFor(ctx.principal, link.collections);
  return { ...link, collections: linked.shown, hiddenCollections: linked.hidden };
}

function uploadLinkView(ctx: ToolContext, link: UploadLink & { hiddenCollections?: number }) {
  return {
    id: link.id,
    name: link.name,
    status: uploadLinkStatus(link),
    url: url(ctx, `/u/${link.token}`),
    who_can_use: UPLOAD_MODE_WORDS[link.access_mode] ?? link.access_mode,
    ...(link.access_mode === "invite_only" ? { invited: link.invite_emails } : {}),
    expires_at: link.expires_at,
    instructions: link.instructions,
    tags: link.auto_tags,
    optional_tags: link.preset_tags,
    facilities: link.facilities.map((facility) => facility.name),
    regions: link.regions.map((region) => region.name),
    collections: link.collections.map((collection) => collection.name),
    ...(link.hiddenCollections ? { other_collections: link.hiddenCollections } : {}),
    require_name: link.require_name,
    require_email: link.require_email,
    require_creator: link.require_creator,
    auto_approve: link.auto_approve,
    shared_gallery: link.shared_gallery,
    file_types: link.allowed_mime_prefixes.length > 0 ? link.allowed_mime_prefixes : "any",
    max_file_size: sizeWords(maxFileBytes(link)),
    max_files: link.max_file_count,
    ...(link.core ? { core_kits: true } : {}),
    created_at: link.created_at,
    manage_url: url(ctx, `/admin/links/${link.id}`),
  };
}

function uploadLinkState(link: Pick<UploadLink, "active" | "expires_at" | "access_mode" | "invite_emails" | "auto_approve" | "shared_gallery" | "allowed_mime_prefixes" | "max_file_size_bytes" | "max_file_count">): UploadLinkState {
  return {
    active: link.active,
    expiresAt: link.expires_at,
    accessMode: link.access_mode,
    inviteEmails: link.invite_emails,
    autoApprove: link.auto_approve,
    sharedGallery: link.shared_gallery,
    allowedTypes: link.allowed_mime_prefixes,
    maxFileBytes: link.max_file_size_bytes,
    maxFiles: link.max_file_count,
  };
}

const uploadLinkFields = {
  instructions: z.string().max(2000).optional().describe("Shown to people on the upload page."),
  facilities: z.array(z.string().max(120)).max(20).optional().describe("Facility names (or ids) for files sent through the link."),
  regions: z
    .array(z.string().max(120))
    .max(20)
    .optional()
    .describe("Region names (or ids) for files sent through the link (admins keep the list in Settings → Library → Regions). Empty: no regions."),
  collection_ids: z.array(z.string().uuid()).max(20).optional().describe("Collections new files are added to (they show there once approved)."),
  tags: z.array(z.string().min(1).max(80)).max(20).optional().describe("Tags added to every file sent through the link."),
  optional_tags: z.array(z.string().min(1).max(80)).max(30).optional().describe("Tags people may pick when they send files."),
  who_can_use: z.enum(UPLOAD_WHO).optional().describe("anyone_with_link (default), password, or invited_only."),
  password: z.string().min(8).max(200).optional().describe("Needed for who_can_use = password (at least 8 characters)."),
  invite_emails: z.array(z.email().max(254)).max(200).optional().describe("Who may use an invited_only link."),
  require_name: z.boolean().optional(),
  require_email: z.boolean().optional(),
  require_creator: z
    .boolean()
    .optional()
    .describe("People must fill in \"Who made this?\". Off (default): optional, and a blank answer credits the person sending the files."),
  auto_approve: z
    .boolean()
    .optional()
    .describe("Files skip Review. Only while the photo-release checklist is off; otherwise they still wait in Review."),
  shared_gallery: z.boolean().optional().describe("People who use the link see the files sent through it."),
  file_types: z
    .array(z.enum(MIME_PREFIXES))
    .max(MIME_PREFIXES.length)
    .optional()
    .describe("image, video, application (PDFs and other documents), text. Empty: any type."),
};

type UploadLinkArgs = {
  name?: string;
  paused?: boolean;
  expires_on?: string | null;
  expires_in_days?: number;
  instructions?: string;
  facilities?: string[];
  regions?: string[];
  collection_ids?: string[];
  tags?: string[];
  optional_tags?: string[];
  who_can_use?: UploadWho;
  password?: string;
  invite_emails?: string[];
  require_name?: boolean;
  require_email?: boolean;
  require_creator?: boolean;
  auto_approve?: boolean;
  shared_gallery?: boolean;
  file_types?: string[];
  max_file_size_mb?: number | null;
  max_files?: number | null;
};

/** Tool arguments -> the body parseUploadLinkBody takes. Only the fields given are included. */
async function uploadLinkBody(args: UploadLinkArgs, principal: CollectionAccessor): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => {
    if (value !== undefined) body[key] = value;
  };
  set("name", args.name);
  if (args.paused !== undefined) body.active = !args.paused;
  const expiry = linkExpiry(args);
  if (expiry !== undefined) body.expires_at = expiry ?? "";
  set("instructions", args.instructions);
  set("auto_tags", args.tags);
  set("preset_tags", args.optional_tags);
  set("require_name", args.require_name);
  set("require_email", args.require_email);
  set("require_creator", args.require_creator);
  set("auto_approve", args.auto_approve);
  set("shared_gallery", args.shared_gallery);
  set("allowed_mime_prefixes", args.file_types);
  set("max_file_size_mb", args.max_file_size_mb);
  set("max_file_count", args.max_files);
  if (args.who_can_use !== undefined) body.access_mode = UPLOAD_MODE[args.who_can_use];
  set("password", args.password);
  set("invite_emails", args.invite_emails);
  if (args.facilities !== undefined) body.facility_ids = (await resolveFacilityIds(args.facilities)).filter((id) => id !== "null");
  if (args.regions !== undefined) body.region_ids = await resolveRegionIds(args.regions);
  if (args.collection_ids !== undefined) {
    for (const id of args.collection_ids) {
      const collection = await getCollection(id);
      // A collection this person may not see reads as unknown.
      if (!collection || !collectionRights(principal, collection).see) throw new ToolRefusal(`No collection has the id ${id}.`);
      if (collection.request_id) throw new ToolRefusal(`“${collection.name}” holds files sent for a request. Pick another collection.`);
    }
    body.collection_ids = args.collection_ids;
  }
  return body;
}

function uploadLinkPreview(input: Partial<UploadLinkInput>) {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.active !== undefined ? { status: input.active ? "open" : "paused" } : {}),
    ...(input.access_mode !== undefined ? { who_can_use: UPLOAD_MODE_WORDS[input.access_mode] } : {}),
    ...(input.invite_emails?.length ? { invited: input.invite_emails } : {}),
    ...(input.expires_at !== undefined ? { expires_at: input.expires_at ?? "Never" } : {}),
    ...(input.require_creator !== undefined ? { require_creator: input.require_creator } : {}),
    ...(input.auto_approve !== undefined ? { auto_approve: input.auto_approve } : {}),
    ...(input.shared_gallery !== undefined ? { shared_gallery: input.shared_gallery } : {}),
    ...(input.allowed_mime_prefixes !== undefined ? { file_types: input.allowed_mime_prefixes.length ? input.allowed_mime_prefixes : "any" } : {}),
    ...(input.max_file_size_bytes !== undefined ? { max_file_size: input.max_file_size_bytes ? sizeWords(input.max_file_size_bytes) : "ALMDAM's limit" } : {}),
    ...(input.max_file_count !== undefined ? { max_files: input.max_file_count ?? "ALMDAM's limit" } : {}),
    ...(input.collectionIds?.length ? { collections: input.collectionIds.length } : {}),
    ...(input.regionIds?.length ? { regions: input.regionIds.length } : {}),
  };
}

/** Region names or ids → ids. Unknown names are refused with the list (none before the migration). */
async function resolveRegionIds(names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const regions = await listRegions();
  const out: string[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const value = raw.trim();
    const match = regions.find((r) => r.id === value.toLowerCase() || r.name.toLowerCase() === value.toLowerCase());
    if (match) {
      if (!out.includes(match.id)) out.push(match.id);
    } else if (value) unknown.push(value);
  }
  if (unknown.length > 0) {
    const known = regions.map((r) => r.name).slice(0, 60).join(", ");
    throw new ToolRefusal(
      known
        ? `Unknown region: ${unknown.join(", ")}. Regions are: ${known}.`
        : `Unknown region: ${unknown.join(", ")}. No regions are set up yet (Settings → Library → Regions).`,
    );
  }
  return out;
}

/** "Require who made this" turned on before its migration: a plain refusal, nothing saved. */
async function savingUploadLink<T>(save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (error) {
    if (isLinkMigrationRefusal(error)) throw new ToolRefusal(error.message);
    throw error;
  }
}

const UPLOAD_LINK_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("list_upload_links", {
    title: "List upload links",
    description: [
      "Outside upload links (Admin → Upload links): links people outside ALMDAM use to send files. Each shows its address, whether it is open, paused, or expired, who can use it, its expiry, and its settings. Passwords are never shown.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      const links = await listUploadLinks();
      return {
        data: {
          links: (await Promise.all(links.map((link) => visibleLink(ctx, link)))).map((link) => uploadLinkView(ctx, link)),
          note: "Do not post these addresses anywhere public. Anyone who has an open link can send files.",
        },
      };
    },
  }),

  reviewTool("create_upload_link", {
    title: "Create an upload link",
    description: [
      "Creates an outside upload link, like New link in Admin → Upload links. People who have it can send files without an ALMDAM account; their files wait in Review (auto-approve only applies while the photo-release checklist is off).",
      "Always asks to confirm first. Choose who can use it (anyone with the link, a password, or invited emails), an expiry, limits, and where files go.",
      `Side effects: creates a link people outside ALMDAM can use. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINK,
    input: {
      name: z.string().min(1).max(120).describe("Name staff see, like \"Bayside fall festival\"."),
      expires_on: dateField.optional().describe("First day the link stops working (YYYY-MM-DD, UTC)."),
      expires_in_days: z.number().int().min(1).max(365).optional().describe("Or: stop working after this many days."),
      max_file_size_mb: z.number().int().min(1).max(102400).optional().describe("Largest file allowed, in MB."),
      max_files: z.number().int().min(1).max(10000).optional().describe("Most files per visit."),
      ...uploadLinkFields,
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const parsed = parseUploadLinkBody(await uploadLinkBody(args, ctx.principal), false);
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const accessError = accessFieldsError(parsed.input);
      if (accessError) throw new ToolRefusal(accessError);
      // Files from the link go into these collections: only ones this person may add files to.
      const collectionError = await uploadLinkCollectionsRefusal(ctx.principal, parsed.input.collectionIds ?? []);
      if (collectionError) throw new ToolRefusal(collectionError);
      const input = completeUploadLinkInput(parsed.input);
      const preview = await confirmOrPreview(
        ctx,
        "create_upload_link",
        args as Record<string, unknown>,
        {
          ...uploadLinkPreview(input),
          effects: "Creates a link people outside ALMDAM can use to send files. Their files wait in Review.",
        },
        confirmReasons("create_upload_link"),
      );
      if (preview) return preview;
      const link = await savingUploadLink(() => createUploadLink(input));
      const creatorChange = requireCreatorAudit(null, link.require_creator);
      logAudit({
        actorUserId: ctx.principal.userId,
        actorEmail: ctx.principal.email,
        action: "upload_link.create",
        entityType: "upload_link",
        entityId: link.id,
        summary: buildAuditSummary({ action: "upload_link.create", actorEmail: ctx.principal.email, detail: creatorChange?.detail }),
        ...(creatorChange ? { after: creatorChange.after } : {}),
      });
      return { data: { status: "created", link: uploadLinkView(ctx, await visibleLink(ctx, link)), note: "Share the address only with the people who should send files." } };
    },
  }),

  reviewTool("update_upload_link", {
    title: "Edit, pause, or reopen an upload link",
    description: [
      "Changes an outside upload link, like editing it in Admin → Upload links. paused: true stops new uploads at once (paused: false reopens it). Leave a field out to keep it; expires_on null removes the expiry.",
      "Asks to confirm first when the change lets more people send files, for longer, or with less review: reopening, a later or no expiry, removing the password or invite list, more invitees, auto-approve, the shared gallery, more file types, or higher limits. Pausing and narrowing do not ask.",
      `Side effects: changes the link for everyone who has it. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINK_CHANGE,
    input: {
      link_id: z.string().uuid().describe("Upload link id from list_upload_links."),
      name: z.string().min(1).max(120).optional(),
      paused: z.boolean().optional().describe("true pauses the link; false reopens it."),
      expires_on: dateField.nullable().optional().describe("First day the link stops working (YYYY-MM-DD, UTC), or null for no expiry."),
      expires_in_days: z.number().int().min(1).max(365).optional(),
      max_file_size_mb: z.number().int().min(1).max(102400).nullable().optional().describe("Largest file in MB, or null for ALMDAM's limit."),
      max_files: z.number().int().min(1).max(10000).nullable().optional().describe("Most files per visit, or null for ALMDAM's limit."),
      ...uploadLinkFields,
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const existing = await getUploadLink(args.link_id);
      if (!existing) throw new ToolRefusal("No upload link has that id.");
      const parsed = parseUploadLinkBody(await uploadLinkBody(args, ctx.principal), true);
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      if (Object.keys(parsed.input).length === 0) throw new ToolRefusal("Nothing to change. Give at least one field.");
      const accessError = accessFieldsError(parsed.input, existing);
      if (accessError) throw new ToolRefusal(accessError);
      if (parsed.input.collectionIds) {
        const existingIds = existing.collections.map((collection) => collection.id);
        const collectionError = await uploadLinkCollectionsRefusal(ctx.principal, parsed.input.collectionIds, existingIds);
        if (collectionError) throw new ToolRefusal(collectionError);
        // Collections this person cannot see stay on the link.
        parsed.input.collectionIds = await keepHiddenLinkCollections(ctx.principal, parsed.input.collectionIds, existingIds);
      }
      const after = uploadLinkState({
        active: parsed.input.active ?? existing.active,
        expires_at: parsed.input.expires_at !== undefined ? parsed.input.expires_at : existing.expires_at,
        access_mode: parsed.input.access_mode ?? existing.access_mode,
        invite_emails: parsed.input.invite_emails ?? existing.invite_emails,
        auto_approve: parsed.input.auto_approve ?? existing.auto_approve,
        shared_gallery: parsed.input.shared_gallery ?? existing.shared_gallery,
        allowed_mime_prefixes: parsed.input.allowed_mime_prefixes ?? existing.allowed_mime_prefixes,
        max_file_size_bytes: parsed.input.max_file_size_bytes !== undefined ? parsed.input.max_file_size_bytes : existing.max_file_size_bytes,
        max_file_count: parsed.input.max_file_count !== undefined ? parsed.input.max_file_count : existing.max_file_count,
      });
      const widens = uploadLinkWidening(uploadLinkState(existing), after);
      const reasons = confirmReasons("update_upload_link", { widens });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "update_upload_link",
          args as Record<string, unknown>,
          { link: existing.name, changes: uploadLinkPreview(parsed.input), url: url(ctx, `/u/${existing.token}`) },
          reasons,
        );
        if (preview) return preview;
      }
      const link = await savingUploadLink(() => updateUploadLink(existing.id, parsed.input));
      if (!link) throw new ToolRefusal("No upload link has that id.");
      const action = existing.active && !link.active ? "upload_link.revoke" : "upload_link.edit";
      const creatorChange = requireCreatorAudit(existing.require_creator, link.require_creator);
      logAudit({
        actorUserId: ctx.principal.userId,
        actorEmail: ctx.principal.email,
        action,
        entityType: "upload_link",
        entityId: link.id,
        summary: buildAuditSummary({ action, actorEmail: ctx.principal.email, detail: creatorChange?.detail }),
        ...(creatorChange ? { before: creatorChange.before, after: creatorChange.after } : {}),
      });
      return { data: { status: "saved", link: uploadLinkView(ctx, await visibleLink(ctx, link)) } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Request links
// ---------------------------------------------------------------------------

function requestLinkView(ctx: ToolContext, link: RequestLinkRow) {
  const status = requestLinkStatus(link);
  return {
    id: link.id,
    name: link.name,
    facility: link.facility_name,
    status: status === "revoked" ? "closed" : status === "expired" ? "expired" : "open",
    who_can_use: link.access_mode === "password" ? "Anyone with the link and the password" : "Anyone with the link",
    expires_at: link.expires_at,
    created_by: link.created_by_email,
    created_at: link.created_at,
    ...(status === "active" ? { url: url(ctx, `/r/${link.token}`) } : {}),
  };
}

const REQUEST_LINK_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("list_request_links", {
    title: "List request links",
    description: [
      "Public request links (Requests → Request links): forms people outside ALMDAM use to ask the marketing team for files. Shows each link's name, facility, status, who can use it, and its address while open. Passwords are never shown.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      const links = await listRequestLinks();
      return { data: { links: links.map((link) => requestLinkView(ctx, link)), manage_url: url(ctx, "/requests/links") } };
    },
  }),

  reviewTool("create_request_link", {
    title: "Create a request link",
    description: [
      "Creates a public request form link, like Request links in ALMDAM. People who have it can send requests without an account (up to 10 an hour from one place); approvers are notified.",
      "Request links cannot be edited after they are made, the same as in ALMDAM: close one and make a new one to change it. Always asks to confirm first.",
      `Side effects: creates a link people outside ALMDAM can use. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINK,
    input: {
      name: z.string().min(1).max(120).describe("Name staff see, like \"Bayside family requests\"."),
      facility: z.string().max(120).optional().describe("Facility name or id the requests are for."),
      who_can_use: z.enum(["anyone_with_link", "password"]).optional().describe("anyone_with_link (default) or password."),
      password: z.string().min(8).max(200).optional().describe("Needed for who_can_use = password (at least 8 characters)."),
      expires_on: dateField.optional().describe("First day the link stops working (YYYY-MM-DD, UTC)."),
      expires_in_days: z.number().int().min(1).max(365).optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const facilityIds = args.facility ? (await resolveFacilityIds([args.facility])).filter((id) => id !== "null") : [];
      const parsed = parseRequestLinkBody({
        name: args.name,
        facility_id: facilityIds[0] ?? "",
        access_mode: args.who_can_use === "password" ? "password" : "open",
        password: args.password ?? "",
        expires_at: linkExpiry(args) ?? "",
      });
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const preview = await confirmOrPreview(
        ctx,
        "create_request_link",
        args as Record<string, unknown>,
        {
          name: parsed.input.name,
          facility: args.facility ?? "None",
          who_can_use: parsed.input.access_mode === "password" ? "Anyone with the link and the password" : "Anyone with the link",
          expires_at: parsed.input.expires_at ?? "Never",
          effects: "Creates a public form for requests. Approvers are notified of each request.",
        },
        confirmReasons("create_request_link"),
      );
      if (preview) return preview;
      try {
        const link = await createRequestLink(parsed.input, { id: ctx.principal.userId, email: ctx.principal.email });
        return { data: { status: "created", link: requestLinkView(ctx, link), note: "Share the address only with the people who should use it." } };
      } catch (error) {
        if (pgErrorCode(error) === "23503") throw new ToolRefusal("Facility is not valid.");
        throw error;
      }
    },
  }),

  reviewTool("close_request_link", {
    title: "Close a request link",
    description: [
      "Closes a public request link for good, like Revoke in Request links. Requests already sent stay. It cannot be reopened; make a new link instead. Always asks to confirm first.",
      `Side effects: the link stops working for everyone. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: { link_id: z.string().uuid().describe("Request link id from list_request_links."), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const link = (await listRequestLinks()).find((row) => row.id === args.link_id);
      if (!link) throw new ToolRefusal("No request link has that id.");
      if (!link.active) throw new ToolRefusal("That request link is already closed.");
      const preview = await confirmOrPreview(
        ctx,
        "close_request_link",
        args as Record<string, unknown>,
        { link: link.name, facility: link.facility_name ?? "None", effects: "The link stops working for everyone who has it. Requests already sent stay." },
        confirmReasons("close_request_link"),
      );
      if (preview) return preview;
      const closed = await revokeRequestLink(link.id, { id: ctx.principal.userId, email: ctx.principal.email });
      if (!closed) throw new ToolRefusal("No request link has that id.");
      return { data: { status: "closed", link: requestLinkView(ctx, closed) } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Photo releases
// ---------------------------------------------------------------------------

const RELEASE_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("link_release", {
    title: "Attach a photo release to a file",
    description: [
      "Links a signed photo release to a file, like Link a photo release on the file page or in Review. Only an active release can be linked. Use list_releases to find it by facility and dates; names are never shown to AI apps, so ask the person which release covers the people in the photo.",
      "Linking does not finish the privacy checklist: a person still answers it (set_privacy_check), and Approve needs the release's signed form uploaded.",
      `Side effects: links the release; if it later expires or is withdrawn, the file becomes Restricted. ${RECORDED}`,
    ].join("\n"),
    annotations: ADDS,
    input: {
      release_id: z.string().uuid().describe("Release id from list_releases."),
      asset_id: z.string().uuid().describe("The file the release covers."),
    },
    run: async (args, ctx) => {
      try {
        await linkReleaseToAsset(args.release_id, args.asset_id, ctx.principal.email);
      } catch (error) {
        if (error instanceof ReleaseError) throw new ToolRefusal(error.message);
        throw error;
      }
      logAudit({
        actorUserId: ctx.principal.userId,
        actorEmail: ctx.principal.email,
        action: "release.link",
        entityType: "release",
        entityId: args.release_id,
        assetId: args.asset_id,
        summary: buildAuditSummary({ action: "release.link", actorEmail: ctx.principal.email }),
      });
      const gate = await privacyGateForAsset(args.asset_id);
      return {
        assetId: args.asset_id,
        data: {
          status: "linked",
          checklist_complete: gate.canApprove,
          ...(gate.blockers.length > 0 ? { still_needed: gate.blockers } : {}),
          page_url: filePage(ctx, args.asset_id),
        },
      };
    },
  }),

  reviewTool("unlink_release", {
    title: "Detach a photo release from a file",
    description: [
      "Removes a photo release from a file, like Unlink on the file page. If the release has already expired or was withdrawn, the file is restricted first, so detaching never lifts that.",
      "Always asks to confirm first. A file with identifiable people then needs another active release before it can be approved.",
      `Side effects: changes what Approve needs for the file. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: {
      release_id: z.string().uuid(),
      asset_id: z.string().uuid(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const linked = ((await listAssetReleases([args.asset_id]))[args.asset_id] ?? []).find((release) => release.id === args.release_id);
      if (!linked) throw new ToolRefusal("That release is not linked to this file.");
      const asset = await getAsset(args.asset_id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      const preview = await confirmOrPreview(
        ctx,
        "unlink_release",
        args as Record<string, unknown>,
        {
          file: asset.filename,
          release: linkedReleaseView(linked, utcToday()),
          effects:
            linked.status === "active"
              ? "The file loses this release. If it shows identifiable people, Approve needs another active release."
              : `This release is ${linked.status}. The file is restricted first, and stays restricted until someone lifts it.`,
        },
        confirmReasons("unlink_release"),
      );
      if (preview) return preview;
      const removed = await unlinkReleaseFromAsset(args.release_id, args.asset_id, ctx.principal.email);
      if (!removed) throw new ToolRefusal("That release is not linked to this file.");
      logAudit({
        actorUserId: ctx.principal.userId,
        actorEmail: ctx.principal.email,
        action: "release.unlink",
        entityType: "release",
        entityId: args.release_id,
        assetId: args.asset_id,
        summary: buildAuditSummary({ action: "release.unlink", actorEmail: ctx.principal.email }),
      });
      const release = await getRelease(args.release_id);
      return {
        assetId: args.asset_id,
        data: { status: "unlinked", release_status: release?.status ?? null, page_url: filePage(ctx, args.asset_id) },
      };
    },
  }),
];

// ---------------------------------------------------------------------------
// Share links (/s share links and /c gallery links)
// ---------------------------------------------------------------------------

type FoundLink =
  | { kind: "share"; link: LibraryShareLink }
  | { kind: "gallery"; link: CollectionShareLink };

function galleryStatus(link: CollectionShareLink, now = Date.now()): "active" | "expired" | "off" {
  if (!link.active) return "off";
  if (link.expires_at && new Date(link.expires_at).getTime() <= now) return "expired";
  return "active";
}

function shareLinkView(ctx: ToolContext, found: FoundLink) {
  if (found.kind === "share") {
    const link = found.link;
    return {
      id: link.id,
      kind: "share link",
      url: url(ctx, `/s/${link.token}`),
      status: libraryShareStatus(link),
      who_can_open: whoCanOpenWords(link.viewer_access, link.allowed_emails, link.allowed_min_role),
      delivery: link.access_mode === "watermarked" ? `Watermarked, view only (${link.watermark_style}, “${link.watermark_text ?? ""}”)` : "Full files",
      expires_at: link.expires_at,
      opens: link.open_count,
      created_by: link.created_by_email,
      created_at: link.created_at,
      ...(link.revoked_at ? { revoked_at: link.revoked_at } : {}),
    };
  }
  const link = found.link;
  return {
    id: link.id,
    kind: "gallery link",
    url: url(ctx, `/c/${link.token}`),
    status: galleryStatus(link),
    who_can_open: whoCanOpenWords(galleryGate(link.access_mode), link.allowed_emails ?? [], link.allowed_min_role ?? null),
    downloads: link.allow_download ? "Visitors can download a ZIP" : "View only",
    expires_at: link.expires_at,
    opens: link.open_count ?? 0,
    created_by: link.created_by_email ?? null,
    created_at: link.created_at,
  };
}

function shareState(found: FoundLink): ShareLinkState {
  if (found.kind === "share") {
    const link = found.link;
    return {
      active: link.active,
      gate: link.viewer_access,
      allowedEmails: link.allowed_emails,
      allowedMinRole: link.allowed_min_role,
      expiresAt: link.expires_at,
      delivery: link.access_mode,
    };
  }
  const link = found.link;
  return {
    active: link.active,
    gate: galleryGate(link.access_mode),
    allowedEmails: link.allowed_emails ?? [],
    allowedMinRole: link.allowed_min_role ?? null,
    expiresAt: link.expires_at,
    allowDownload: link.allow_download,
  };
}

async function findShareLink(collectionId: string, linkId: string): Promise<FoundLink> {
  const share = await getLibraryShareLink(collectionId, linkId);
  if (share) return { kind: "share", link: share };
  const gallery = await getShareLinkForCollection(collectionId, linkId);
  if (gallery) return { kind: "gallery", link: gallery };
  throw new ToolRefusal("No share or gallery link with that id belongs to this collection. Use list_share_links.");
}

async function auditPerAsset(
  ctx: ToolContext,
  collectionId: string,
  action: "share_link.create" | "share_link.revoke" | "gallery_link.create" | "gallery_link.revoke" | "gallery_link.edit",
  linkId: string,
): Promise<void> {
  const assetIds = await listCollectionAssetIds(collectionId);
  const targets = assetIds.length > 0 ? assetIds : [null];
  logAudit(
    targets.map((assetId) => ({
      actorUserId: ctx.principal.userId,
      actorEmail: ctx.principal.email,
      action,
      entityType: action.startsWith("share_link") ? ("share_link" as const) : ("gallery_link" as const),
      entityId: linkId,
      assetId,
      summary: buildAuditSummary({ action, actorEmail: ctx.principal.email }),
    })),
  );
}

const shareAccessFields = {
  who_can_open: z.enum(LINK_OPENERS).optional().describe("anyone_with_link, password, or signed_in (ALMDAM people only)."),
  password: z.string().min(8).max(200).optional().describe("For who_can_open = password (at least 8 characters). Never shown again."),
  allowed_emails: z.array(z.email().max(254)).max(50).optional().describe("signed_in only: these people may open it."),
  allowed_min_role: z.enum(["viewer", "contributor", "approver", "admin"]).nullable().optional().describe("signed_in only: anyone with this role or higher."),
};

/**
 * The collection for a share-link tool: one this person may see (else it reads as unknown) and
 * make links on (Full access to it, View Collections on one open to everyone, or an admin;
 * lib/collection-access-rules.ts).
 */
async function shareCollectionFor(ctx: ToolContext, collectionId: string) {
  const collection = await getCollection(collectionId);
  const rights = collection ? collectionRights(ctx.principal, collection) : null;
  if (!collection || !rights?.see) throw new ToolRefusal("No collection has that id.");
  if (!rights.share) throw new ToolRefusal("Share and gallery links on this collection need Full access to it. Ask an admin in ALMDAM.");
  return collection;
}

const SHARE_TOOLS: readonly AnyToolSpec[] = [
  reviewTool("list_share_links", {
    title: "List a collection's share links",
    description: [
      "Share links (/s, full files with downloads, or watermarked and view only) and gallery links (/c) of one collection, as on the collection page: address, status, who can open it, delivery or downloads, expiry, and how many times it was opened. Passwords are never shown.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { collection_id: z.string().uuid().describe("Collection id from list_collections.") },
    run: async (args, ctx) => {
      const collection = await shareCollectionFor(ctx, args.collection_id);
      const [shares, detail] = await Promise.all([listLibraryShareLinks(collection.id), getCollectionDetail(collection.id)]);
      return {
        data: {
          collection: collection.name,
          ...(collection.request_id ? { request_delivery: "These links were sent for a request. Manage them from the request page." } : {}),
          share_links: shares.map((link) => shareLinkView(ctx, { kind: "share", link })),
          gallery_links: (detail?.share_links ?? []).map((link) => shareLinkView(ctx, { kind: "gallery", link })),
          note: "Do not post these addresses anywhere public.",
        },
      };
    },
  }),

  reviewTool("create_share_link", {
    title: "Create a share link",
    description: [
      "Creates a link to a collection's approved files for people outside ALMDAM, like the collection page. kind \"share\" (default) is a /s link with full files and downloads, or watermarked and view only (no downloads); kind \"gallery\" is a /c gallery page, view only unless allow_download is true.",
      "Only approved files show. Pending, rejected, restricted, archived, and expired files never do, and files whose photo release ended are restricted first. Choose who can open it (anyone with the link by default, a password, or signed-in ALMDAM people) and an optional expiry.",
      "Always asks to confirm first, with how many files the link would show.",
      `Side effects: creates a link people outside ALMDAM can open. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINK,
    input: {
      collection_id: z.string().uuid(),
      kind: z.enum(["share", "gallery"]).optional().describe("share (default) or gallery."),
      delivery: z.enum(["full", "watermarked"]).optional().describe("share links: full files with downloads (default), or watermarked and view only (no downloads)."),
      watermark_text: z.string().max(40).optional().describe("Watermarked only. Default “Autumn Lake”."),
      watermark_position: z.enum(["ne", "nw", "se", "sw"]).optional(),
      watermark_style: z.enum(["corner", "cover", "tiled"]).optional(),
      allow_download: z.boolean().optional().describe("gallery links: visitors may download a ZIP. Default false."),
      expires_on: dateField.optional().describe("First day the link stops working (YYYY-MM-DD, UTC)."),
      expires_in_days: z.number().int().min(1).max(365).optional(),
      ...shareAccessFields,
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const collection = await shareCollectionFor(ctx, args.collection_id);
      if (collection.request_id) throw new ToolRefusal("That collection holds files sent for a request. Its link is managed from the request page.");
      const kind = args.kind ?? "share";
      const expiresAt = linkExpiry(args);
      const opener = args.who_can_open ?? "anyone_with_link";
      const gate = gateFromOpener(opener);
      const emails = gate === "login" ? (args.allowed_emails ?? []) : [];
      const minRole = gate === "login" ? (args.allowed_min_role ?? null) : null;
      const accessFlags = shareAccessFlags(ctx.flags);
      let createShare: () => Promise<FoundLink>;
      let deliveryWords: string;
      if (kind === "share") {
        if (args.allow_download !== undefined) throw new ToolRefusal("allow_download is for gallery links. Share links always offer downloads in the chosen delivery.");
        const record = {
          ...fulfilShareRecord({ ...args, who_can_open: opener, allowed_emails: emails, allowed_min_role: minRole ?? undefined }),
          expires_at: expiresAt ?? null,
        };
        const share = parseLibraryShareBody(record);
        if ("error" in share) throw new ToolRefusal(share.error);
        const access = parseShareAccessBody(record, { ...accessFlags, requirePassword: true, defaultGate: "link" });
        if ("error" in access) throw new ToolRefusal(access.error);
        deliveryWords = share.input.access_mode === "watermarked" ? `Watermarked, view only (“${share.input.watermark_text}”)` : "Full files";
        createShare = async () => {
          try {
            const link = await createLibraryShareLink(collection.id, share.input, ctx.principal.email, {
              gate: access.input.gate,
              password: access.input.password,
              allowedEmails: access.input.allowedEmails,
              allowedMinRole: access.input.allowedMinRole,
            });
            return { kind: "share", link };
          } catch (error) {
            if (error instanceof ShareAccessSchemaError) throw new ToolRefusal("Share link access is not available yet.");
            throw error;
          }
        };
      } else {
        if (args.delivery || args.watermark_text || args.watermark_position || args.watermark_style) {
          throw new ToolRefusal("Gallery links show files as they are. Delivery and watermarks are for share links (kind \"share\").");
        }
        const parsed = parseShareBody(
          {
            viewer_access: gate,
            password: args.password ?? "",
            allowed_emails: emails,
            allowed_min_role: minRole ?? "",
            expires_at: expiresAt ?? "",
            allow_download: args.allow_download === true,
          },
          accessFlags,
        );
        if ("error" in parsed) throw new ToolRefusal(parsed.error);
        deliveryWords = parsed.input.allow_download ? "Gallery; visitors can download a ZIP" : "Gallery; view only";
        createShare = async () => {
          try {
            return { kind: "gallery", link: await createShareLink(collection.id, parsed.input, ctx.principal.email) };
          } catch (error) {
            if (error instanceof Error && error.message === "SHARE_ACCESS_UNAVAILABLE") throw new ToolRefusal("Share link access is not available yet.");
            throw error;
          }
        };
      }
      await Promise.all([enforceAssetExpiry({ collectionId: collection.id }), enforceReleaseRestrictions({ collectionId: collection.id })]);
      const detail = await getCollectionDetail(collection.id);
      const members = detail?.assets ?? [];
      const shown = members.filter((asset) => (kind === "share" ? isLibraryShareAssetEligible(asset) : isGalleryShareAssetEligible(asset)));
      const preview = await confirmOrPreview(
        ctx,
        "create_share_link",
        args as Record<string, unknown>,
        {
          collection: collection.name,
          kind: kind === "share" ? "Share link (/s)" : "Gallery link (/c)",
          files_shown: shown.length,
          file_names: names(shown),
          ...(members.length > shown.length ? { not_shown: `${members.length - shown.length} files that are not approved, or have expired, stay out.` } : {}),
          delivery: deliveryWords,
          who_can_open: whoCanOpenWords(gate, emails, minRole),
          expires: expiresAt ?? "Never",
        },
        confirmReasons("create_share_link"),
      );
      if (preview) return preview;
      const created = await createShare();
      await auditPerAsset(ctx, collection.id, created.kind === "share" ? "share_link.create" : "gallery_link.create", created.link.id);
      return {
        data: {
          status: "created",
          link: shareLinkView(ctx, created),
          note: "Share the address only with the people it is for.",
        },
      };
    },
  }),

  reviewTool("update_share_link", {
    title: "Change who can open a share link",
    description: [
      "Changes who can open a share or gallery link, like the collection page: anyone with the link, a password, or signed-in ALMDAM people (with an optional list of emails and a minimum role). password sets a new password; generate_password makes one and returns it once. turn_back_on reopens a gallery link that was turned off.",
      "Expiry, delivery, and downloads are set when a link is made and cannot be changed afterwards, the same as in ALMDAM: revoke it and make a new one. Changing the password signs out everyone who used the old one.",
      "Asks to confirm first when the change lets more people in: removing the password or sign-in, widening the sign-in list, or turning a gallery link back on.",
      `Side effects: changes the link for everyone who has it. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINK_CHANGE,
    input: {
      collection_id: z.string().uuid(),
      link_id: z.string().uuid().describe("Link id from list_share_links."),
      ...shareAccessFields,
      generate_password: z.boolean().optional().describe("Make a new random password (password links only). It is returned once."),
      turn_back_on: z.boolean().optional().describe("Gallery links only: turn a link that was turned off back on."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const collection = await shareCollectionFor(ctx, args.collection_id);
      if (collection.request_id) throw new ToolRefusal("This link was sent for a request. Change it from the request page, or revoke it with revoke_share_link.");
      const found = await findShareLink(collection.id, args.link_id);
      const before = shareState(found);
      const accessEdit =
        args.who_can_open !== undefined || args.allowed_emails !== undefined || args.allowed_min_role !== undefined || args.password !== undefined || args.generate_password === true;
      if (!accessEdit && args.turn_back_on !== true) throw new ToolRefusal("Nothing to change. Give who_can_open, a password, the sign-in list, or turn_back_on.");
      if (args.turn_back_on && found.kind === "share") {
        throw new ToolRefusal("A revoked share link cannot be turned back on. Make a new one with create_share_link.");
      }
      if (args.turn_back_on && accessEdit) throw new ToolRefusal("Turn the link back on in one call, and change who can open it in another.");
      if (args.password !== undefined && args.generate_password) throw new ToolRefusal("Give a password or generate_password, not both.");
      if (found.kind === "share" && !found.link.active) throw new ToolRefusal("This share link was revoked. Make a new one instead.");

      if (args.turn_back_on) {
        if (found.link.active) throw new ToolRefusal("This gallery link is already on.");
        const reasons = confirmReasons("update_share_link", { widens: shareLinkWidening(before, { ...before, active: true }) });
        const preview = await confirmOrPreview(
          ctx,
          "update_share_link",
          args as Record<string, unknown>,
          { collection: collection.name, link: shareLinkView(ctx, found), change: "Turn the gallery link back on" },
          reasons,
        );
        if (preview) return preview;
        const link = await setShareLinkActive(collection.id, found.link.id, true);
        if (!link) throw new ToolRefusal("No gallery link has that id.");
        await auditPerAsset(ctx, collection.id, "gallery_link.edit", link.id);
        return { data: { status: "turned_on", link: shareLinkView(ctx, { kind: "gallery", link }) } };
      }

      const gate = args.who_can_open ? gateFromOpener(args.who_can_open) : before.gate;
      const newPassword = args.generate_password ? generateSharePassword() : (args.password ?? null);
      if (newPassword !== null && gate !== "password") throw new ToolRefusal("This link does not use a password. Set who_can_open to password to add one.");
      if (newPassword !== null) {
        const problem = sharePasswordError(newPassword);
        if (problem) throw new ToolRefusal(problem);
      }
      // Like the collection page: the sign-in list goes with sign-in links, and a password-only
      // change keeps whatever is stored.
      const keepList = gate === "login" || gate === before.gate;
      const access = parseShareAccessBody(
        {
          viewer_access: gate,
          password: newPassword ?? "",
          allowed_emails: args.allowed_emails ?? (keepList ? before.allowedEmails : []),
          allowed_min_role: (args.allowed_min_role !== undefined ? args.allowed_min_role : keepList ? before.allowedMinRole : null) ?? "",
        },
        { ...shareAccessFlags(ctx.flags), requirePassword: false, defaultGate: before.gate },
      );
      if ("error" in access) throw new ToolRefusal(access.error);
      const hasPassword = found.link.has_password;
      if (access.input.gate === "password" && !access.input.password && !hasPassword) {
        throw new ToolRefusal("Password is required for password-protected links.");
      }
      const after: ShareLinkState = {
        ...before,
        gate: access.input.gate,
        allowedEmails: access.input.allowedEmails,
        allowedMinRole: access.input.allowedMinRole,
      };
      const reasons = confirmReasons("update_share_link", { widens: shareLinkWidening(before, after) });
      if (reasons.length > 0) {
        const preview = await confirmOrPreview(
          ctx,
          "update_share_link",
          args as Record<string, unknown>,
          {
            collection: collection.name,
            link: shareLinkView(ctx, found),
            who_can_open_now: whoCanOpenWords(before.gate, before.allowedEmails, before.allowedMinRole),
            who_could_open: whoCanOpenWords(after.gate, after.allowedEmails, after.allowedMinRole),
          },
          reasons,
        );
        if (preview) return preview;
      }
      const update = {
        gate: access.input.gate,
        passwordHash: access.input.password ? hashPassword(access.input.password) : null,
        bumpPassword: Boolean(access.input.password),
        allowedEmails: access.input.allowedEmails,
        allowedMinRole: access.input.allowedMinRole,
      };
      const updated: FoundLink | null =
        found.kind === "share"
          ? await updateLibraryShareAccess(collection.id, found.link.id, update).then((link) => (link ? { kind: "share" as const, link } : null))
          : await updateGalleryShareAccess(collection.id, found.link.id, update).then((link) => (link ? { kind: "gallery" as const, link } : null));
      if (!updated) throw new ToolRefusal("No link with that id belongs to this collection.");
      if (access.input.password) {
        logAudit({
          actorUserId: ctx.principal.userId,
          actorEmail: ctx.principal.email,
          action: "share_link.password_changed",
          entityType: updated.kind === "share" ? "share_link" : "gallery_link",
          entityId: updated.link.id,
          summary: buildAuditSummary({ action: "share_link.password_changed", actorEmail: ctx.principal.email }),
          after: { password_version: updated.link.password_version },
        });
      }
      return {
        data: {
          status: "saved",
          link: shareLinkView(ctx, updated),
          ...(args.generate_password ? { password: newPassword, password_note: "Give this password only to the people the link is for. ALMDAM does not show it again." } : {}),
        },
      };
    },
  }),

  reviewTool("revoke_share_link", {
    title: "Revoke a share link",
    description: [
      "Stops a share link (/s) or gallery link (/c) from working, like Revoke on the collection page or the request page. A share link cannot be reopened; a gallery link can be turned back on with update_share_link. Always asks to confirm first.",
      `Side effects: the link stops working for everyone who has it. ${RECORDED}`,
    ].join("\n"),
    annotations: CHANGES,
    input: { collection_id: z.string().uuid(), link_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await shareCollectionFor(ctx, args.collection_id);
      const found = await findShareLink(collection.id, args.link_id);
      if (!found.link.active) throw new ToolRefusal("That link is already off.");
      const preview = await confirmOrPreview(
        ctx,
        "revoke_share_link",
        args as Record<string, unknown>,
        {
          collection: collection.name,
          link: shareLinkView(ctx, found),
          effects: found.kind === "share" ? "The link stops working for good." : "The gallery stops working until it is turned back on.",
        },
        confirmReasons("revoke_share_link"),
      );
      if (preview) return preview;
      if (found.kind === "share") {
        const link = await revokeLibraryShareLink(collection.id, found.link.id);
        if (!link) throw new ToolRefusal("No share link has that id.");
        await auditPerAsset(ctx, collection.id, "share_link.revoke", link.id);
        return { data: { status: "revoked", link: shareLinkView(ctx, { kind: "share", link }) } };
      }
      const link = await setShareLinkActive(collection.id, found.link.id, false);
      if (!link) throw new ToolRefusal("No gallery link has that id.");
      await auditPerAsset(ctx, collection.id, "gallery_link.revoke", link.id);
      return { data: { status: "turned_off", link: shareLinkView(ctx, { kind: "gallery", link }) } };
    },
  }),
];

export const REVIEW_TOOLS: readonly AnyToolSpec[] = [
  ...QUEUE_TOOLS,
  ...DECISION_TOOLS,
  ...PRIVACY_TOOLS,
  ...EXPIRY_TOOLS,
  ...UPLOAD_LINK_TOOLS,
  ...REQUEST_LINK_TOOLS,
  ...RELEASE_TOOLS,
  ...SHARE_TOOLS,
];
