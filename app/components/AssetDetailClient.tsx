"use client";

import { AccessEnds } from "@/app/components/ui/AccessExpiryPicker";
import { useRouter } from "next/navigation";
import { Suspense, use, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ChevronDown, Ellipsis, History, Share2, Sparkles, X } from "lucide-react";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { showToast } from "@/app/components/ui/ToastHost";
import { useAnnouncedStatus } from "@/app/components/assetStatusEvents";
import type { AssetDetail as StoredAssetDetail, AssetVersion as StoredAssetVersion, Facility } from "@/lib/assets";
import type { WithMedia } from "@/lib/media";

/** Server-presented file: signed display URLs on the asset and each version. */
type AssetVersion = WithMedia<StoredAssetVersion>;

type AssetDetail = WithMedia<Omit<StoredAssetDetail, "versions">> & {
  versions: AssetVersion[];
  /** Regions (read only on this page; Settings → Library → Regions). */
  regions?: readonly { id: string; name: string }[];
};
/** Streamed after the page opens: only the Usage tab shows these. */
export type EmbedsResult = { rows: readonly EmbedRow[]; unavailable: boolean };
/** Streamed after the page opens: which model read the file, and the AI description (admins only). */
export type { AiNote } from "@/lib/ai-description-rules";
import type { AiNote } from "@/lib/ai-description-rules";
import { AssetPreview, AssetImage, hasAlpha, heroFittedStyle, type ImageMatte } from "@/app/components/AssetPreview";
import { AssetStickyStrip } from "@/app/components/AssetStickyStrip";
import {
  ASSET_PAGE_CLASS,
  AssetPageHeader,
  FactsGrid,
  FileContext,
  FileFacts,
  HERO_FRAME_CLASS,
  PreviewMeasures,
  shortDate,
} from "@/app/components/AssetPageParts";
import { RejectedRetentionNotice } from "@/app/components/RejectedRetention";
import { FromFileReadout } from "@/app/components/FromFileReadout";
import { headerStatusPill, heroAspect, heroWatermark, seesFileProvenance } from "@/lib/asset-page-rules";
import { parsePurgedAt, purgedLabel } from "@/lib/rejected-purge";
import { TagList } from "@/app/components/TagList";
import { mergeTagLists, tagAddition, tagRemoval, type TagListItem } from "@/lib/tag-list-rules";
import { EnrichmentFields } from "@/app/components/EnrichmentFields";
import { FileDropZone } from "@/app/components/FileDropZone";
import { CorePromote, type CoreKitOption, type CoreMembershipView } from "@/app/components/CorePromote";
import { committedTags, type EnrichmentDraft } from "@/app/components/reviewEnrichment";
import { needsBrowserRaster } from "@/lib/cloudinary";
import { isCoreAsset } from "@/lib/ai-tag-source";
import { fileAccessPrompt, RESTRICTED_DOWNLOAD_NOTE } from "@/lib/asset-request-rules";
import type { FileActions } from "@/lib/file-action-rules";
import { hasRole, type AppRole } from "@/lib/auth-rules";
import dynamic from "next/dynamic";
import type { GuestShareLevel } from "@/lib/guest-share-rules";
import { can } from "@/lib/access-grant-rules";
import { useAccess } from "@/app/components/ui/AccessContext";
import {
  PRIVACY_ITEM_LABELS,
  RESTRICTION_MESSAGES,
  formatScopes,
  type LinkedReleaseView,
  type ReleaseOption,
  type RestrictionReason,
} from "@/lib/photo-release-rules";
import type { PrivacyHistoryRow } from "@/lib/photo-releases";
import { ExpiryWarning, LinkedReleaseList, ReleaseLinker } from "@/app/components/releases/AssetReleases";
import { DownloadPresetPicker, type DownloadPresetOption } from "@/app/components/DownloadPresetPicker";
import type { PersonalSizeOption } from "@/lib/download-sizes";
import { AssetExpiryCard, ExpiryEditor } from "@/app/components/AssetExpiryCard";
import { useDismiss } from "@/app/components/ui/useDismiss";
import { EmbedPanel, type EmbedPresetChoice, type EmbedRow } from "@/app/components/EmbedPanel";
import { fileTooLargeMessage, MAX_UPLOAD_BYTES } from "@/lib/large-upload";
import { UploadProgressList, type ProgressRow } from "@/app/components/UploadProgressList";
import { CreatorPicker, creatorPayload } from "@/app/components/CreatorPicker";
import { CREATORS_REQUIRED, type AssetCreator } from "@/lib/creator-rules";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";

// Dialogs most visits never open load when first opened (Nov 12 speed list, item 14).
const ShareDialog = dynamic(() => import("@/app/components/ShareDialog").then((m) => m.ShareDialog), { ssr: false });
const GuestAccessDialog = dynamic(() => import("@/app/components/GuestAccessRequest").then((m) => m.GuestAccessDialog), { ssr: false });

function currentVersion(asset: AssetDetail): AssetVersion {
  return (
    asset.versions.find((v) => v.id === asset.current_version_id) ??
    asset.versions[0] ?? {
      id: asset.id,
      version_number: 1,
      cloudinary_public_id: asset.cloudinary_public_id,
      cloudinary_url: asset.cloudinary_url,
      media: asset.media,
      filename: asset.filename,
      mime_type: asset.mime_type,
      file_size_bytes: asset.file_size_bytes,
      uploaded_by: asset.uploaded_by,
      created_at: asset.created_at,
    }
  );
}

/** Images, videos (their poster frame), and browser-rastered files have a still; others get an icon. */
function stillMatte(mime: string, filename: string): ImageMatte | null {
  const raster = needsBrowserRaster(mime, filename);
  if (raster) return "white";
  return mime.startsWith("image/") || mime.startsWith("video/") ? "canvas" : null;
}

