/** Review page grouping. Pure. No database. */

import { aiSuggestsPeople, evaluatePrivacyGate, type GateRelease, type PrivacyState } from "./photo-release-rules";

export type ReviewAssetRef = {
  id: string;
  uploaded_by?: string | null;
  source: string;
  upload_link_id: string | null;
  upload_link_name: string | null;
  created_at: string;
  upload_batch_id?: string | null;
  /** The uploader's display name, when they are an ALMDAM person with one (Review page fixes, item 11). */
  uploader_name?: string | null;
};

export type ReviewGroupMode = "upload" | "person";

export type ReviewGroup<T extends ReviewAssetRef = ReviewAssetRef> = {
  key: string;
  label: string;
  assets: T[];
};

const TEN_MINUTES = 10 * 60 * 1000;

/** Display name when we have one, otherwise the part before @. */
export function uploaderLabel(uploadedBy: string | null | undefined): string {
  const raw = (uploadedBy ?? "").trim();
  if (!raw) return "Someone";
  const named = raw.match(/^(.*?)\s*<[^>]+>\s*$/);
  if (named?.[1]?.trim()) return named[1].trim();
  const at = raw.indexOf("@");
  if (at > 0) return raw.slice(0, at);
  return raw;
}

/** The uploader's email from `uploaded_by` ("Name <email>" or a bare email), or null. */
export function uploaderEmail(uploadedBy: string | null | undefined): string | null {
  const key = uploaderKey(uploadedBy);
  return key.includes("@") ? key : null;
}

function uploaderKey(uploadedBy: string | null | undefined): string {
  const raw = (uploadedBy ?? "").trim();
  const named = raw.match(/<([^>]+)>/);
  const email = (named?.[1] ?? raw).toLowerCase();
  return email || "unknown";
}

export function formatReviewWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function timeOf(iso: string): number {
  const value = new Date(iso).getTime();
  return Number.isFinite(value) ? value : 0;
}

function gapKey(asset: ReviewAssetRef, clusters: Map<string, { last: number; n: number }>): string {
  if (asset.upload_batch_id) return `batch:${asset.upload_batch_id}`;
  const cluster = `${uploaderKey(asset.uploaded_by)}|${asset.source}|${asset.upload_link_id ?? ""}`;
  const t = timeOf(asset.created_at);
  const prev = clusters.get(cluster);
  if (!prev || t - prev.last > TEN_MINUTES) {
    const n = (prev?.n ?? 0) + 1;
    clusters.set(cluster, { last: t, n });
    return `gap:${cluster}:${n}`;
  }
  prev.last = t;
  return `gap:${cluster}:${prev.n}`;
}

function personKey(asset: ReviewAssetRef): string {
  if (asset.upload_link_id) return `link:${asset.upload_link_id}`;
  return `person:${uploaderKey(asset.uploaded_by)}`;
}

function groupLabel(assets: ReviewAssetRef[]): string {
  const sample = assets[0];
  const count = assets.length;
  const files = `${count} ${count === 1 ? "file" : "files"}`;
  const earliest = [...assets].sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at))[0];
  const when = formatReviewWhen(earliest?.created_at ?? sample.created_at);
  if (sample.upload_link_id || sample.source === "upload_link") {
    const name = sample.upload_link_name?.trim() || "Untitled link";
    return `Outside upload link: ${name} · ${files} · ${when}`;
  }
  return `${uploaderLabel(sample.uploaded_by)} · ${files} · ${when}`;
}

/** Newest upload first. Person mode merges one uploader's batches. Links stay per link. */
export function groupReviewAssets<T extends ReviewAssetRef>(
  assets: readonly T[],
  mode: ReviewGroupMode,
): ReviewGroup<T>[] {
  const ordered = [...assets].sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at) || a.id.localeCompare(b.id));
  const clusters = new Map<string, { last: number; n: number }>();
  const groups = new Map<string, T[]>();
  const order: string[] = [];
  for (const asset of ordered) {
    const key = mode === "person" ? personKey(asset) : gapKey(asset, clusters);
    const list = groups.get(key);
    if (list) list.push(asset);
    else {
      groups.set(key, [asset]);
      order.push(key);
    }
  }
  return order
    .map((key) => {
      const rows = groups.get(key) ?? [];
      return { key, label: groupLabel(rows), assets: rows };
    })
    .sort((a, b) => {
      const aTime = Math.max(...a.assets.map((asset) => timeOf(asset.created_at)));
      const bTime = Math.max(...b.assets.map((asset) => timeOf(asset.created_at)));
      return bTime - aTime;
    });
}

