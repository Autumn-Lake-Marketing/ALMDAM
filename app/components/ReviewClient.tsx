"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import type { Asset, Facility } from "@/lib/assets";
import type { WithMedia } from "@/lib/media";
import { Check, ChevronDown, Clock, Inbox, Lock, MessageSquare, RefreshCw, Undo2, UserCheck } from "lucide-react";
import { AssetImage, AssetViewer, hasAlpha } from "@/app/components/AssetPreview";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { EnrichmentFields } from "@/app/components/EnrichmentFields";
import { AiTagChips } from "@/app/components/AiTagChips";
import { tagKey } from "@/lib/tag-list-rules";
import { FromFileReadout } from "@/app/components/FromFileReadout";
import { committedTags, formatFacilities, type EnrichmentDraft } from "@/app/components/reviewEnrichment";
import { CorePromote, type CoreKitOption, type CoreMembershipView } from "@/app/components/CorePromote";
import { CreatorPicker, creatorPayload } from "@/app/components/CreatorPicker";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { useStaffAccess } from "@/app/components/ui/AccessContext";
import { showToast } from "@/app/components/ui/ToastHost";
import { useReviewAutoRefresh } from "@/app/components/reviewRefresh";
import { ScreenBatchFooter } from "@/app/components/CollectionGrid";
import { useScreenBatches } from "@/app/components/useScreenBatches";
import { mergeReviewExtras, reviewDecisionLeavesQueue, type ReviewRowMaps } from "@/lib/review-batch-rules";
import { can, canApproveUploads } from "@/lib/access-grant-rules";
import { ILLEGIBLE_SCREEN_NOTE } from "@/lib/ai-analysis-rules";
import type { ReviewAiNote } from "@/lib/ai-tag-sync-rules";
import { canChangeCreators, creatorKey, CREATORS_REQUIRED, type AssetCreator } from "@/lib/creator-rules";
import { FILE_NAME_REQUIRED, splitFilename } from "@/lib/file-rename-rules";
import {
  batchCountLine,
  bulkApproveBlocked,
  bulkApproveWarning,
  bulkDecisionSkips,
  bulkResultLine,
  bulkToastLine,
  chunkList,
  planBulkApprove,
  REVIEW_DECISION_BATCH_MAX,
  reviewDecisionBody,
  reviewDecisionItem,
  skipReason,
  type BulkApprovePlan,
  type BulkSkip,
  type ReviewDecision,
} from "@/lib/review-bulk-rules";
import { reviewRefreshHold, reviewRowDirty } from "@/lib/review-refresh-rules";
import {
  groupReviewAssets,
  reviewBatchTitle,
  reviewBatchWhen,
  reviewFileCountLine,
  reviewGroupHref,
  reviewSourceSummary,
  reviewStatusChips,
  type ReviewGroupMode,
} from "@/lib/review-groups";
import { REJECTION_REASON_MAX } from "@/lib/rejection-reason";
import {
  REVIEW_ASK_STATE_WORD,
  reviewAskLine,
  sortReviewAsks,
  type ReviewAskState,
  type ReviewAskView,
} from "@/lib/review-request-rules";
import { formatReviewWhen } from "@/lib/review-groups";
import { parsePurgedAt } from "@/lib/rejected-purge";
import { RejectedRetentionNotice } from "@/app/components/RejectedRetention";
import {
  aiSuggestsPeople,
  type LinkedReleaseView,
  type PrivacyState,
  type ReleaseOption,
} from "@/lib/photo-release-rules";
import { PrivacyChecklist, gateFor } from "@/app/components/releases/PrivacyChecklist";
import {
  IDENTIFIABLE_FACE_CHIP,
  PHI_CATEGORY_LABELS,
  type PhiAssetView,
} from "@/lib/ai-analysis-rules";

type ReviewAsset = WithMedia<Asset>;

function draftFrom(asset: ReviewAsset): EnrichmentDraft {
  return { facilityIds: asset.facilities.map((f) => f.id), tags: [...asset.tags], tagInput: "" };
}

const keyOfCreator = (c: AssetCreator) => creatorKey({ userId: c.user_id, email: c.email, name: c.name });

/** Checkerboard only behind see-through files (the stored flag when known, else the file type); grey otherwise. */
function thumbMatte(asset: { mime_type: string; filename: string; has_alpha?: boolean | null }): "checker" | "subtle" {
  if (asset.has_alpha === false) return "subtle";
  return asset.has_alpha === true || hasAlpha(asset.mime_type, asset.filename) ? "checker" : "subtle";
}

const PHI_TICK_NEEDED = "Possible PHI not checked yet: tick “I checked the flagged areas”.";
const CHECKLIST_NEEDED = "The privacy checklist is not finished.";

/** Rows scroll into view below the sticky batch bar. */
const ROW_SCROLL_MARGIN = "scroll-mt-[calc(var(--header-h)+7rem)]";