export function AssetDetailClient({
  asset,
  facilities,
  membership = null,
  coreAssetHref = null,
  kits = [],
  role,
  releases = [],
  releaseOptions,
  privacyHistory,
  today,
  downloadPresets = [],
  releasesEnabled = true,
  coreEnabled = true,
  expiryEnabled = true,
  rejectedAutoDelete = false,
  canDownloadExpired = false,
  embedEnabled = false,
  embedPresets = [],
  canCreateEmbed = false,
  embedPauseMessage = null,
  embeds,
  embedActorEmail = "",
  embedCanRevokeAny = false,
  accessRequests = false,
  accessRequested = false,
  guestAccess = null,
  personalSizes = [],
  canSaveSize = false,
  initialTab = "",
  showAi = false,
  showAiDescription = false,
  canEditCreators = false,
  aiNote,
  activity = null,
  reviewText = null,
  aiText = null,
  similar = null,
  backs = [],
  actions,
  reviewPanel = null,
}: {
  asset: AssetDetail;
  facilities: Facility[];
  membership?: CoreMembershipView | null;
  /** Branding files: the page listing every version of this logo. */
  coreAssetHref?: string | null;
  kits?: CoreKitOption[];
  role: AppRole;
  releases?: LinkedReleaseView[];
  releaseOptions: Promise<ReleaseOption[]>;
  privacyHistory: Promise<PrivacyHistoryRow[]>;
  today: string;
  downloadPresets?: readonly DownloadPresetOption[];
  releasesEnabled?: boolean;
  coreEnabled?: boolean;
  expiryEnabled?: boolean;
  rejectedAutoDelete?: boolean;
  canDownloadExpired?: boolean;
  embedEnabled?: boolean;
  embedPresets?: readonly EmbedPresetChoice[];
  canCreateEmbed?: boolean;
  embedPauseMessage?: string | null;
  embeds: Promise<EmbedsResult>;
  embedActorEmail?: string;
  embedCanRevokeAny?: boolean;
  accessRequests?: boolean;
  accessRequested?: boolean;
  /** Guests (batch 10-28, item 3): ask for access to this file. Null for everyone else. */
  guestAccess?: { enabled: boolean; level: GuestShareLevel | null; expiresAt?: string | null; pending: boolean } | null;
  personalSizes?: readonly PersonalSizeOption[];
  canSaveSize?: boolean;
  initialTab?: string;
  showAi?: boolean;
  /** Admins only: the AI description. Everyone else sees the AI tags in its place. */
  showAiDescription?: boolean;
  /** Approvers, Admins, and the person reviewing this file: change who made it after upload. */
  canEditCreators?: boolean;
  aiNote: Promise<AiNote>;
  activity?: ReactNode;
  reviewText?: ReactNode;
  aiText?: ReactNode;
  similar?: ReactNode;
  backs?: { href: string; label: string }[];
  /**
   * The buttons and menu items this person may use on this file, worked out on the server from
   * their real access (lib/file-action-rules.ts), matching what each route allows.
   */
  actions: FileActions;
  /** Review card: decisions, the privacy checklist, and review requests (lib/review-requests.ts). */
  reviewPanel?: ReactNode;
}) {
  return (
    <AssetDetailInner
      key={asset.id}
      asset={asset}
      facilities={facilities}
      membership={membership}
      coreAssetHref={coreAssetHref}
      kits={kits}
      role={role}
      releases={releases}
      releaseOptions={releaseOptions}
      privacyHistory={privacyHistory}
      today={today}
      downloadPresets={downloadPresets}
      releasesEnabled={releasesEnabled}
      coreEnabled={coreEnabled}
      expiryEnabled={expiryEnabled}
      rejectedAutoDelete={rejectedAutoDelete}
      canDownloadExpired={canDownloadExpired}
      embedEnabled={embedEnabled}
      embedPresets={embedPresets}
      canCreateEmbed={canCreateEmbed}
      embedPauseMessage={embedPauseMessage}
      embeds={embeds}
      embedActorEmail={embedActorEmail}
      embedCanRevokeAny={embedCanRevokeAny}
      accessRequests={accessRequests}
      accessRequested={accessRequested}
      guestAccess={guestAccess}
      personalSizes={personalSizes}
      canSaveSize={canSaveSize}
      initialTab={initialTab}
      showAi={showAi}
      showAiDescription={showAiDescription}
      canEditCreators={canEditCreators}
      aiNote={aiNote}
      activity={activity}
      reviewText={reviewText}
      aiText={aiText}
      similar={similar}
      backs={backs}
      actions={actions}
      reviewPanel={reviewPanel}
    />
  );
}

function restrictionMessage(reason: string | null | undefined): string | null {
  return reason && reason in RESTRICTION_MESSAGES ? RESTRICTION_MESSAGES[reason as RestrictionReason] : null;
}