const REVIEW_SOURCE_LABEL: Record<string, string> = {
  manual: "Manual upload",
  upload_link: "Upload link",
  approval_portal: "Approval portal",
  isaiah_approval: "Isaiah approval",
  dropbox: "Dropbox",
};

export function reviewSourceLabel(source: string): string {
  return REVIEW_SOURCE_LABEL[source] ?? source;
}

/** Uploader, or "Outside upload link: <name>" when the files came in through a link. */
export function reviewBatchTitle(asset: ReviewAssetRef): string {
  if (asset.upload_link_id || asset.source === "upload_link") {
    const name = asset.upload_link_name?.trim() || "Untitled link";
    return `Outside upload link: ${name}`;
  }
  return asset.uploader_name?.trim() || uploaderLabel(asset.uploaded_by);
}

export function reviewBatchWhen(assets: readonly ReviewAssetRef[]): string {
  const latest = [...assets].sort((a, b) => timeOf(b.created_at) - timeOf(a.created_at))[0];
  return formatReviewWhen(latest?.created_at ?? "");
}

export function reviewSourceSummary(assets: readonly ReviewAssetRef[]): string {
  const labels = [...new Set(assets.map((asset) => reviewSourceLabel(asset.source)))];
  return labels.join(", ") || "Upload";
}

/** Pending files, plus how many were sent back when this batch still has both. */
export function reviewFileCountLine(assets: readonly { status?: string | null }[]): string {
  const rejected = assets.filter((asset) => asset.status === "rejected").length;
  const pending = assets.length - rejected;
  const pendingLabel = `${pending} pending`;
  const sentBack = `${rejected} sent back`;
  if (pending > 0 && rejected > 0) return `${pendingLabel} · ${sentBack}`;
  if (pending > 0) return pendingLabel;
  return sentBack;
}

export function reviewGroupHref(mode: ReviewGroupMode, key: string, source?: string | null): string {
  const path =
    mode === "person" ? `/review/person/${encodeURIComponent(key)}` : `/review/${encodeURIComponent(key)}`;
  if (!source) return path;
  return `${path}?source=${encodeURIComponent(source)}`;
}

export function reviewListHref(mode: ReviewGroupMode, source?: string | null): string {
  const params = new URLSearchParams();
  if (mode === "person") params.set("group", "person");
  if (source) params.set("source", source);
  const qs = params.toString();
  return qs ? `/review?${qs}` : "/review";
}

/** Dynamic route params arrive decoded. A leftover percent-encoding is decoded once. */
export function reviewGroupKeyFromParam(value: string): string {
  const raw = value.trim();
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function reviewStatusChips(
  assets: readonly {
    id: string;
    status?: string | null;
    ai_tags?: readonly { name: string }[] | null;
  }[],
  input: {
    privacyByAsset?: Record<string, PrivacyState>;
    releasesByAsset?: Record<string, readonly GateRelease[]>;
    phiOpen?: Readonly<Record<string, boolean>>;
    today: string;
    releasesEnabled: boolean;
    checklistRequired: boolean;
  },
): string[] {
  const waiting = assets.filter((asset) => asset.status !== "rejected");
  const chips: string[] = [];
  if (input.releasesEnabled && input.checklistRequired) {
    const privacy = waiting.filter((asset) => {
      const gate = evaluatePrivacyGate({
        state: input.privacyByAsset?.[asset.id] ?? {},
        aiPeople: aiSuggestsPeople((asset.ai_tags ?? []).map((tag) => tag.name)),
        releases: input.releasesByAsset?.[asset.id] ?? [],
        today: input.today,
      });
      return !gate.canApprove;
    }).length;
    if (privacy === 1) chips.push("1 needs a privacy check");
    else if (privacy > 1) chips.push(`${privacy} need a privacy check`);
  }
  const phi = waiting.filter((asset) => input.phiOpen?.[asset.id]).length;
  if (phi === 1) chips.push("1 possible PHI");
  else if (phi > 1) chips.push(`${phi} possible PHI`);
  return chips;
}

/**
 * The subtitle of one upload or person ("Dropbox · 3 pending · 1 sent back · Nov 12, 3:04 PM")
 * from the whole group's counts, so it is right when only the first batch of files is loaded.
 */
export function reviewGroupSubtitle(summary: { sources: readonly string[]; pending: number; rejected: number; latest: string | null }): string {
  const sources = [...new Set(summary.sources.map((source) => reviewSourceLabel(source)))].join(", ") || "Upload";
  const counts = reviewFileCountLine([
    ...Array.from({ length: summary.pending }, () => ({ status: "pending" })),
    ...Array.from({ length: summary.rejected }, () => ({ status: "rejected" })),
  ]);
  return `${sources} · ${counts} · ${formatReviewWhen(summary.latest ?? "")}`;
}