export function ReviewClient({
  assets: firstAssets,
  batch,
  facilities,
  kits = [],
  memberships: firstMemberships = {},
  releasesByAsset: firstReleases = {},
  privacyByAsset: firstPrivacy = {},
  releaseOptions = [],
  today,
  releasesEnabled = true,
  checklistRequired = true,
  coreEnabled = true,
  bulkEnabled = true,
  rejectedAutoDelete = false,
  phiByAsset: firstPhi = {},
  ocrEnabled = false,
  groupMode = "upload",
  view = "list",
  source = null,
  backHref = "/review",
  creatorsByAsset: firstCreators = {},
  aiNotes: firstAiNotes = {},
  stamp = "",
  stampLatest = null,
  asksByAsset: firstAsks = {},
}: {
  assets: ReviewAsset[];
  /**
   * One upload or person, a screen at a time: more rows come from `url` (`offset`, `limit`) as the
   * person scrolls (`GET /api/review/group`). Absent on the whole-queue list.
   */
  batch?: { url: string; hasMore: boolean };
  facilities: Facility[];
  kits?: CoreKitOption[];
  memberships?: Record<string, CoreMembershipView>;
  releasesByAsset?: Record<string, LinkedReleaseView[]>;
  privacyByAsset?: Record<string, PrivacyState>;
  releaseOptions?: ReleaseOption[];
  today: string;
  releasesEnabled?: boolean;
  checklistRequired?: boolean;
  coreEnabled?: boolean;
  bulkEnabled?: boolean;
  rejectedAutoDelete?: boolean;
  phiByAsset?: Record<string, PhiAssetView>;
  ocrEnabled?: boolean;
  groupMode?: ReviewGroupMode;
  view?: "list" | "files";
  source?: string | null;
  backHref?: string;
  /** Who made each file (lib/creators.ts), shown and edited on each row. */
  creatorsByAsset?: Record<string, AssetCreator[]>;
  /** Whether the AI is still reading each file, and its description for people allowed to see it. */
  aiNotes?: Record<string, ReviewAiNote>;
  /** The queue's fingerprint when this page was made (lib/review-stamp.ts). */
  stamp?: string;
  stampLatest?: string | null;
  /** Who was asked to review each file, and whether they answered (item 4; lib/review-requests.ts). */
  asksByAsset?: Record<string, ReviewAskView[]>;
}) {
  const router = useRouter();
  // The Review page itself needs the Review queue. Approve needs Approve uploads too, and labels
  // (facilities, tags, and the file name) need Edit tags; the server checks both again on every request.
  const access = useStaffAccess();
  const canEditLabels = !access || can(access, "edit_tags");
  const canApprove = !access || canApproveUploads(access);
  const [isPending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [actioned, setActioned] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, EnrichmentDraft>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [creatorDrafts, setCreatorDrafts] = useState<Record<string, AssetCreator[]>>({});
  const [phiChecked, setPhiChecked] = useState<Record<string, boolean>>({});
  const [rejects, setRejects] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState<string | null>(null);
  const [bulk, setBulk] = useState<EnrichmentDraft>({ facilityIds: [], tags: [], tagInput: "" });
  const [removedAi, setRemovedAi] = useState<Record<string, Set<string>>>({});
  const [aiErrors, setAiErrors] = useState<Record<string, string>>({});
  const [privacy, setPrivacy] = useState<Record<string, PrivacyState>>({});
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [rejectGroup, setRejectGroup] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [bulkRunning, setBulkRunning] = useState<ReviewDecision | null>(null);
  const [approvePrompt, setApprovePrompt] = useState<BulkApprovePlan | null>(null);
  const [result, setResult] = useState<{ action: ReviewDecision; done: number; skipped: BulkSkip[] } | null>(null);
  const [highlight, setHighlight] = useState<Set<string>>(new Set());
  const resultRef = useRef<HTMLDivElement>(null);

  // Rows after the first screen, and their details, as they arrive (the page's own props win).
  const [later, setLater] = useState<ReviewRowMaps>({});
  const laterRef = useRef<ReviewRowMaps>({});
  const batchUrl = batch?.url;
  const fetchBatch = useCallback(
    async (window: { offset: number; limit: number }, signal: AbortSignal) => {
      if (!batchUrl) return { items: [] as ReviewAsset[], hasMore: false };
      const res = await fetch(`${batchUrl}&offset=${window.offset}&limit=${window.limit}`, { signal });
      if (!res.ok) throw new Error(`review rows ${res.status}`);
      const data = (await res.json()) as ReviewRowMaps & { assets?: ReviewAsset[]; hasMore?: boolean };
      laterRef.current = mergeReviewExtras(laterRef.current, data);
      setLater(laterRef.current);
      return { items: Array.isArray(data.assets) ? data.assets : [], hasMore: data.hasMore === true };
    },
    [batchUrl],
  );
  const batches = useScreenBatches({ initial: firstAssets, initialHasMore: Boolean(batch?.hasMore), fetchBatch });
  const assets = batches.items;
  const first: ReviewRowMaps = {
    memberships: firstMemberships,
    releasesByAsset: firstReleases,
    privacyByAsset: firstPrivacy,
    phiByAsset: firstPhi,
    creatorsByAsset: firstCreators,
    aiNotes: firstAiNotes,
    asksByAsset: firstAsks,
  };
  const maps = mergeReviewExtras(later, first);
  const memberships = (maps.memberships ?? {}) as Record<string, CoreMembershipView>;
  const releasesByAsset = (maps.releasesByAsset ?? {}) as Record<string, LinkedReleaseView[]>;
  const privacyByAsset = (maps.privacyByAsset ?? {}) as Record<string, PrivacyState>;
  const phiByAsset = (maps.phiByAsset ?? {}) as Record<string, PhiAssetView>;
  const creatorsByAsset = (maps.creatorsByAsset ?? {}) as Record<string, AssetCreator[]>;
  const aiNotes = (maps.aiNotes ?? {}) as Record<string, ReviewAiNote>;
  const asksByAsset = (maps.asksByAsset ?? {}) as Record<string, ReviewAskView[]>;

  /** Brings a row (or the batch summary) into view below the sticky bar, once React has drawn it. */
  function scrollToRow(id: string | null) {
    window.setTimeout(() => {
      const node = (id ? document.getElementById(`review-row-${id}`) : null) ?? resultRef.current;
      node?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }

  function draftOf(asset: ReviewAsset): EnrichmentDraft {
    return drafts[asset.id] ?? draftFrom(asset);
  }
  const savedCreators = (asset: ReviewAsset) => creatorsByAsset[asset.id] ?? [];
  const creatorsOf = (asset: ReviewAsset) => creatorDrafts[asset.id] ?? savedCreators(asset);
  const baseName = (asset: ReviewAsset) => splitFilename(asset.filename).base;
  const typedName = (asset: ReviewAsset) => names[asset.id] ?? baseName(asset);
  const nameChanged = (asset: ReviewAsset) => typedName(asset).trim() !== baseName(asset).trim();
  const creatorsChanged = (asset: ReviewAsset) => {
    const draft = creatorDrafts[asset.id];
    if (!draft) return false;
    const saved = savedCreators(asset).map(keyOfCreator);
    const next = draft.map(keyOfCreator);
    return saved.length !== next.length || saved.some((key, i) => key !== next[i]);
  };
  const editsCreators = (asset: ReviewAsset) => !access || canChangeCreators(access, asset.id);

  const visible = useMemo(() => assets.filter((a) => !actioned.has(a.id)), [assets, actioned]);
  const groups = useMemo(() => groupReviewAssets(visible, groupMode), [visible, groupMode]);
  const ordered = useMemo(() => groups.flatMap((group) => group.assets), [groups]);
  const previewIndex = ordered.findIndex((asset) => asset.id === previewId);
  const preview = previewIndex >= 0 ? ordered[previewIndex] : null;
  const allSelected = visible.length > 0 && visible.every((a) => selected.has(a.id));

  /** Name, labels, or Creators changed and not saved yet (what Save changes saves). */
  function rowEdited(asset: ReviewAsset): boolean {
    const draft = draftOf(asset);
    return reviewRowDirty(
      {
        facilityIds: asset.facilities.map((f) => f.id),
        tags: asset.tags,
        filename: baseName(asset),
        creators: savedCreators(asset).map(keyOfCreator),
      },
      {
        facilityIds: draft.facilityIds,
        tags: draft.tags,
        tagInput: draft.tagInput,
        filename: typedName(asset),
        creators: creatorsOf(asset).map(keyOfCreator),
      },
    );
  }
  /** Anything typed on the row that a refresh should not move from under the person. */
  const rowDirty = (asset: ReviewAsset) => rowEdited(asset) || Boolean((rejects[asset.id] ?? "").trim());
  const dirtyRows = view === "files" ? visible.filter(rowDirty).length : 0;
  const hold = reviewRefreshHold({
    dirtyRows,
    bulkDraft: Boolean(bulk.facilityIds.length || bulk.tags.length || bulk.tagInput.trim() || rejectReason.trim()),
    bulkRunning: Boolean(bulkRunning) || savingRow !== null,
  });
  const { notice, refresh } = useReviewAutoRefresh({ stamp, latest: stampLatest, hold });

  function setDraft(id: string, next: EnrichmentDraft) {
    setDrafts((d) => ({ ...d, [id]: next }));
  }

  function forgetRow(id: string) {
    const drop = <T,>(record: Record<string, T>) => {
      if (!(id in record)) return record;
      const next = { ...record };
      delete next[id];
      return next;
    };
    setDrafts(drop);
    setNames(drop);
    setCreatorDrafts(drop);
    setRejects(drop);
    setErrors(drop);
  }

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(visible.map((a) => a.id)));
  }

  function setGroup(mode: ReviewGroupMode) {
    const url = new URL(window.location.href);
    if (mode === "person") url.searchParams.set("group", "person");
    else url.searchParams.delete("group");
    router.push(`${url.pathname}${url.search}`);
  }

  /** A row that cannot be decided as it stands (empty name or no Creator): the reason, else null. */
  function rowProblem(asset: ReviewAsset): string | null {
    if (canEditLabels && !typedName(asset).trim()) return FILE_NAME_REQUIRED;
    if (creatorDrafts[asset.id] && creatorDrafts[asset.id].length === 0) return CREATORS_REQUIRED;
    return null;
  }

  function bodyFor(asset: ReviewAsset, action: ReviewDecision, rejectionReason?: string) {
    const draft = draftOf(asset);
    return reviewDecisionBody({
      action,
      canEditLabels,
      facilityIds: draft.facilityIds,
      tags: committedTags(draft),
      filename: canEditLabels && nameChanged(asset) ? typedName(asset).trim() : null,
      creators: editsCreators(asset) && creatorsChanged(asset) ? creatorPayload(creatorsOf(asset)) : null,
      rejectionReason,
      phiChecked: phiChecked[asset.id] === true,
    });
  }

  async function decide(asset: ReviewAsset, action: ReviewDecision, rejectionReason?: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const problem = rowProblem(asset);
    if (problem) return { ok: false, reason: problem };
    try {
      const res = await fetch(`/api/review/${asset.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyFor(asset, action, rejectionReason)),
      });
      if (res.ok) return { ok: true };
      const data = (await res.json().catch(() => ({}))) as { error?: unknown; blockers?: unknown };
      return { ok: false, reason: skipReason(res.status, data) };
    } catch {
      return { ok: false, reason: "Could not reach ALMDAM. Check the connection and try again." };
    }
  }

  /**
   * One row's Approve, Restrict, or Reject: the row leaves at once, and comes back with the reason
   * (and a toast) if ALMDAM refuses. The queue is not fetched again.
   */
  async function act(asset: ReviewAsset, action: ReviewDecision, rejectionReason?: string) {
    const problem = rowProblem(asset);
    if (problem) {
      setErrors((e) => ({ ...e, [asset.id]: problem }));
      return;
    }
    setErrors((e) => {
      if (!(asset.id in e)) return e;
      const next = { ...e };
      delete next[asset.id];
      return next;
    });
    setActioned((s) => new Set(s).add(asset.id));
    const wasSelected = selected.has(asset.id);
    setSelected((s) => {
      if (!s.has(asset.id)) return s;
      const next = new Set(s);
      next.delete(asset.id);
      return next;
    });
    const outcome = await decide(asset, action, rejectionReason);
    if (!outcome.ok) {
      setActioned((s) => {
        const next = new Set(s);
        next.delete(asset.id);
        return next;
      });
      if (wasSelected) setSelected((s) => new Set(s).add(asset.id));
      setErrors((e) => ({ ...e, [asset.id]: outcome.reason }));
      showToast({ text: `${asset.filename} was not changed: ${outcome.reason}`, tone: "danger" });
      return;
    }
    forgetRow(asset.id);
    // Approved and restricted files leave the queue, so the next batch starts one row earlier.
    if (reviewDecisionLeavesQueue(asset.status, action)) batches.shift(1);
  }

  /** Saves a row's name, labels, and Creators without deciding the file. */
  async function saveRow(asset: ReviewAsset) {
    const problem = rowProblem(asset);
    if (problem) {
      setErrors((e) => ({ ...e, [asset.id]: problem }));
      return;
    }
    setSavingRow(asset.id);
    try {
      const draft = draftOf(asset);
      const labelsChanged =
        canEditLabels &&
        (nameChanged(asset) ||
          reviewRowDirty(
            { facilityIds: asset.facilities.map((f) => f.id), tags: asset.tags },
            { facilityIds: draft.facilityIds, tags: draft.tags, tagInput: draft.tagInput },
          ));
      if (labelsChanged) {
        const res = await fetch(`/api/assets/${asset.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            facility_ids: draft.facilityIds,
            tags: committedTags(draft),
            ...(nameChanged(asset) ? { filename: typedName(asset).trim() } : {}),
          }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: unknown };
          setErrors((e) => ({ ...e, [asset.id]: skipReason(res.status, data) }));
          return;
        }
      }
      if (editsCreators(asset) && creatorsChanged(asset)) {
        const res = await fetch(`/api/assets/${asset.id}/creators`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ creators: creatorPayload(creatorsOf(asset)) }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: unknown };
          setErrors((e) => ({ ...e, [asset.id]: skipReason(res.status, data) }));
          return;
        }
      }
      forgetRow(asset.id);
      startTransition(() => router.refresh());
    } finally {
      setSavingRow(null);
    }
  }

  /** Drops the typed edits of rows that were just decided. */
  function forgetRows(ids: readonly string[]) {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    const drop = <T,>(record: Record<string, T>) => {
      if (!Object.keys(record).some((id) => gone.has(id))) return record;
      const next: Record<string, T> = {};
      for (const [id, value] of Object.entries(record)) if (!gone.has(id)) next[id] = value;
      return next;
    };
    setDrafts(drop);
    setNames(drop);
    setCreatorDrafts(drop);
    setRejects(drop);
    setErrors(drop);
  }

  /** One request for many files (POST /api/review/decisions): what changed, and why the rest did not. */
  async function decideMany(
    targets: ReviewAsset[],
    action: ReviewDecision,
    rejectionReason?: string,
  ): Promise<{ ok: string[]; skipped: BulkSkip[] }> {
    const filenames = new Map(targets.map((asset) => [asset.id, asset.filename]));
    const allSkipped = (reason: string) => ({
      ok: [],
      skipped: targets.map((asset) => ({ id: asset.id, filename: asset.filename, reason })),
    });
    try {
      const res = await fetch("/api/review/decisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "reject" ? { rejection_reason: rejectionReason ?? "" } : {}),
          items: targets.map((asset) => reviewDecisionItem(asset.id, bodyFor(asset, action, rejectionReason))),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: unknown;
        failed?: { id: string; error?: unknown; status?: unknown; blockers?: unknown }[];
        error?: unknown;
      };
      if (!res.ok || !Array.isArray(data.ok)) return allSkipped(skipReason(res.status, data));
      return { ok: data.ok.map(String), skipped: bulkDecisionSkips(Array.isArray(data.failed) ? data.failed : [], filenames) };
    } catch {
      return allSkipped("Could not reach ALMDAM. Check the connection and try again.");
    }
  }

  /**
   * Approve all, Restrict all, Send back all: one request for the whole batch (parts of
   * REVIEW_DECISION_BATCH_MAX), then every decided row leaves at once, a toast at the bottom says how
   * many, and the summary lists what was not changed and why.
   */
  /** Every row of this upload, loading the batches not on screen yet (Approve all means all). */
  async function everyRow(): Promise<{ rows: ReviewAsset[]; maps: ReviewRowMaps }> {
    if (!batches.hasMore) return { rows: visible, maps };
    const added = await batches.loadAll();
    const seen = new Set(visible.map((asset) => asset.id));
    const rows = [...visible, ...added.filter((asset) => !seen.has(asset.id) && !actioned.has(asset.id))];
    return { rows, maps: mergeReviewExtras(laterRef.current, first) };
  }

  async function runAll(action: ReviewDecision, rejectionReason?: string) {
    setBulkRunning(action);
    const { rows } = await everyRow().catch(() => ({ rows: visible }));
    await runBatch(action, rows, [], rejectionReason);
  }

  async function runBatch(action: ReviewDecision, targets: ReviewAsset[], carried: BulkSkip[] = [], rejectionReason?: string) {
    setApprovePrompt(null);
    setResult(null);
    setHighlight(new Set());
    setBulkRunning(action);
    const skipped: BulkSkip[] = [...carried];
    const sendable: ReviewAsset[] = [];
    for (const asset of targets) {
      const problem = rowProblem(asset);
      if (problem) skipped.push({ id: asset.id, filename: asset.filename, reason: problem });
      else sendable.push(asset);
    }
    const done: string[] = [];
    for (const part of chunkList(sendable, REVIEW_DECISION_BATCH_MAX)) {
      const outcome = await decideMany(part, action, rejectionReason);
      done.push(...outcome.ok);
      skipped.push(...outcome.skipped);
    }
    // Back in the order the rows are shown, so the summary reads top to bottom.
    const order = new Map(targets.map((asset, index) => [asset.id, index]));
    skipped.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    forgetRows(done);
    setActioned((current) => new Set([...current, ...done]));
    const leftQueue = targets.filter((asset) => done.includes(asset.id) && reviewDecisionLeavesQueue(asset.status, action)).length;
    if (leftQueue > 0) batches.shift(leftQueue);
    setBulkRunning(null);
    setResult({ action, done: done.length, skipped });
    setHighlight(new Set(skipped.map((row) => row.id)));
    setSelected(new Set());
    setRejectGroup(false);
    setRejectReason("");
    showToast({
      text: bulkToastLine({ action, done: done.length, skipped: skipped.length }),
      tone: done.length === 0 && skipped.length > 0 ? "danger" : "ok",
      ...(skipped.length > 0 ? { actionLabel: "See why", action: () => scrollToRow(null), ttlMs: 8000 } : {}),
    });
    // The summary first; the person jumps to each file left over from it.
    scrollToRow(null);
    startTransition(() => router.refresh());
  }

  async function startApproveAll() {
    setBulkRunning("approve");
    const every = await everyRow().catch(() => ({ rows: visible, maps }));
    setBulkRunning(null);
    const all = every.rows;
    const rowMaps = every.maps;
    const privacyNow = (rowMaps.privacyByAsset ?? {}) as Record<string, PrivacyState>;
    const releasesNow = (rowMaps.releasesByAsset ?? {}) as Record<string, LinkedReleaseView[]>;
    const phiNow = (rowMaps.phiByAsset ?? {}) as Record<string, PhiAssetView>;
    const plan = planBulkApprove(
      all.map((asset) => {
        const aiPeople = aiSuggestsPeople((asset.ai_tags ?? []).map((t) => t.name));
        const gate = gateFor(privacy[asset.id] ?? privacyNow[asset.id] ?? {}, aiPeople, releasesNow[asset.id] ?? [], today);
        return {
          id: asset.id,
          filename: asset.filename,
          phiNeedsTick: Boolean(ocrEnabled && phiNow[asset.id]?.open && !phiChecked[asset.id]),
          checklistBlocked: releasesEnabled && checklistRequired && !gate.canApprove,
        };
      }),
    );
    if (bulkApproveBlocked(plan) > 0) {
      setResult(null);
      setApprovePrompt(plan);
      setHighlight(new Set([...plan.phiUnchecked, ...plan.checklistBlocked].map((item) => item.id)));
      return;
    }
    void runBatch("approve", all);
  }

  function approveTheRest(plan: BulkApprovePlan) {
    const ready = new Set(plan.ready);
    const carried: BulkSkip[] = [
      ...plan.phiUnchecked.map((item) => ({ id: item.id, filename: item.filename, reason: PHI_TICK_NEEDED })),
      ...plan.checklistBlocked.map((item) => ({ id: item.id, filename: item.filename, reason: CHECKLIST_NEEDED })),
    ];
    void runBatch(
      "approve",
      assets.filter((asset) => ready.has(asset.id) && !actioned.has(asset.id)),
      carried,
    );
  }

  async function bulkApply() {
    const ids = visible.filter((a) => selected.has(a.id)).map((a) => a.id);
    if (ids.length === 0) {
      setBulkError("Select at least one asset.");
      return;
    }
    const payload: { ids: string[]; facility_ids?: string[]; tags?: string[] } = { ids };
    const uuids = bulk.facilityIds.filter((id) => id !== "null");
    if (uuids.length > 0) payload.facility_ids = uuids;
    else if (bulk.facilityIds.includes("null")) payload.facility_ids = [];
    const tags = committedTags(bulk);
    if (tags.length > 0) payload.tags = tags;
    if (!("facility_ids" in payload) && !("tags" in payload)) {
      setBulkError("Choose a facility and/or tags to apply.");
      return;
    }
    const res = await fetch("/api/review/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setBulkError(data.error ?? "Bulk apply failed.");
      return;
    }
    setBulkError(null);
    setBulk({ facilityIds: [], tags: [], tagInput: "" });
    setDrafts((d) => {
      const next = { ...d };
      for (const id of ids) delete next[id];
      return next;
    });
    startTransition(() => router.refresh());
  }

  const refreshNotice = notice ? (
    <p role="status" className="alert flex flex-wrap items-center gap-2 border-border bg-status-progress-bg py-1.5 text-sm text-status-progress-fg">
      <span>{notice}</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={refresh}>
        <RefreshCw aria-hidden />
        Refresh
      </button>
      {hold ? <span className="text-xs">Unsaved changes on this page stay where they are.</span> : null}
    </p>
  ) : null;

  if (view === "list") {
    return (
      <>
        {refreshNotice}
        <ReviewBatchList
          groups={groups}
          groupMode={groupMode}
          source={source}
          onGroup={setGroup}
          releasesEnabled={releasesEnabled}
          checklistRequired={checklistRequired}
          privacyByAsset={privacyByAsset}
          releasesByAsset={releasesByAsset}
          phiByAsset={phiByAsset}
          today={today}
          empty={visible.length === 0}
          asksByAsset={asksByAsset}
        />
      </>
    );
  }

  const approvePromptText = approvePrompt ? bulkApproveWarning(approvePrompt) : null;
  const skippedById = new Map((result?.skipped ?? []).map((row) => [row.id, row.reason]));
  const promptReasons = new Map<string, string>(
    approvePrompt
      ? [
          ...approvePrompt.phiUnchecked.map((item) => [item.id, PHI_TICK_NEEDED] as [string, string]),
          ...approvePrompt.checklistBlocked.map((item) => [item.id, CHECKLIST_NEEDED] as [string, string]),
        ]
      : [],
  );

  return (
    <div className="space-y-6">
      {visible.length === 0 && !result && !batches.hasMore ? (
        <EmptyState
          icon={Inbox}
          title="All done"
          description="Nothing left in this upload."
          action={{ href: backHref, label: "All uploads" }}
        />
      ) : (
        <>
      {bulkEnabled && canEditLabels && visible.length > 0 ? (
      <section className="card card-section space-y-3" aria-labelledby="bulk-labels">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="bulk-labels" className="section-title">
              Bulk labels
            </h2>
            <p className="text-sm text-ink-muted" aria-live="polite">
              <span className="font-semibold tabular-nums text-ink">{selected.size}</span> selected
              {isPending ? " · Saving…" : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={bulkApply}
            disabled={selected.size === 0}
            className="btn btn-primary"
          >
            Apply to selected
          </button>
        </div>
        <EnrichmentFields
          facilities={facilities}
          facilityOptions={[{ id: "null", name: "Unassigned" }, ...facilities]}
          draft={bulk}
          onChange={setBulk}
          facilityEmptyLabel="Don't change facility"
        />
        {bulkError && (
          <p role="alert" className="text-sm text-danger">
            {bulkError}
          </p>
        )}
      </section>
      ) : null}

      {bulkEnabled && visible.length > 0 ? (
        // Pinned under the site header while the rows scroll (item 5).
        <div
          className="review-bar sticky top-[calc(var(--header-h)+0.5rem)] z-20 space-y-2 rounded-2xl border border-border bg-surface/95 px-3 py-2.5 shadow-raised backdrop-blur supports-[backdrop-filter]:bg-surface/90 sm:px-4"
          role="region"
          aria-label="Batch actions"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={toggleAll} disabled={Boolean(bulkRunning)}>
              {allSelected ? "Clear selection" : "Select all"}
            </button>
            {canApprove ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void startApproveAll()} disabled={Boolean(bulkRunning)}>
                <Check aria-hidden />
                {bulkRunning === "approve" ? "Approving…" : "Approve all"}
              </button>
            ) : null}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runAll("restrict")} disabled={Boolean(bulkRunning)}>
              {bulkRunning === "restrict" ? "Restricting…" : "Restrict all"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRejectGroup(true)} disabled={Boolean(bulkRunning)}>
              {bulkRunning === "reject" ? "Sending back…" : "Reject all"}
            </button>
            <span className="ml-auto text-sm text-ink-faint tabular-nums" aria-live="polite">
              {batchCountLine(selected.size, visible.length)}
            </span>
          </div>
          {refreshNotice}
          {rejectGroup ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block min-w-[16rem] flex-1 text-sm">
                <span className="field-label">Reject reason</span>
                <input
                  className="field mt-1 w-full"
                  value={rejectReason}
                  maxLength={REJECTION_REASON_MAX}
                  onChange={(event) => setRejectReason(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn btn-danger-solid btn-sm"
                disabled={!rejectReason.trim() || Boolean(bulkRunning)}
                onClick={() => void runAll("reject", rejectReason.trim())}
              >
                Send back
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRejectGroup(false);
                  setRejectReason("");
                }}
              >
                Cancel
              </button>
            </div>
          ) : null}
          {approvePrompt && approvePromptText ? (
            <div role="alert" className="alert alert-warning space-y-2">
              <p className="font-medium">{approvePromptText}</p>
              <ul className="list-disc space-y-0.5 pl-5 text-sm">
                {[...approvePrompt.phiUnchecked, ...approvePrompt.checklistBlocked].map((item) => (
                  <li key={item.id}>
                    <button type="button" className="link text-left" onClick={() => scrollToRow(item.id)}>
                      {item.filename}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-success btn-sm"
                  disabled={approvePrompt.ready.length === 0}
                  onClick={() => approveTheRest(approvePrompt)}
                >
                  <Check aria-hidden />
                  {approvePrompt.ready.length === 0 ? "Nothing else to approve" : `Approve the rest (${approvePrompt.ready.length})`}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setApprovePrompt(null);
                    setHighlight(new Set());
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {!bulkEnabled ? refreshNotice : null}
      {result ? (
        <div
          ref={resultRef}
          role="alert"
          className={`alert ${result.skipped.length > 0 ? "alert-warning" : "alert-success"} ${ROW_SCROLL_MARGIN} space-y-2`}
        >
          <p className="font-medium">{bulkResultLine({ action: result.action, done: result.done, skipped: result.skipped.length })}</p>
          {result.skipped.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {result.skipped.map((row) => (
                <li key={row.id}>
                  <button type="button" className="link text-left font-medium" onClick={() => scrollToRow(row.id)}>
                    {row.filename}
                  </button>
                  : {row.reason}
                </li>
              ))}
            </ul>
          ) : null}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
            setResult(null);
            setHighlight(new Set());
          }}>
            Dismiss
          </button>
        </div>
      ) : null}

      {visible.length === 0 && !batches.hasMore ? (
        <EmptyState
          icon={Inbox}
          title="All done"
          description="Nothing left in this upload."
          action={{ href: backHref, label: "All uploads" }}
        />
      ) : null}
              <ul className="grid gap-4">
                {visible.map((a) => (
                  <ReviewRow
                    key={a.id}
                    asset={a}
                    facilities={facilities}
                    draft={draftOf(a)}
                    selected={selected.has(a.id)}
                    error={errors[a.id]}
                    onToggle={() => toggle(a.id)}
                    onPreview={() => setPreviewId(a.id)}
                    onDraft={(next) => setDraft(a.id, next)}
                    fileName={typedName(a)}
                    onFileName={(next) => setNames((cur) => ({ ...cur, [a.id]: next }))}
                    creators={creatorsOf(a)}
                    onCreators={(next) => setCreatorDrafts((cur) => ({ ...cur, [a.id]: next }))}
                    canEditCreators={editsCreators(a)}
                    dirty={rowEdited(a)}
                    saving={savingRow === a.id}
                    onSave={() => void saveRow(a)}
                    onApprove={() => void act(a, "approve")}
                    phi={phiByAsset[a.id] ?? null}
                    phiChecked={phiChecked[a.id] === true}
                    onPhiChecked={(checked) => setPhiChecked((cur) => ({ ...cur, [a.id]: checked }))}
                    ocrEnabled={ocrEnabled}
                    onRestrict={() => void act(a, "restrict")}
                    rejectText={rejects[a.id]}
                    onRejectText={(next) =>
                      setRejects((cur) => {
                        const copy = { ...cur };
                        if (next === undefined) delete copy[a.id];
                        else copy[a.id] = next;
                        return copy;
                      })
                    }
                    onReject={(reason) => void act(a, "reject", reason)}
                    aiTags={(a.ai_tags ?? []).filter((t) => !removedAi[a.id]?.has(t.name))}
                    aiError={aiErrors[a.id]}
                    aiNote={aiNotes[a.id] ?? null}
                    asks={asksByAsset[a.id] ?? []}
                    membership={memberships[a.id] ?? null}
                    kits={kits}
                    privacy={privacy[a.id] ?? privacyByAsset[a.id] ?? {}}
                    releases={releasesByAsset[a.id] ?? []}
                    releaseOptions={releaseOptions}
                    today={today}
                    releasesEnabled={releasesEnabled}
                    checklistRequired={checklistRequired}
                    coreEnabled={coreEnabled}
                    bulkEnabled={bulkEnabled}
                    canEditLabels={canEditLabels}
                    canApprove={canApprove}
                    rejectedAutoDelete={rejectedAutoDelete}
                    highlighted={highlight.has(a.id)}
                    skipNote={
                      skippedById.has(a.id)
                        ? { label: "Not changed:", text: skippedById.get(a.id) ?? "" }
                        : promptReasons.has(a.id)
                          ? { label: "Before Approve all:", text: promptReasons.get(a.id) ?? "" }
                          : null
                    }
                    onPrivacy={(next) => setPrivacy((cur) => ({ ...cur, [a.id]: next }))}
                    onReleasesChanged={() => startTransition(() => router.refresh())}
                    onRemoveAi={async (name) => {
                      setAiErrors((e) => {
                        const next = { ...e };
                        delete next[a.id];
                        return next;
                      });
                      const res = await fetch(`/api/assets/${a.id}/ai-tags`, {
                        method: "DELETE",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ name }),
                      });
                      if (!res.ok) {
                        const data = (await res.json().catch(() => ({}))) as { error?: string };
                        setAiErrors((e) => ({ ...e, [a.id]: data.error ?? "Could not remove AI tag." }));
                        return;
                      }
                      setRemovedAi((cur) => {
                        const next = new Set(cur[a.id] ?? []);
                        next.add(name);
                        return { ...cur, [a.id]: next };
                      });
                      startTransition(() => router.refresh());
                    }}
                  />
                ))}
              </ul>
              <ScreenBatchFooter
                hasMore={batches.hasMore}
                loading={batches.loading}
                failed={batches.failed}
                onRetry={() => void batches.retry()}
                sentinelRef={batches.sentinelRef}
              />
        </>
      )}
      {preview ? (
        <AssetViewer
          src={preview.media.review}
          mime={preview.mime_type}
          filename={preview.filename}
          fileHref={`/assets/${preview.id}`}
          onClose={() => setPreviewId(null)}
          onPrev={previewIndex > 0 ? () => setPreviewId(ordered[previewIndex - 1].id) : undefined}
          onNext={previewIndex < ordered.length - 1 ? () => setPreviewId(ordered[previewIndex + 1].id) : undefined}
        />
      ) : null}
    </div>
  );
}