function AssetDetailInner({
  asset,
  facilities,
  membership,
  coreAssetHref,
  kits,
  role,
  releases,
  releaseOptions,
  privacyHistory,
  today,
  downloadPresets,
  releasesEnabled,
  coreEnabled,
  expiryEnabled,
  rejectedAutoDelete,
  canDownloadExpired,
  embedEnabled,
  embedPresets,
  canCreateEmbed,
  embedPauseMessage,
  embeds,
  embedActorEmail,
  embedCanRevokeAny,
  accessRequests,
  accessRequested,
  guestAccess,
  personalSizes,
  canSaveSize,
  initialTab,
  showAi,
  showAiDescription,
  canEditCreators,
  aiNote,
  activity,
  reviewText,
  aiText,
  similar,
  backs,
  actions,
  reviewPanel,
}: {
  asset: AssetDetail;
  facilities: Facility[];
  membership: CoreMembershipView | null;
  coreAssetHref: string | null;
  kits: CoreKitOption[];
  role: AppRole;
  releases: LinkedReleaseView[];
  releaseOptions: Promise<ReleaseOption[]>;
  privacyHistory: Promise<PrivacyHistoryRow[]>;
  today: string;
  downloadPresets: readonly DownloadPresetOption[];
  releasesEnabled: boolean;
  coreEnabled: boolean;
  expiryEnabled: boolean;
  rejectedAutoDelete: boolean;
  canDownloadExpired: boolean;
  embedEnabled: boolean;
  embedPresets: readonly EmbedPresetChoice[];
  canCreateEmbed: boolean;
  embedPauseMessage: string | null;
  embeds: Promise<EmbedsResult>;
  embedActorEmail: string;
  embedCanRevokeAny: boolean;
  accessRequests: boolean;
  accessRequested: boolean;
  /** Guests (batch 10-28, item 3): ask for access to this file. Null for everyone else. */
  guestAccess?: { enabled: boolean; level: GuestShareLevel | null; expiresAt?: string | null; pending: boolean } | null;
  personalSizes: readonly PersonalSizeOption[];
  canSaveSize: boolean;
  initialTab: string;
  showAi: boolean;
  showAiDescription: boolean;
  canEditCreators: boolean;
  aiNote: Promise<AiNote>;
  activity: ReactNode;
  reviewText: ReactNode;
  aiText: ReactNode;
  similar: ReactNode;
  backs: { href: string; label: string }[];
  actions: FileActions;
  reviewPanel: ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [draft, setDraft] = useState<EnrichmentDraft>({
    facilityIds: asset.facilities.map((f) => f.id),
    tags: [...asset.tags],
    tagInput: "",
  });
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionProgress, setVersionProgress] = useState<ProgressRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [viewingOverride, setViewingOverride] = useState<string | null>(null);
  const [removedAi, setRemovedAi] = useState<Set<string>>(() => new Set());
  const [aiError, setAiError] = useState<string | null>(null);
  const [rerun, setRerun] = useState<"idle" | "pending" | "done">("idle");
  const [rerunNote, setRerunNote] = useState<string | null>(null);
  const [tab, setTab] = useState(initialTab);
  const [tabFromServer, setTabFromServer] = useState(initialTab);
  if (initialTab !== tabFromServer) {
    setTabFromServer(initialTab);
    setTab(initialTab);
  }
  const [panel, setPanel] = useState<"version" | "core" | "labels" | "creators" | null>(null);
  const [guestAskOpen, setGuestAskOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [creatorDraft, setCreatorDraft] = useState<AssetCreator[]>(() => [...asset.creators]);
  const [creatorError, setCreatorError] = useState<string | null>(null);
  const [creatorBusy, setCreatorBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const aiTags = asset.ai_tags.filter((t) => !removedAi.has(t.name));
  // One tag list (batch 10-28, item 2): people's tags, then AI tags marked "Added by AI". A save shows
  // at once; the next server render replaces it.
  const [tagsOverride, setTagsOverride] = useState<string[] | null>(null);
  const [tagsSeen, setTagsSeen] = useState(asset.tags);
  if (tagsSeen !== asset.tags) {
    setTagsSeen(asset.tags);
    setTagsOverride(null);
  }
  const tags = tagsOverride ?? [...asset.tags];
  const aiTagNames = showAi ? aiTags.map((tag) => tag.name) : [];
  const tagItems = mergeTagLists(tags, aiTagNames);
  const [tagBusy, setTagBusy] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  // Buttons and menu items follow `actions` (lib/file-action-rules.ts): the server's own rule for each
  // action, from the person's role plus access grants plus files they were asked to review.
  const access = useAccess(role);
  const canApprove = hasRole(role, "approver");
  const canReview = can(access, "review_queue");
  const canEditTags = actions.editLabels;
  const canUpload = actions.uploadVersion;
  const coreAsset = isCoreAsset(asset);
  const headingId = useId();

  // A file always opens at the top (preview first). Next skips its own scroll-to-top when the loading
  // placeholder's top is already on screen, so the page kept the Library's scroll position. Runs once
  // per file: refreshes and tab changes keep the reader where they are.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  // More like this's request counts the view (item 16); without it the page counts it itself.
  const countsViewElsewhere = similar != null;
  useEffect(() => {
    if (countsViewElsewhere) return;
    void fetch(`/api/assets/${asset.id}/view`, { method: "POST" });
  }, [asset.id, countsViewElsewhere]);

  const announcedStatus = useAnnouncedStatus(asset.id, asset.status) as typeof asset.status | null;
  const current = currentVersion(asset);
  const viewing =
    asset.versions.find((v) => v.id === (viewingOverride ?? asset.current_version_id)) ?? current;

  async function save() {
    setSaveOk(false);
    const res = await fetch(`/api/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        facility_ids: draft.facilityIds,
        tags: committedTags(draft),
      }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setSaveError(data.error ?? "Could not save.");
      return;
    }
    setSaveError(null);
    setSaveOk(true);
    startTransition(() => router.refresh());
  }

  async function saveCreators() {
    if (creatorDraft.length === 0) {
      setCreatorError(CREATORS_REQUIRED);
      return;
    }
    setCreatorBusy(true);
    setCreatorError(null);
    const res = await fetch(`/api/assets/${asset.id}/creators`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ creators: creatorPayload(creatorDraft) }),
    });
    setCreatorBusy(false);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setCreatorError(data.error ?? "Could not save.");
      return;
    }
    setPanel(null);
    startTransition(() => router.refresh());
  }

  /** Removes one AI tag (it stays removed when the file is read again); the error, or null. */
  async function removeAiTag(name: string): Promise<string | null> {
    const res = await fetch(`/api/assets/${asset.id}/ai-tags`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return data.error ?? "Could not remove AI tag.";
    }
    setRemovedAi((cur) => new Set(cur).add(name));
    return null;
  }

  /** Saves the file's descriptive tags (Edit tags); true when saved. */
  async function saveTags(next: string[]): Promise<boolean> {
    const res = await fetch(`/api/assets/${asset.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tags: next }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setTagError(data.error ?? "Could not save tags.");
      return false;
    }
    setTagsOverride(next);
    setDraft((current) => ({ ...current, tags: [...next] }));
    return true;
  }

  /** A tag change that did not save: the list goes back to what it was, with the reason in a toast. */
  function tagChangeFailed(before: { tags: string[] | null; removed: Set<string> }, message: string) {
    setTagsOverride(before.tags);
    setRemovedAi(before.removed);
    showToast({ text: message, tone: "danger" });
  }

  // Tag edits show at once and are undone if the save fails (Nov 12 speed list, item 7).
  async function addTagWords(words: string): Promise<boolean> {
    const next = tagAddition(words, tags);
    if (!next) return true;
    const before = { tags: tagsOverride, removed: removedAi };
    setTagsOverride(next);
    setTagBusy(true);
    setTagError(null);
    // A dropped connection counts as not saved (and never leaves the list stuck busy).
    const saved = await saveTags(next).catch(() => false);
    setTagBusy(false);
    if (saved) startTransition(() => router.refresh());
    else tagChangeFailed(before, "Could not save tags. The tag was not added.");
    return saved;
  }

  /** Removing a word takes it out of every list it is in, so a person's tag never turns back into an AI tag. */
  async function removeTagItem(item: TagListItem) {
    const plan = tagRemoval(item.name, tags, aiTagNames);
    const before = { tags: tagsOverride, removed: removedAi };
    if (plan.tags) setTagsOverride(plan.tags);
    if (plan.aiTags.length > 0) setRemovedAi((cur) => new Set([...cur, ...plan.aiTags]));
    setTagBusy(true);
    setTagError(null);
    // A dropped connection counts as a failure (and never leaves Add tag's queue stuck on busy).
    const saved = plan.tags ? await saveTags(plan.tags).catch(() => false) : true;
    let failed: string | null = saved ? null : "Could not save tags. The tag is back.";
    for (const name of saved ? plan.aiTags : []) {
      const error = await removeAiTag(name).catch(() => "Could not remove AI tag.");
      if (error) {
        failed = error;
        setTagError(error);
        break;
      }
    }
    setTagBusy(false);
    if (failed) tagChangeFailed(saved && plan.tags ? { ...before, tags: plan.tags } : before, failed);
    startTransition(() => router.refresh());
  }

  async function rerunAiTags() {
    setAiError(null);
    setRerunNote(null);
    setRerun("pending");
    const res = await fetch(`/api/assets/${asset.id}/ai-tags`, { method: "POST" });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      status?: string;
      reason?: string;
    };
    if (!res.ok) {
      setRerun("idle");
      setAiError(data.error ?? "Could not re-run AI tags.");
      return;
    }
    setRemovedAi(new Set());
    setRerunNote(data.status === "skipped" && data.reason ? data.reason : "Tags updated.");
    setRerun("done");
    router.refresh();
  }

  async function onVersionSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fileInput = form.elements.namedItem("file");
    const file =
      fileInput instanceof HTMLInputElement ? (fileInput.files?.[0] ?? null) : null;
    if (!file || file.size === 0) {
      setVersionError("No file provided.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setVersionError(fileTooLargeMessage(file.name, MAX_UPLOAD_BYTES));
      return;
    }

    setBusy(true);
    setVersionError(null);
    try {
      const [{ hashFile }, { uploadNewVersion }] = await Promise.all([
        import("@/app/components/fileHash"),
        import("@/app/components/uploadBatch"),
      ]);
      const content_sha256 = await hashFile(file, (done, total) => {
        if (total > 256 * 1024 * 1024) {
          setVersionProgress({
            name: file.name,
            progress: { phase: "checking", loaded: done, total, note: "Checking the file before upload…" },
          });
        }
      });
      await uploadNewVersion({
        assetId: asset.id,
        file,
        content_sha256,
        onProgress: (next) => setVersionProgress({ name: file.name, progress: next }),
      });
      setVersionProgress(null);
      form.reset();
      setViewingOverride(null);
      startTransition(() => router.refresh());
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : "Upload failed, please try again.");
    } finally {
      setBusy(false);
    }
  }

  const guest = role === "guest";
  const purged = Boolean(parsePurgedAt(asset.purged_at));
  // actions.download is the server's rule: Viewer and up, or a Guest with Full access to this file.
  const downloadBlocked =
    purged ||
    !actions.download ||
    Boolean(membership) ||
    asset.status === "archived" ||
    (asset.status === "restricted" && !canDownloadExpired);
  const expired = asset.restriction_reason === "asset_expired" || Boolean(asset.expired_at);
  const accessPrompt = fileAccessPrompt({
    approver: canApprove,
    guest,
    enabled: accessRequests,
    needsAccess: downloadBlocked && !membership && (asset.status === "restricted" || expired),
    pending: accessRequested,
  });
  const restrictionActions = { restrict: actions.restrict, lift: actions.lift };
  const restrictedDownloadNote = asset.status === "restricted" && !downloadBlocked ? RESTRICTED_DOWNLOAD_NOTE : null;
  // Guests (batch 10-28, item 3): the picture is watermarked unless this file was shared with them;
  // they ask for access here. Full access already downloads, so there is nothing to ask for.
  const guestLevel = guestAccess?.level ?? null;
  const guestCanAsk =
    guest && Boolean(guestAccess?.enabled) && guestLevel !== "full" && !purged && (asset.status === "approved" || asset.status === "restricted");
  const guestNote = !guest || guestLevel === "full"
    ? null
    : asset.status === "restricted" || expired
      ? "This file is restricted, so it stays watermarked for guests."
      : guestLevel === "viewer"
        ? "You can see this file clean. Downloading it needs access."
        : "You're seeing a watermarked preview. Ask for access to see it clean.";
  // Access shared with an end date (Oct 29, 2026, item 5): the guest sees when it ends.
  const guestEnds = guest && guestLevel ? (guestAccess?.expiresAt ?? null) : null;
  const warnings: string[] = [];
  if (asset.status === "archived") warnings.push("This file is archived. Downloads are off.");
  else if (asset.status === "restricted" && !canDownloadExpired) {
    const reason =
      asset.restriction_reason === "asset_expired"
        ? "This file has expired."
        : restrictionMessage(asset.restriction_reason);
    warnings.push([reason, "Downloads and share links are off for this file."].filter(Boolean).join(" "));
  }
  if (asset.status === "rejected" && asset.rejection_reason) warnings.push(`Needs changes: ${asset.rejection_reason}`);
  else if (asset.rejection_reason) warnings.push(`Resubmitted after changes were requested: ${asset.rejection_reason}`);

  const showCompliance = releasesEnabled || expiryEnabled || Boolean(reviewText);
  const showUsage = embedEnabled || Boolean(activity);
  const tabs = [
    ...(asset.versions.length > 0 ? [{ id: "versions", label: "Versions", count: asset.versions.length }] : []),
    ...(showUsage ? [{ id: "usage", label: "Usage" }] : []),
    ...(showCompliance ? [{ id: "compliance", label: "Compliance" }] : []),
    ...(showAi ? [{ id: "ai", label: "AI" }] : []),
  ];
  const active = tabs.some((item) => item.id === tab) ? tab : (tabs[0]?.id ?? "");

  function selectTab(next: string) {
    setTab(next);
    const params = new URLSearchParams(window.location.search);
    if (!next || next === tabs[0]?.id) params.delete("tab");
    else params.set("tab", next);
    const qs = params.toString();
    router.replace(qs ? `${window.location.pathname}?${qs}` : window.location.pathname, { scroll: false });
  }

  async function setRestriction(action: "restrict" | "unrestrict") {
    setStatusBusy(true);
    setStatusError(null);
    try {
      const res = await fetch(`/api/review/${asset.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setStatusError(data.error ?? "Could not update this file.");
        setStatusBusy(false);
        return;
      }
      setStatusBusy(false);
      startTransition(() => router.refresh());
    } catch {
      setStatusError("Could not update this file.");
      setStatusBusy(false);
    }
  }

  async function archiveFile() {
    const ok = await confirmDialog({
      title: "Archive this file?",
      body: "It leaves the Library and downloads turn off. Approvers can still open it.",
      confirmLabel: "Archive",
      tone: "danger",
    });
    if (!ok) return;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const res = await fetch("/api/assets/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "archive", ids: [asset.id] }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; failed?: { reason: string }[] };
      setStatusBusy(false);
      if (!res.ok || (data.failed?.length ?? 0) > 0) {
        setStatusError(data.error ?? data.failed?.[0]?.reason ?? "Could not archive this file.");
        return;
      }
      startTransition(() => router.refresh());
    } catch {
      setStatusError("Could not archive this file.");
      setStatusBusy(false);
    }
  }

  const menuItems: MenuItem[] = [];
  if (!guest) {
    // Share is its own button next to Download (batch 10-29b, item 9); it opens the one Share
    // dialog (batch 10-28, item 5): people, the link, and this page's address.
    if (embedEnabled) menuItems.push({ id: "embed", label: "Embed on a website", onSelect: () => selectTab("usage") });
    if (canUpload) menuItems.push({ id: "version", label: "Upload new version", onSelect: () => setPanel("version") });
    if (coreEnabled && membership) {
      menuItems.push({
        id: "kit",
        label: "Open kit",
        onSelect: () => router.push(`/branding/${membership.kit_id}`),
      });
      if (coreAssetHref) {
        menuItems.push({ id: "versions-of-logo", label: "All versions of this logo", onSelect: () => router.push(coreAssetHref) });
      }
    } else if (actions.addToBranding) {
      menuItems.push({ id: "core", label: "Add to Branding", onSelect: () => setPanel("core") });
    }
    if (actions.setExpiry && expiryEnabled) {
      // A small pop-up in place, anchored to More actions (item 10); the Compliance tab keeps the card.
      menuItems.push({
        id: "expiry",
        label: "Set expiry",
        panel: {
          title: "Set expiry",
          render: (close) => (
            <ExpiryEditor
              assetId={asset.id}
              expiresAt={asset.expires_at ?? null}
              expiryAction={asset.expiry_action === "archive" ? "archive" : "restrict"}
              expiredAt={asset.expired_at ?? null}
              restrictionReason={asset.restriction_reason ?? null}
              status={asset.status}
              role={role}
              canEdit={actions.setExpiry}
              onSaved={close}
              autoFocus
            />
          ),
        },
      });
    }
    if (actions.linkRelease) {
      menuItems.push({ id: "release", label: "Link a photo release", onSelect: () => selectTab("compliance") });
    }
    if (restrictionActions.restrict) {
      menuItems.push({
        id: "restrict",
        label: statusBusy ? "Working…" : "Restrict",
        onSelect: () => void setRestriction("restrict"),
      });
    }
    if (restrictionActions.lift) {
      menuItems.push({
        id: "lift",
        label: statusBusy ? "Working…" : "Lift restriction",
        onSelect: () => void setRestriction("unrestrict"),
      });
    }
    if (actions.rerunAiTags) {
      menuItems.push({
        id: "ai",
        label: rerun === "pending" ? "Tagging…" : "Re-run AI tags",
        onSelect: () => {
          void rerunAiTags();
          selectTab("ai");
        },
      });
    }
    if (actions.archive) {
      menuItems.push({ id: "archive", label: statusBusy ? "Working…" : "Archive", onSelect: () => void archiveFile() });
    }
  }

  const releaseLine = releasesEnabled ? photoReleaseFact(releases) : null;
  const showExpiry = expiryEnabled && (Boolean(asset.expires_at) || expired);
  const factsRow = {
    asset,
    canEditLabels: canEditTags,
    onEditLabels: () => setPanel("labels"),
    onEditCreators: canEditCreators
      ? () => {
          setCreatorDraft([...asset.creators]);
          setCreatorError(null);
          setPanel("creators");
        }
      : null,
    releaseLine,
    showExpiry,
    expired,
    aiTagNames,
    tagList: canEditTags ? (
      <TagList
        items={tagItems}
        onRemove={(item) => void removeTagItem(item)}
        onAdd={addTagWords}
        busy={tagBusy}
        error={tagError}
      />
    ) : null,
  };
  // Viewers and Contributors (item 10): the facts that describe the file up front, everything else
  // under "More details". Who added or approved it is not sent to them (lib/asset-page-rules.ts).
  const simple = !seesFileProvenance(role);
  const editLabelsButton = canEditTags ? (
    <button type="button" className="btn btn-secondary btn-sm" onClick={factsRow.onEditLabels}>
      Edit labels
    </button>
  ) : null;
  const editCreatorsButton = factsRow.onEditCreators ? (
    <button type="button" className="link text-xs" onClick={factsRow.onEditCreators}>
      Edit
    </button>
  ) : null;

  // The page header and the sticky strip draw the same buttons from the same checks; the strip leaves
  // out Other sizes. Download (or what stands in for it) is last, so it sits at the far right.
  const headerActions = (otherSizes: boolean) => (
    <>
      {menuItems.length > 0 ? <MoreActions items={menuItems} /> : null}
      {guest ? null : (
        <button type="button" className="btn btn-secondary" onClick={() => setShareOpen(true)}>
          <Share2 aria-hidden />
          Share
        </button>
      )}
      {membership ? (
        <Link href={`/branding/${membership.kit_id}`} className="btn btn-primary">
          Open kit
        </Link>
      ) : downloadBlocked ? (
        guestCanAsk ? (
          guestAccess?.pending ? (
            <button type="button" className="btn btn-secondary" disabled>
              Access requested
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setGuestAskOpen(true)}>
              Request access
            </button>
          )
        ) : accessPrompt === "requested" ? (
          <button type="button" className="btn btn-secondary" disabled>
            Access requested
          </button>
        ) : accessPrompt === "request" ? (
          <Link href={`/requests/new?asset=${asset.id}`} className="btn btn-primary">
            Request access
          </Link>
        ) : null
      ) : (
        <DownloadPresetPicker
          assetId={asset.id}
          filename={asset.filename}
          mimeType={asset.mime_type}
          presets={downloadPresets}
          variant="detail"
          width={asset.width}
          height={asset.height}
          title={asset.filename}
          tags={[...asset.tags, ...asset.ai_tags.map((tag) => tag.name)]}
          personal={personalSizes}
          canSave={canSaveSize}
          transparent={asset.has_alpha}
          preview={asset.media.original ? { fullUrl: asset.media.full } : null}
          originalOnly={!asset.media.grid}
          otherSizes={otherSizes}
        />
      )}
    </>
  );
  // Restricted (and Expired) is an orange word on the picture, not a pill (item 12); Approved shows
  // to Admins only (item 13). lib/asset-page-rules.ts.
  // A decision made on the Review card shows in the header at once (item 7).
  const headerStatus = headerStatusPill(announcedStatus ?? asset.status, role);
  const watermark = heroWatermark(asset.status, asset.restriction_reason, expiryEnabled);
  const statusLabel = expiryEnabled && asset.restriction_reason === "asset_expired" ? "Expired" : undefined;
  const thumbMatte = stillMatte(asset.mime_type, asset.filename);
  // The preview's picture flies into the strip; when it shows the current image, so does the strip.
  const showingCurrent = viewing.id === current.id && !purged;
  const pictureAspect = showingCurrent && asset.width && asset.height ? asset.width / asset.height : null;
  // Only pictures (not videos, documents, or a PDF's other pages, which may differ) get a fitted frame.
  const heroShape =
    showingCurrent && !asset.mime_type.startsWith("video/") && Boolean(asset.media.detail) ? heroAspect(asset.width, asset.height) : null;
  const stripPicture = showingCurrent && thumbMatte !== null && !asset.mime_type.startsWith("video/") && Boolean(asset.media.detail);
  // Same matte as the preview, so the picture looks the same all the way into the strip.
  const heroMatte = needsBrowserRaster(asset.mime_type, asset.filename) || hasAlpha(asset.mime_type, asset.filename) ? "white" : "canvas";

  const tabsBlock =
    tabs.length > 0 ? (
        <div>
          <div className="flex gap-1 overflow-x-auto border-b border-border" role="tablist" aria-label="File">
            {tabs.map((item) => {
              const on = item.id === active;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  className="btn btn-ghost btn-sm asset-tab"
                  onClick={() => selectTab(item.id)}
                >
                  {item.label}
                  {"count" in item && item.count != null && item.count >= 2 ? <span className="badge ml-1">{item.count}</span> : null}
                </button>
              );
            })}
          </div>
          <div className="pt-4 sm:pt-5" role="tabpanel">
            {active === "versions" ? (
              <VersionList
                versions={asset.versions}
                currentId={current.id}
                viewingId={viewing.id}
                onSelect={setViewingOverride}
              />
            ) : null}
            {active === "usage" ? (
              <div className="space-y-4">
                {embedEnabled ? (
                  <Suspense fallback={<PanelLoading />}>
                    <StreamedEmbedPanel
                      embeds={embeds}
                      assetId={asset.id}
                      mimeType={asset.mime_type}
                      presets={embedPresets}
                      canCreate={canCreateEmbed}
                      pauseMessage={embedPauseMessage}
                      actorEmail={embedActorEmail}
                      canRevokeAny={embedCanRevokeAny}
                    />
                  </Suspense>
                ) : null}
                {activity}
              </div>
            ) : null}
            {active === "compliance" ? (
              <div className="space-y-4">
                {expiryEnabled ? (
                  <AssetExpiryCard
                    assetId={asset.id}
                    expiresAt={asset.expires_at ?? null}
                    expiryAction={asset.expiry_action === "archive" ? "archive" : "restrict"}
                    expiredAt={asset.expired_at ?? null}
                    restrictionReason={asset.restriction_reason ?? null}
                    status={asset.status}
                    role={role}
                    canEdit={actions.setExpiry}
                  />
                ) : null}
                {releasesEnabled ? (
                  <section className="space-y-3" aria-labelledby="releases-heading">
                    <h2 id="releases-heading" className="section-title">
                      Photo releases
                    </h2>
                    <ExpiryWarning releases={releases} today={today} />
                    <LinkedReleaseList
                      assetId={asset.id}
                      releases={releases}
                      today={today}
                      canManage={actions.linkRelease}
                      onChanged={() => startTransition(() => router.refresh())}
                    />
                    {actions.linkRelease ? (
                      <Suspense fallback={<div className="asset-skeleton h-9 w-full max-w-md rounded-md" aria-hidden />}>
                        <StreamedReleaseLinker
                          options={releaseOptions}
                          assetId={asset.id}
                          linkedIds={releases.map((release) => release.id)}
                          onChanged={() => startTransition(() => router.refresh())}
                        />
                      </Suspense>
                    ) : null}
                    <p className="field-hint">If a linked release expires or is revoked, this file is restricted automatically.</p>
                  </section>
                ) : null}
                {canReview && releasesEnabled ? (
                  <Suspense fallback={<PanelLoading />}>
                    <StreamedPrivacyHistory history={privacyHistory} />
                  </Suspense>
                ) : null}
                {reviewText}
              </div>
            ) : null}
            {active === "ai" ? (
              <div className="space-y-4">
                <Suspense fallback={null}>
                  <TaggedBy note={aiNote} />
                </Suspense>
                <p className="text-sm text-ink-muted">
                  {coreAsset
                    ? "Branding files are not auto-tagged."
                    : aiTags.length === 0
                      ? "No AI tags yet. The AI reads each file after upload."
                      : `${aiTags.length === 1 ? "1 AI tag is" : `${aiTags.length} AI tags are`} in Tags, marked with the AI symbol.`}
                </p>
                {aiError ? (
                  <p role="alert" className="text-sm text-danger">
                    {aiError}
                  </p>
                ) : null}
                {actions.rerunAiTags ? (
                  <button
                    type="button"
                    onClick={() => void rerunAiTags()}
                    disabled={rerun === "pending"}
                    className="btn btn-secondary btn-sm"
                  >
                    <Sparkles aria-hidden />
                    {rerun === "pending" ? "Tagging…" : "Re-run AI tags"}
                  </button>
                ) : null}
                {aiText}
              </div>
            ) : null}
          </div>
        </div>
    ) : null;

  // Wall layout (redesign mix): on wide screens the preview sits on a soft stage on the left and the
  // name, actions, and details are a drawer on the right (`.wall-asset` in app/globals.css). The
  // order in the page stays header, preview, More like this, details, so phones read it as before.
  return (
    <div className={`${ASSET_PAGE_CLASS} wall-asset`}>
      <div className="wall-head space-y-3">
        <AssetPageHeader
          headingId={headingId}
          backs={backs}
          filename={asset.filename}
          status={headerStatus}
          statusLabel={statusLabel}
          statusNote={watermark}
          actions={headerActions(true)}
          note={
            restrictedDownloadNote || guestNote || guestEnds ? (
              <p className="text-right text-xs text-ink-muted">
                {restrictedDownloadNote ?? guestNote}
                {guestEnds ? (
                  <>
                    {restrictedDownloadNote || guestNote ? " " : ""}
                    You have this access <AccessEnds expiresAt={guestEnds} lower />.
                  </>
                ) : null}
              </p>
            ) : null
          }
        />
        {shareOpen ? (
          <ShareDialog
            assetId={asset.id}
            filename={asset.filename}
            canShare={actions.shareWithGuests}
            fileLimited={asset.status === "restricted" || expired}
            onClose={() => setShareOpen(false)}
          />
        ) : null}
        {guestAskOpen ? (
          <GuestAccessDialog
            assetIds={[asset.id]}
            names={new Map([[asset.id, asset.filename]])}
            defaultLevel={guestLevel === "viewer" ? "full" : "viewer"}
            onClose={() => setGuestAskOpen(false)}
          />
        ) : null}
        {statusError ? (
          <p role="alert" className="text-sm text-danger">
            {statusError}
          </p>
        ) : null}
        {rerunNote ? <p className="text-sm text-ink-muted">{rerunNote}</p> : null}
        {aiError ? (
          <p role="alert" className="text-sm text-danger">
            {aiError}
          </p>
        ) : null}
        {warnings.length > 0 ? <p className="alert alert-warning px-3 py-1.5 text-sm">{warnings.join(" ")}</p> : null}
        {purged ? null : <RejectedRetentionNotice asset={asset} enabled={rejectedAutoDelete} />}
      </div>
      {/*
        The strip, the stage (preview and More like this), and the content after it are children of this
        column, so the strip stays stuck to the end of the page and the preview can shrink into it
        (AssetStickyStrip).
      */}
      <AssetStickyStrip
        filename={asset.filename}
        // The strip keeps a Restricted pill: by then the preview with its watermark has scrolled away.
        status={(announcedStatus ?? asset.status) === "restricted" ? "restricted" : headerStatus}
        statusLabel={statusLabel}
        thumb={!purged && thumbMatte ? (stripPicture ? asset.media.detail : asset.media.grid) || null : null}
        thumbMatte={stripPicture ? heroMatte : (thumbMatte ?? "canvas")}
        thumbAspect={stripPicture && pictureAspect ? Math.min(16 / 9, Math.max(3 / 4, pictureAspect)) : 4 / 3}
        actions={headerActions(false)}
        headingId={headingId}
      />
      <div className="wall-stage space-y-4 sm:space-y-5">
        <div data-asset-hero="" className="asset-hero mx-auto w-full max-w-[1400px]">
          {backs[0] ? (
            // Wall's lightbox close: back to where the file was opened from (wide screens only).
            <Link href={backs[0].href} className="wall-stage-close" aria-label={`Close, back to ${backs[0].label}`}>
              <X aria-hidden />
            </Link>
          ) : null}
          {/* The frame hugs the picture when its shape is known (item 11); otherwise it keeps the old box. */}
          <div
            className={`asset-hero-fly relative overflow-hidden rounded-xl ${heroShape ? "hero-fitted-frame border border-border" : "bg-subtle"}`}
            style={heroShape ? heroFittedStyle(heroShape) : undefined}
          >
            {watermark && !purged ? (
              <span className="hero-watermark" aria-hidden>
                <span>{watermark}</span>
              </span>
            ) : null}
            <div className={heroShape ? "flex" : HERO_FRAME_CLASS} data-asset-hero-box="">
              {purged ? (
                <div className="flex min-h-56 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface p-6 text-center">
                  <p className="font-medium text-ink">{purgedLabel(asset.status)}</p>
                </div>
              ) : (
                <AssetPreview
                  hero
                  heroAspect={heroShape}
                  version={viewing}
                  source={asset.source}
                  viewAssetId={asset.id}
                  // Every page of the current version of a PDF (item 10).
                  pdfPagesHref={viewing.id === current.id ? `/api/assets/${asset.id}/pdf-pages` : null}
                  // The thumbnail holds the place until the large picture is in, for an earlier
                  // version too (its own thumbnail), so switching versions never flashes empty.
                  placeholder={
                    viewing.id === current.id && asset.media.grid
                      ? {
                          src: asset.media.grid,
                          width: asset.width ?? null,
                          height: asset.height ?? null,
                          alpha: hasAlpha(asset.mime_type, asset.filename),
                        }
                      : viewing.media?.grid
                        ? {
                            src: viewing.media.grid,
                            width: null,
                            height: null,
                            alpha: hasAlpha(viewing.mime_type, viewing.filename),
                          }
                        : null
                  }
                />
              )}
            </div>
            {viewing.id !== current.id ? (
              <p className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-sm text-ink-muted">
                <History className="h-4 w-4" aria-hidden />
                Viewing v{viewing.version_number} (not current).
                <button type="button" className="link" onClick={() => setViewingOverride(null)}>
                  Show current
                </button>
              </p>
            ) : null}
          </div>
          {showingCurrent ? (
            <PreviewMeasures width={asset.width} height={asset.height} fileSizeBytes={asset.file_size_bytes} />
          ) : null}
        </div>
        {similar}
      </div>
      <div className="asset-after space-y-4 sm:space-y-5">
        {!purged && asset.versions.length > 1 ? (
          <ul className="mx-auto flex w-full max-w-[1400px] gap-2 overflow-x-auto" aria-label="Versions">
            {asset.versions.map((version) => (
              <li key={version.id}>
                <VersionThumb
                  version={version}
                  current={version.id === current.id}
                  viewing={version.id === viewing.id}
                  onSelect={() => setViewingOverride(version.id)}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {reviewPanel}
        {simple ? (
          <>
            <FileFacts
              asset={asset}
              simple
              aiTags={aiTagNames}
              tagList={factsRow.tagList}
              editLabels={editLabelsButton}
              editCreators={editCreatorsButton}
            />
            <details className="card group overflow-hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-5 py-3 text-sm font-semibold text-ink">
                More details
                <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              <div className="space-y-4 border-t border-border p-4 sm:p-5">
                <FromFileReadout meta={asset.embedded_metadata ?? null} description />
                {showAi && showAiDescription ? (
                  <Suspense fallback={null}>
                    <StreamedMoreContext {...factsRow} note={aiNote} />
                  </Suspense>
                ) : (
                  <MoreContext {...factsRow} description={null} />
                )}
                {tabsBlock}
              </div>
            </details>
          </>
        ) : (
          <>
            {showAi && showAiDescription ? (
              <Suspense fallback={<FactsRow {...factsRow} description={null} />}>
                <StreamedFactsRow {...factsRow} note={aiNote} />
              </Suspense>
            ) : (
              <FactsRow {...factsRow} description={null} />
            )}
            {tabsBlock ? (
              <section className="card card-section" aria-labelledby="more-details-heading">
                <h2 id="more-details-heading" className="section-title mb-2">
                  More details
                </h2>
                {tabsBlock}
              </section>
            ) : null}
          </>
        )}
      </div>
      {panel === "version" && canUpload ? (
        <PanelDialog title="Upload a new version" onClose={() => setPanel(null)}>
          <p className="text-sm text-ink-muted">
            Replaces the file shown in the library. This stays one row, and earlier files stay in Versions.
            {asset.status === "rejected" ? " A new version sends it back to Review." : " Status stays the same."}
          </p>
          <form onSubmit={onVersionSubmit} className="mt-3 space-y-3">
            <FileDropZone inputClass="field mt-1 w-full" multiple={false} />
            {versionProgress ? (
              <div className="mt-2">
                <UploadProgressList rows={[versionProgress]} variant="inline" />
              </div>
            ) : null}
            <button type="submit" disabled={busy} className="btn btn-primary">
              {busy ? "Uploading…" : "Upload version"}
            </button>
            {versionError ? (
              <p role="alert" className="text-sm text-danger">
                {versionError}
              </p>
            ) : null}
          </form>
        </PanelDialog>
      ) : null}
      {panel === "core" && actions.addToBranding ? (
        <PanelDialog title="Add to Branding" onClose={() => setPanel(null)}>
          <CorePromote
            assetId={asset.id}
            filename={asset.filename}
            mimeType={asset.mime_type}
            membership={membership}
            kits={kits}
          />
        </PanelDialog>
      ) : null}
      {panel === "creators" && canEditCreators ? (
        <PanelDialog title="Edit creators" onClose={() => setPanel(null)}>
          <p id="edit-creators-label" className="text-sm text-ink-muted">
            Who made this file. ALMDAM users or anyone else (a freelancer or an agency). After upload, approvers, admins, and the
            person reviewing this file can change it.
          </p>
          <CreatorPicker value={creatorDraft} onChange={setCreatorDraft} disabled={creatorBusy} labelledBy="edit-creators-label" />
          <div className="mt-3 flex items-center gap-3">
            <button type="button" onClick={() => void saveCreators()} disabled={creatorBusy} className="btn btn-primary">
              {creatorBusy ? "Saving…" : "Save creators"}
            </button>
          </div>
          {creatorError ? (
            <p role="alert" className="mt-2 text-sm text-danger">
              {creatorError}
            </p>
          ) : null}
        </PanelDialog>
      ) : null}
      {panel === "labels" && canEditTags ? (
        <PanelDialog title="Edit labels" onClose={() => setPanel(null)}>
          <EnrichmentFields facilities={facilities} draft={draft} onChange={setDraft} facilityEmptyLabel="Unassigned" />
          <div className="mt-3 flex items-center gap-3">
            <button type="button" onClick={save} className="btn btn-primary">
              Save labels
            </button>
            {isPending ? <span className="text-sm text-ink-muted">Saving…</span> : null}
            {saveOk && !saveError ? <span className="text-sm text-success">Saved.</span> : null}
          </div>
          {saveError ? (
            <p role="alert" className="mt-2 text-sm text-danger">
              {saveError}
            </p>
          ) : null}
        </PanelDialog>
      ) : null}
    </div>
  );
}

function photoReleaseFact(releases: LinkedReleaseView[]): string | null {
  if (releases.length === 0) return null;
  const people = releases.reduce((sum, release) => sum + release.subject_count, 0);
  const status = releases.some((release) => release.status === "revoked")
    ? "Revoked"
    : releases.some((release) => release.status === "expired")
      ? "Expired"
      : "Active";
  const scopes = formatScopes([...new Set(releases.flatMap((release) => release.scopes))]);
  const expiry = releases
    .map((release) => release.expires_on)
    .filter((day): day is string => Boolean(day))
    .sort()[0];
  const until = status === "Active" && expiry ? `until ${shortDate(expiry)}` : "";
  const who = people === 1 ? "1 person" : `${people} people`;
  return [who, status, scopes, until].filter(Boolean).join(" · ");
}

function VersionThumb({
  version,
  current,
  viewing,
  onSelect,
}: {
  version: AssetVersion;
  current: boolean;
  viewing: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`shrink-0 overflow-hidden rounded-md border border-border ${viewing ? "ring-2 ring-ink ring-offset-2" : ""}`}
      aria-current={viewing ? "true" : undefined}
      aria-label={`View version ${version.version_number}${current ? ", current" : ""}`}
    >
      <VersionStill version={version} />
    </button>
  );
}

function VersionStill({ version, className = "h-12 w-16" }: { version: AssetVersion; className?: string }) {
  const matte = stillMatte(version.mime_type, version.filename);
  return matte ? (
    <AssetImage src={version.media.grid} alt="" filename={version.filename} matte={matte} className={className} />
  ) : (
    <span className={`flex items-center justify-center bg-subtle text-xs text-ink-muted ${className}`}>file</span>
  );
}

function VersionList({
  versions,
  currentId,
  viewingId,
  onSelect,
}: {
  versions: AssetVersion[];
  currentId: string;
  viewingId: string;
  onSelect: (id: string) => void;
}) {
  if (versions.length === 0) return <p className="text-sm text-ink-muted">No versions recorded yet.</p>;
  // Newest first, as stored. Choosing a row only shows that version in the preview.
  return (
    <ol className="version-timeline" aria-label="Version history">
      {versions.map((version) => {
        const isCurrent = version.id === currentId;
        const isViewing = version.id === viewingId;
        return (
          <li key={version.id} className="version-timeline-item" data-current={isCurrent ? "" : undefined}>
            <span className="version-timeline-dot" aria-hidden />
            <button
              type="button"
              className="version-timeline-row"
              onClick={() => onSelect(version.id)}
              aria-current={isViewing ? "true" : undefined}
              aria-label={`View version ${version.version_number}${isCurrent ? ", current" : ""}: ${version.filename}`}
            >
              <VersionStill version={version} className="h-10 w-14 rounded" />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ink">
                  <span className="shrink-0 tabular-nums">Version {version.version_number}</span>
                  {isCurrent ? <span className="badge shrink-0">Current</span> : null}
                  {isViewing && !isCurrent ? <span className="shrink-0 text-xs font-medium text-ink-muted">Viewing</span> : null}
                </span>
                <span className="block truncate text-xs text-ink-muted">{version.filename}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function PanelLoading() {
  return (
    <div className="space-y-2" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="asset-skeleton h-4 w-40 rounded" />
      <div className="asset-skeleton h-16 w-full rounded-lg" />
    </div>
  );
}

type FactsRowProps = {
  asset: AssetDetail;
  /** Edit tags (Approvers and Admins by default, or an access grant). */
  canEditLabels: boolean;
  onEditLabels: () => void;
  /** Approvers, Admins, and the person reviewing this file. */
  onEditCreators: (() => void) | null;
  releaseLine: string | null;
  showExpiry: boolean;
  expired: boolean;
  /** AI tags, shown in the one tag list with the AI symbol (batch 10-28, item 2). */
  aiTagNames: string[];
  /** The editable tag list for people with Edit tags; null shows the read-only list. */
  tagList: ReactNode;
};

function FactsRow({ description, ...props }: FactsRowProps & { description: string | null }) {
  const showContext = Boolean(props.releaseLine) || props.showExpiry || Boolean(description);
  return (
    <FactsGrid
      facts={
        <FileFacts
          asset={props.asset}
          aiTags={props.aiTagNames}
          tagList={props.tagList}
          editLabels={
            props.canEditLabels ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={props.onEditLabels}>
                Edit labels
              </button>
            ) : null
          }
          editCreators={
            props.onEditCreators ? (
              <button type="button" className="link text-xs" onClick={props.onEditCreators}>
                Edit
              </button>
            ) : null
          }
        />
      }
      context={
        showContext ? (
          <FileContext
            releaseLine={props.releaseLine}
            showExpiry={props.showExpiry}
            expiresAt={props.asset.expires_at ?? null}
            expired={props.expired}
            description={description}
          />
        ) : null
      }
    />
  );
}

function StreamedFactsRow({ note, ...props }: FactsRowProps & { note: Promise<AiNote> }) {
  return <FactsRow {...props} description={use(note).description} />;
}

/** "More details" (simple layout): photo release, expiry, and the AI description for people who may see it. */
function MoreContext({ description, ...props }: FactsRowProps & { description: string | null }) {
  if (!props.releaseLine && !props.showExpiry && !description) return null;
  return (
    <FileContext
      releaseLine={props.releaseLine}
      showExpiry={props.showExpiry}
      expiresAt={props.asset.expires_at ?? null}
      expired={props.expired}
      description={description}
    />
  );
}

function StreamedMoreContext({ note, ...props }: FactsRowProps & { note: Promise<AiNote> }) {
  return <MoreContext {...props} description={use(note).description} />;
}

function TaggedBy({ note }: { note: Promise<AiNote> }) {
  const { taggedBy } = use(note);
  return taggedBy ? <p className="text-sm text-ink-muted">{taggedBy}</p> : null;
}

function StreamedEmbedPanel({
  embeds,
  ...props
}: Omit<React.ComponentProps<typeof EmbedPanel>, "initial" | "unavailable"> & { embeds: Promise<EmbedsResult> }) {
  const { rows, unavailable } = use(embeds);
  return <EmbedPanel {...props} initial={rows} unavailable={unavailable} />;
}

function StreamedReleaseLinker({
  options,
  ...props
}: Omit<React.ComponentProps<typeof ReleaseLinker>, "options" | "returnTo"> & { options: Promise<ReleaseOption[]> }) {
  return <ReleaseLinker {...props} options={use(options)} returnTo="asset" />;
}

function StreamedPrivacyHistory({ history }: { history: Promise<PrivacyHistoryRow[]> }) {
  return <PrivacyHistory history={use(history)} />;
}

function PrivacyHistory({ history }: { history: PrivacyHistoryRow[] }) {
  return (
    <section aria-labelledby="privacy-history">
      <h2 id="privacy-history" className="section-title">
        Privacy checklist history <span className="badge ml-1">{history.length}</span>
      </h2>
      {history.length === 0 ? (
        <p className="mt-2 text-sm text-ink-muted">No checklist answers recorded yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">When (UTC)</th>
                <th scope="col">Item</th>
                <th scope="col">Answer</th>
                <th scope="col">By</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.id} className={row.current_version ? "" : "text-ink-faint"}>
                  <td className="whitespace-nowrap tabular-nums">{row.checked_at.slice(0, 16).replace("T", " ")}</td>
                  <td>
                    {PRIVACY_ITEM_LABELS[row.item]}
                    {row.intended_uses && row.intended_uses.length > 0 ? (
                      <span className="block text-xs text-ink-muted">Intended: {formatScopes(row.intended_uses)}</span>
                    ) : null}
                    {row.current_version ? null : <span className="block text-xs">Earlier file version</span>}
                  </td>
                  <td>{row.item === "contains_people" ? (row.checked ? "Yes" : "No") : row.checked ? "Ticked" : "Cleared"}</td>
                  <td className="break-all">{row.checked_by}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const mountedSubscribe = () => () => {};

function PanelDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const mounted = useSyncExternalStore(mountedSubscribe, () => true, () => false);
  const titleId = useId();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!mounted) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-scrim/40 p-4 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="card my-8 w-full max-w-lg p-5 shadow-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * One More actions entry: a plain action (`onSelect`), or a small pop-up (`panel`) that opens in
 * place of the menu, anchored to the same button (Set expiry, item 10).
 */
type MenuItem = {
  id: string;
  label: string;
  onSelect?: () => void;
  panel?: { title: string; render: (close: () => void) => ReactNode };
};

function MoreActions({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [panelId, setPanelId] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const panel = items.find((item) => item.id === panelId)?.panel ?? null;
  const closePanel = () => {
    setPanelId(null);
    buttonRef.current?.focus();
  };
  useDismiss(ref, open || panel != null, () => {
    setOpen(false);
    if (panel) closePanel();
  });
  // The menu and its pop-ups hang from the right edge of the whole button row (the nearest positioned
  // parent), not from this button, which sits left of Share and Download.
  return (
    <div ref={ref}>
      <Tooltip label="More actions">
        <button
          ref={buttonRef}
          type="button"
          className="btn btn-ghost btn-icon"
          aria-haspopup="menu"
          aria-expanded={open || panel != null}
          onClick={() => {
            setPanelId(null);
            setOpen((current) => !current);
          }}
        >
          <Ellipsis aria-hidden />
        </button>
      </Tooltip>
      {open ? (
        <div role="menu" className="menu-pop card absolute right-0 top-full z-30 mt-1 w-56 p-1 shadow-pop">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              aria-haspopup={item.panel ? "dialog" : undefined}
              className="block w-full rounded-md px-2.5 py-1.5 text-left text-sm text-ink hover:bg-subtle"
              onClick={() => {
                setOpen(false);
                if (item.panel) setPanelId(item.id);
                else item.onSelect?.();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
      {panel ? (
        <div
          role="dialog"
          aria-labelledby={titleId}
          className="card absolute right-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] space-y-3 p-4 text-left shadow-pop"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id={titleId} className="section-title">
              {panel.title}
            </h2>
            <Tooltip label="Close">
              <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={closePanel}>
                <X aria-hidden />
              </button>
            </Tooltip>
          </div>
          <PanelBody render={panel.render} onClose={closePanel} />
        </div>
      ) : null}
    </div>
  );
}

/** Renders a More actions pop-up's content with its close callback (an event handler, never called while rendering). */
function PanelBody({ render, onClose }: { render: (close: () => void) => ReactNode; onClose: () => void }) {
  return <>{render(onClose)}</>;
}