function ReviewBatchList({
  groups,
  groupMode,
  source,
  onGroup,
  releasesEnabled,
  checklistRequired,
  privacyByAsset,
  releasesByAsset,
  phiByAsset,
  today,
  empty,
  asksByAsset,
}: {
  groups: ReturnType<typeof groupReviewAssets<ReviewAsset>>;
  groupMode: ReviewGroupMode;
  source: string | null;
  onGroup: (mode: ReviewGroupMode) => void;
  releasesEnabled: boolean;
  checklistRequired: boolean;
  privacyByAsset: Record<string, PrivacyState>;
  releasesByAsset: Record<string, LinkedReleaseView[]>;
  phiByAsset: Record<string, PhiAssetView>;
  today: string;
  empty: boolean;
  asksByAsset: Record<string, ReviewAskView[]>;
}) {
  const phiOpen = Object.fromEntries(Object.entries(phiByAsset).map(([id, row]) => [id, row.open]));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-ink-faint">Group by</span>
        <div className="segmented" role="group" aria-label="Group by">
          <button type="button" aria-pressed={groupMode === "upload"} onClick={() => onGroup("upload")}>
            Upload
          </button>
          <button type="button" aria-pressed={groupMode === "person"} onClick={() => onGroup("person")}>
            Person
          </button>
        </div>
      </div>
      {empty ? (
        <EmptyState
          icon={Inbox}
          title="Nothing to review"
          description="New uploads land here before they reach the library."
          action={{ href: "/upload?from=%2Freview", label: "Upload assets" }}
        />
      ) : (
        <ul className="space-y-3">
          {groups.map((group) => {
            const sample = group.assets[0];
            const chips = reviewStatusChips(group.assets, {
              privacyByAsset,
              releasesByAsset,
              phiOpen,
              today,
              releasesEnabled,
              checklistRequired,
            });
            return (
              <li key={group.key}>
                <Link
                  href={reviewGroupHref(groupMode, group.key, source)}
                  className="review-group card flex flex-col gap-4 p-4 transition-[border-color,box-shadow] sm:flex-row sm:items-center sm:p-5"
                >
                  <div className="flex shrink-0 gap-1.5">
                    {group.assets.slice(0, 4).map((asset) =>
                      parsePurgedAt(asset.purged_at) ? (
                        <span
                          key={asset.id}
                          className="flex h-20 w-20 items-center justify-center rounded-xl bg-subtle px-1 text-center text-[10px] leading-tight text-ink-muted"
                        >
                          File deleted
                        </span>
                      ) : (
                        // The whole picture, never cropped (item 2): wide and tall files letterbox on a neutral matte.
                        <AssetImage
                          key={asset.id}
                          src={asset.media.grid}
                          alt=""
                          filename={asset.filename}
                          objectFit="contain"
                          matte={thumbMatte(asset)}
                          className="h-20 w-20 rounded-xl border border-border"
                        />
                      ),
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="text-base font-bold text-ink">{sample ? reviewBatchTitle(sample) : "Upload"}</p>
                    <p className="text-sm text-ink-faint">
                      {reviewSourceSummary(group.assets)} · {reviewFileCountLine(group.assets)} · {reviewBatchWhen(group.assets)}
                    </p>
                    {chips.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {chips.map((chip) => (
                          <span key={chip} className="badge">
                            {chip}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <GroupAsks asks={sortReviewAsks(group.assets.flatMap((asset) => asksByAsset[asset.id] ?? []))} />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const ASK_TONE: Record<ReviewAskState, string> = {
  waiting: "border-status-pending-ring/50 bg-status-pending-bg text-status-pending-fg",
  answered: "border-status-progress-ring/50 bg-status-progress-bg text-status-progress-fg",
  approved: "border-status-approved-ring/50 bg-status-approved-bg text-status-approved-fg",
  sent_back: "border-status-rejected-ring/50 bg-status-rejected-bg text-status-rejected-fg",
  done: "",
  withdrawn: "",
};

function AskBadge({ state }: { state: ReviewAskState }) {
  const Icon = state === "waiting" ? Clock : state === "answered" ? MessageSquare : UserCheck;
  return (
    <span className={`badge gap-1 py-0 ${ASK_TONE[state]}`}>
      <Icon className="h-3 w-3" aria-hidden />
      {REVIEW_ASK_STATE_WORD[state]}
    </span>
  );
}

/** An upload's card in the Review list: the requests on its files, open ones first (item 4). */
function GroupAsks({ asks }: { asks: ReviewAskView[] }) {
  const open = asks.filter((ask) => ask.state === "waiting" || ask.state === "answered");
  const shown = (open.length > 0 ? open : asks).slice(0, 3);
  if (shown.length === 0) return null;
  const more = (open.length > 0 ? open.length : asks.length) - shown.length;
  return (
    <ul className="space-y-0.5 pt-1 text-xs text-ink-muted" aria-label="Review requests">
      {shown.map((ask) => (
        <li key={ask.id} className="flex flex-wrap items-center gap-1.5">
          <UserCheck className="h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />
          <span className="sr-only">{reviewAskLine(ask)}</span>
          <span aria-hidden>
            Asked <span className="font-medium text-ink">{ask.reviewer}</span> · {formatReviewWhen(ask.askedAt)}
          </span>
          <span aria-hidden>
            <AskBadge state={ask.state} />
          </span>
        </li>
      ))}
      {more > 0 ? <li>and {more} more</li> : null}
    </ul>
  );
}

/** One file's review requests on its Review row: who was asked, when, and whether they answered (item 4). */
function RowAsks({ assetId, asks }: { assetId: string; asks: ReviewAskView[] }) {
  if (asks.length === 0) return null;
  const shown = asks.slice(0, 3);
  return (
    <div className="rounded-lg border border-border bg-subtle/60 px-3 py-2 text-sm" role="group" aria-label="Review requests">
      <p className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">Asked to review</p>
      <ul className="mt-1 space-y-1">
        {shown.map((ask) => (
          <li key={ask.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-ink">{ask.reviewer}</span>
            <span className="text-ink-muted">
              asked {formatReviewWhen(ask.askedAt)} by {ask.askedBy}
              {ask.answeredAt && ask.state !== "waiting" ? ` · answered ${formatReviewWhen(ask.answeredAt)}` : ""}
            </span>
            <AskBadge state={ask.state} />
          </li>
        ))}
      </ul>
      <Link href={`/assets/${assetId}#review-card-heading`} className="link mt-1 inline-block text-xs">
        {asks.length > shown.length ? `See all ${asks.length} on the file page` : "Open the conversation"}
      </Link>
    </div>
  );
}

/** The AI description, three lines until "More" (only people with "See AI descriptions" get one). */
function AiDescription({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1">
      <h3 className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">AI description</h3>
      <p className={`text-sm text-ink-muted ${open ? "" : "line-clamp-3"}`}>{text}</p>
      {text.length > 160 ? (
        <button type="button" className="link text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}

function ReviewRow({
  asset: a,
  facilities,
  draft,
  selected,
  error,
  onToggle,
  onPreview,
  onDraft,
  fileName,
  onFileName,
  creators,
  onCreators,
  canEditCreators,
  dirty,
  saving,
  onSave,
  onApprove,
  onRestrict,
  rejectText,
  onRejectText,
  onReject,
  aiTags,
  aiError,
  aiNote,
  asks = [],
  onRemoveAi,
  membership,
  kits,
  privacy,
  releases,
  releaseOptions,
  today,
  releasesEnabled,
  checklistRequired,
  coreEnabled,
  bulkEnabled,
  canEditLabels = true,
  canApprove = true,
  rejectedAutoDelete = false,
  highlighted,
  skipNote,
  onPrivacy,
  onReleasesChanged,
  phi = null,
  phiChecked,
  onPhiChecked,
  ocrEnabled = false,
}: {
  asset: ReviewAsset;
  facilities: Facility[];
  draft: EnrichmentDraft;
  selected: boolean;
  error?: string;
  onToggle: () => void;
  onPreview: () => void;
  onDraft: (next: EnrichmentDraft) => void;
  /** The typed file name, without its extension. */
  fileName: string;
  onFileName: (next: string) => void;
  creators: AssetCreator[];
  onCreators: (next: AssetCreator[]) => void;
  canEditCreators: boolean;
  /** Name, labels, or Creators changed and not saved yet. */
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onApprove: () => void;
  onRestrict: () => void;
  /** The reject reason being typed; undefined while the box is closed. */
  rejectText: string | undefined;
  onRejectText: (next: string | undefined) => void;
  onReject: (reason: string) => void;
  aiTags: Asset["ai_tags"];
  aiError?: string;
  aiNote: ReviewAiNote | null;
  /** Requests to review this file (item 4). */
  asks?: ReviewAskView[];
  onRemoveAi: (name: string) => void;
  membership: CoreMembershipView | null;
  kits: CoreKitOption[];
  privacy: PrivacyState;
  releases: LinkedReleaseView[];
  releaseOptions: ReleaseOption[];
  today: string;
  releasesEnabled: boolean;
  checklistRequired: boolean;
  coreEnabled: boolean;
  bulkEnabled: boolean;
  /** Edit tags: facilities, tags, and the file name can be changed here. */
  canEditLabels?: boolean;
  /** Approve uploads (with the Review queue). */
  canApprove?: boolean;
  rejectedAutoDelete?: boolean;
  /** A batch action left this file as it was (or is waiting on it). */
  highlighted: boolean;
  /** Why a batch action left this file as it was, or what it needs before Approve all. */
  skipNote: { label: string; text: string } | null;
  phi?: PhiAssetView | null;
  /** "I checked the flagged areas", kept by the page so Approve all sends it too (item 6). */
  phiChecked: boolean;
  onPhiChecked: (checked: boolean) => void;
  ocrEnabled?: boolean;
  onPrivacy: (next: PrivacyState) => void;
  onReleasesChanged: () => void;
}) {
  const aiPeople = aiSuggestsPeople(aiTags.map((t) => t.name));
  const gate = gateFor(privacy, aiPeople, releases, today);
  const phiBlocks = Boolean(ocrEnabled && phi?.open && !phiChecked);
  const approveBlocked = (releasesEnabled && checklistRequired && !gate.canApprove) || phiBlocks;
  const rejectOpen = rejectText !== undefined;
  const rejected = a.status === "rejected";
  const purged = Boolean(parsePurgedAt(a.purged_at));
  const resubmitted = a.status === "pending" && Boolean(a.rejection_reason);
  const ext = splitFilename(a.filename).ext;
  const nameId = `review-name-${a.id}`;
  const creatorsLabel = `review-creators-${a.id}`;

  function confirmReject() {
    const trimmed = (rejectText ?? "").trim();
    if (!trimmed) return;
    onReject(trimmed);
  }

  return (
    <li
      id={`review-row-${a.id}`}
      className={`review-row card flex flex-col gap-5 p-4 sm:p-5 md:flex-row ${ROW_SCROLL_MARGIN} ${
        highlighted ? "ring-2 ring-status-pending-ring ring-offset-2 ring-offset-canvas" : ""
      }`}
    >
      <div className="flex shrink-0 items-start gap-3">
        {bulkEnabled ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            className="mt-1 h-4 w-4"
            aria-label={`Select ${a.filename}`}
          />
        ) : null}
        {purged ? (
          <div className="flex h-40 w-60 shrink-0 items-center justify-center rounded-xl border border-border bg-subtle px-2 text-center text-xs text-ink-muted">
            File deleted (rejected)
          </div>
        ) : (
          <button
            type="button"
            className="relative block h-40 w-60 shrink-0 overflow-hidden rounded-xl border border-border bg-subtle"
            aria-label={`Preview ${a.filename}`}
            onClick={() => onPreview()}
          >
            {/* The whole picture, never cropped (item 2). See-through files keep the checkerboard. */}
            <AssetImage
              src={a.media.grid}
              alt=""
              filename={a.filename}
              objectFit="contain"
              matte={thumbMatte(a)}
              className="h-40 w-60"
            />
            {/* Selected for a batch action: the frosted wash and check badge, as on Library tiles. */}
            {bulkEnabled ? (
              <span aria-hidden className="select-wash" data-on={selected ? "true" : undefined}>
                <span className="select-wash-check">
                  <Check className="h-3.5 w-3.5" strokeWidth={3} />
                </span>
              </span>
            ) : null}
          </button>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="space-y-1">
          <p className="flex min-w-0 flex-wrap items-center gap-2" title={a.filename}>
            <Link href={`/assets/${a.id}`} className="truncate font-semibold text-ink hover:underline">
              {a.filename}
            </Link>
            {membership ? <span className="badge">Branding</span> : null}
            {rejected ? (
              <StatusPill status="rejected" />
            ) : resubmitted ? (
              <StatusPill status="pending" label="Resubmitted" />
            ) : (
              <StatusPill status="pending" />
            )}
          </p>
          <p className="text-sm text-ink-muted">
            {formatFacilities(a.facilities)} · {a.source}
            {a.upload_link_name ? ` · ${a.upload_link_name}` : ""} · {a.created_at.slice(0, 10)}
          </p>
        </div>
        <RowAsks assetId={a.id} asks={asks} />
        {skipNote ? (
          <p role="status" className="alert alert-warning py-1.5 text-sm">
            <span className="font-semibold">{skipNote.label} </span>
            {skipNote.text}
          </p>
        ) : null}
        {a.rejection_reason ? (
          <p className="alert alert-warning">
            <span className="font-semibold">{rejected ? "Needs changes: " : "Resubmitted after reject: "}</span>
            {a.rejection_reason}
          </p>
        ) : null}
        <RejectedRetentionNotice asset={a} enabled={rejectedAutoDelete} />
        <FromFileReadout meta={a.embedded_metadata} />
        {canEditLabels ? (
          <div className="text-sm">
            <label htmlFor={nameId} className="field-label">
              File name
            </label>
            <div className="mt-1 flex items-stretch">
              <input
                id={nameId}
                type="text"
                value={fileName}
                maxLength={200}
                onChange={(event) => onFileName(event.target.value)}
                className={`field min-w-0 flex-1 ${ext ? "rounded-r-none" : ""}`}
              />
              {ext ? (
                <span className="flex items-center rounded-r-md border border-l-0 border-border-strong bg-subtle px-2 text-ink-muted" title="The file type stays the same">
                  {ext}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
        {canEditLabels ? (
          <EnrichmentFields
            facilities={facilities}
            draft={draft}
            onChange={onDraft}
            facilityEmptyLabel="Unassigned"
          />
        ) : (
          <p className="text-sm text-ink-muted">
            Facilities: {formatFacilities(a.facilities)} · Tags: {a.tags.length > 0 ? a.tags.join(", ") : "None"}
          </p>
        )}
        <div className="text-sm">
          <span id={creatorsLabel} className="field-label">
            Creator
          </span>
          {canEditCreators ? (
            <CreatorPicker value={creators} onChange={onCreators} disabled={saving} labelledBy={creatorsLabel} />
          ) : (
            <p className="mt-1 text-ink">{creators.length > 0 ? creators.map((c) => c.name).join(", ") : "Not recorded"}</p>
          )}
        </div>
        <div className="space-y-2">
          <AiTagChips
            // A word that is also one of the file's tags shows once, as a tag (batch 10-28, item 2).
            tags={aiTags.filter((t) => !draft.tags.some((tag) => tagKey(tag) === tagKey(t.name)))}
            onRemove={canEditLabels ? onRemoveAi : undefined}
            error={aiError}
            heading="AI tags"
            quiet
          />
          {aiNote?.reading === "reading" ? (
            <p className="flex items-center gap-2 text-xs text-ink-muted" role="status">
              <span className="btn-spinner" aria-hidden />
              AI is still reading this file. Its tags show here when it is done.
            </p>
          ) : null}
          {aiNote?.description ? <AiDescription text={aiNote.description} /> : null}
        </div>
        {ocrEnabled && phi && phi.illegibleScreen && phi.severity === "info" ? (
          <p className="flex items-start gap-2 text-sm text-ink-muted">
            <span>{ILLEGIBLE_SCREEN_NOTE}</span>
            <InfoTip id="review-phi-check" label="About this check" />
          </p>
        ) : ocrEnabled && phi && phi.severity !== "none" ? (
          <div className="alert alert-warning space-y-2">
            <p className="flex items-center gap-2 font-medium">
              Possible PHI — a person needs to look
              <InfoTip id="review-phi-check" label="About this check" />
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {phi.categories.map((category) => (
                <li key={category} className="badge">
                  {category === "identifiable_face" && phi.categories.length === 1
                    ? IDENTIFIABLE_FACE_CHIP
                    : PHI_CATEGORY_LABELS[category]}
                </li>
              ))}
            </ul>
            {phi.reasons.length > 0 ? (
              <ul className="list-disc space-y-1 pl-4 text-sm">
                {phi.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {phi.open && phi.severity === "review" ? (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={phiChecked}
                  onChange={(event) => onPhiChecked(event.target.checked)}
                />
                <span>I checked the flagged areas</span>
              </label>
            ) : null}
          </div>
        ) : null}
        {releasesEnabled ? (
          <PrivacyChecklist
            assetId={a.id}
            state={privacy}
            aiPeople={aiPeople}
            releases={releases}
            options={releaseOptions}
            today={today}
            onState={onPrivacy}
            onReleasesChanged={onReleasesChanged}
          />
        ) : null}
        {coreEnabled ? (
          // Branding controls (Variant label, Add to Branding, attach to a kit) are rarely needed in Review (item 4).
          <details className="group rounded-lg border border-border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-ink">
              Advanced
              <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="border-t border-border px-3 py-3">
              <CorePromote
                assetId={a.id}
                filename={a.filename}
                mimeType={a.mime_type}
                membership={membership}
                kits={kits}
                compact
              />
            </div>
          </details>
        ) : null}
        {rejectOpen ? (
          <div
            className="space-y-2 rounded-lg border border-status-rejected-ring/40 bg-status-rejected-bg/50 p-3"
            onKeyDown={(e) => {
              if (e.key === "Escape") onRejectText(undefined);
            }}
          >
            <label className="block text-sm">
              <span className="font-medium text-status-rejected-fg">Reject reason (required)</span>
              <textarea
                value={rejectText}
                onChange={(e) => onRejectText(e.target.value)}
                maxLength={REJECTION_REASON_MAX}
                rows={3}
                autoFocus
                className="field mt-1 w-full"
                placeholder="What should the uploader fix?"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={confirmReject}
                disabled={!(rejectText ?? "").trim()}
                className="btn btn-danger-solid btn-sm"
              >
                Send back
              </button>
              <button type="button" onClick={() => onRejectText(undefined)} className="btn btn-secondary btn-sm">
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {dirty ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" className="btn btn-secondary btn-sm" onClick={onSave} disabled={saving}>
              {saving ? "Saving…" : "Save changes"}
            </button>
            <span className="text-ink-muted">Or approve, restrict, or reject: the changes are saved with the decision.</span>
          </div>
        ) : null}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-row flex-wrap gap-2 md:w-44 md:flex-col">
        {canApprove ? (
        <button
          type="button"
          onClick={onApprove}
          disabled={approveBlocked}
          aria-describedby={approveBlocked ? `privacy-blockers-${a.id}` : undefined}
          title={
            phiBlocks
              ? "Check the flagged areas first"
              : approveBlocked
                ? "Complete the privacy checklist first"
                : undefined
          }
          className="btn btn-primary flex-1 md:flex-none"
        >
          <Check aria-hidden />
          Approve
        </button>
        ) : null}
        <button type="button" onClick={onRestrict} className="btn btn-secondary flex-1 md:flex-none">
          <Lock aria-hidden />
          Restrict
        </button>
        <button type="button" onClick={() => onRejectText(a.rejection_reason ?? "")} className="btn btn-ghost flex-1 md:flex-none">
          <Undo2 aria-hidden />
          Reject
        </button>
        {purged ? null : (
          // Per-file review requests (decisions of Oct 25, 2026): the file page's Review card has the form.
          <Link href={`/assets/${a.id}?ask=1#review-card-heading`} className="btn btn-ghost btn-sm flex-1 underline decoration-border-strong underline-offset-4 md:flex-none">
            <UserCheck aria-hidden />
            Ask someone
          </Link>
        )}
      </div>
    </li>
  );
}
