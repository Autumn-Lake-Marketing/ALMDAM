"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDuplicatePrompt } from "@/app/components/DuplicateDialog";
import { DropboxChooserButton } from "@/app/components/DropboxChooserButton";
import { dropboxOauthHref, importDropboxWithDupCheck, type DropboxImportMetadata } from "@/app/components/dropboxImport";
import { TagInput } from "@/app/components/TagInput";
import { FileDropZone } from "@/app/components/FileDropZone";
import { FacilityMultiSelect, RegionMultiSelect } from "@/app/components/FacilityPicker";
import { tagsWithTyped } from "@/lib/tag-input-rules";
import { addTags } from "@/app/components/reviewEnrichment";
import { DropboxJobsPanel } from "@/app/components/DropboxJobsPanel";
import type { Facility } from "@/lib/assets";
import { DROPBOX_MAX_FILES, type DropboxFileRef } from "@/lib/dropbox";
import {
  DROPBOX_SOFT_LIMIT,
  dropboxImportNotice,
  dropboxReviewHref,
  dropboxSentDetails,
  largeSelectionWarning,
  tooManyFilesMessage,
} from "@/lib/dropbox-import-rules";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import { fileTooLargeMessage } from "@/lib/large-upload";
import { MAX_ORIGINAL_BYTES, uploadSizeHelp } from "@/lib/originals-config";
import { confirmLeaveIfUploading, useUploadManager } from "@/app/components/UploadManager";
import { showToast } from "@/app/components/ui/ToastHost";
import { estimateUploadTime } from "@/lib/upload-time-estimate";
import { CreatorPicker } from "@/app/components/CreatorPicker";
import { CREATORS_REQUIRED, type AssetCreator } from "@/lib/creator-rules";
import { dropboxReturnPath, UPLOAD_FROM_PARAM, UPLOAD_RETURN_FALLBACK, uploadReturnLabel } from "@/lib/upload-return-rules";

const field = "field mt-1 w-full";

/** A Dropbox pick the server took: the form is replaced by its progress until "Upload more". */
type SentImport = {
  batchId: string | null;
  jobs: number;
  notice: string;
  details: { label: string; value: string }[];
};


export function UploadForm({
  me,
  facilities,
  regions = [],
  error,
  dropboxAppKey,
  expiryEnabled = true,
  maxBytes = MAX_ORIGINAL_BYTES,
  returnTo = UPLOAD_RETURN_FALLBACK,
  reviewHref = null,
}: {
  /** The signed-in uploader: "Who made this?" starts with them. */
  me: { id: string; email: string; displayName?: string | null };
  facilities: Facility[];
  /** The admin-kept Region list; the field shows only when there is one. */
  regions?: Facility[];
  error?: string;
  dropboxAppKey?: string;
  expiryEnabled?: boolean;
  /** Per-file cap: 100 GB with R2 originals, 200 MB on the older path. */
  maxBytes?: number;
  /**
   * The page Upload was opened from, already checked on the server (lib/upload-return-rules.ts). The
   * form goes back there once the files are handed to the upload rail (batch 10-28, item 1).
   */
  returnTo?: string;
  /** People with the Review queue: the rail offers "Go to Review" when the upload finishes. */
  reviewHref?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [jobsVersion, setJobsVersion] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [clientError, setClientError] = useState<string | null>(null);
  const [facilityIds, setFacilityIds] = useState<string[]>([]);
  const [regionIds, setRegionIds] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [creators, setCreators] = useState<AssetCreator[]>(() => [{ user_id: me.id, name: me.displayName || me.email, email: me.email }]);
  const [expiresOn, setExpiresOn] = useState("");
  const [expiryAction, setExpiryAction] = useState<"restrict" | "archive">("restrict");
  const [sent, setSent] = useState<SentImport | null>(null);
  // Files of the sent pick already in Review (Go to Review then opens that upload).
  const [landed, setLanded] = useState(0);
  const sentHeading = useRef<HTMLHeadingElement>(null);
  const [dropboxSession, setDropboxSession] = useState<{ connected: boolean; oauth: boolean } | null>(
    null,
  );
  const formRef = useRef<HTMLFormElement>(null);
  // The form's values as they are now. A Dropbox import reads them when it is sent (after the
  // duplicate check), not when the files were picked, so a tag typed meanwhile is kept.
  const metadataRef = useRef<Omit<DropboxImportMetadata, "uploadedBy">>({ facilityIds, tags, tagInput, expiryAction, creators });
  useEffect(() => {
    metadataRef.current = { facilityIds, tags, tagInput, expiresOn: expiryEnabled ? expiresOn : "", expiryAction, creators };
  });
  const { prompt, dialog } = useDuplicatePrompt(true);
  const router = useRouter();
  const { addBatch } = useUploadManager();
  // Connecting Dropbox leaves the site and comes back to Upload; keep where the person started.
  const uploadPage =
    returnTo === UPLOAD_RETURN_FALLBACK ? "/upload" : `/upload?${UPLOAD_FROM_PARAM}=${encodeURIComponent(returnTo)}`;

  // The sent view takes the form's place: move focus to its heading so it is read out and in view.
  useEffect(() => {
    if (sent) sentHeading.current?.focus();
  }, [sent]);

  useEffect(() => {
    if (!dropboxAppKey) return;
    let cancelled = false;
    fetch("/api/dropbox/session", { credentials: "include" })
      .then((res) => res.json())
      .then((data: { connected?: boolean; oauth?: boolean }) => {
        if (!cancelled) setDropboxSession({ connected: Boolean(data.connected), oauth: Boolean(data.oauth) });
      })
      .catch(() => {
        if (!cancelled) setDropboxSession({ connected: false, oauth: false });
      });
    return () => {
      cancelled = true;
    };
  }, [dropboxAppKey]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const selected = files.filter((f) => f.size > 0);
    if (selected.length === 0) {
      setClientError("No file provided.");
      return;
    }
    const oversized = selected.find((f) => f.size > maxBytes);
    if (oversized) {
      setClientError(fileTooLargeMessage(oversized.name, maxBytes));
      return;
    }
    if (creators.length === 0) {
      setClientError(CREATORS_REQUIRED);
      return;
    }

    // Hand off right away. Reading and hashing the files, the duplicate check, and the upload
    // itself all run in the background manager, and the sidebar shows what it is doing.
    const uploadedBy = String(new FormData(e.currentTarget).get("uploaded_by") ?? "");
    addBatch({
      jobs: selected.map((file) => ({
        id: "",
        file,
        status: "queued" as const,
        progress: { phase: "waiting" as const, loaded: 0, total: file.size },
      })),
      metadata: {
        facilityIds,
        regionIds,
        uploadedBy,
        tags: tagsWithTyped(tags, tagInput).join(","),
        expiresOn: expiryEnabled ? expiresOn : "",
        expiryAction,
        creators,
      },
      followUp: reviewHref ? { href: reviewHref, label: "Go to Review" } : undefined,
    });

    const timeEstimate = estimateUploadTime(selected.reduce((sum, f) => sum + f.size, 0));
    showToast({ text: `Upload started. ${timeEstimate}` });
    setClientError(null);
    setFiles([]);
    router.push(returnTo);
  }

  function currentMetadata(): DropboxImportMetadata {
    const form = formRef.current;
    // "Uploaded by" is an uncontrolled field: read it from the form itself.
    return { ...metadataRef.current, uploadedBy: form ? String(new FormData(form).get("uploaded_by") ?? "").trim() : "" };
  }

  async function onDropboxFiles(selected: DropboxFileRef[]) {
    if (creators.length === 0) {
      setClientError(CREATORS_REQUIRED);
      return;
    }
    if (selected.length > DROPBOX_MAX_FILES) {
      setClientError(tooManyFilesMessage(DROPBOX_MAX_FILES));
      return;
    }
    const warning = largeSelectionWarning(selected.length);
    if (
      warning &&
      !(await confirmDialog({ title: `Import ${selected.length.toLocaleString("en-US")} files?`, body: warning, confirmLabel: "Import them" }))
    ) {
      return;
    }
    setBusy(true);
    setClientError(null);
    setNotice(null);
    try {
      // What the import actually carried, read when it was sent (after the duplicate check).
      let sentWith: DropboxImportMetadata | null = null;
      const result = await importDropboxWithDupCheck({
        files: selected,
        metadata: () => (sentWith = currentMetadata()),
        prompt,
      });
      if ("empty" in result) {
        setBusy(false);
        if (result.skippedAsCopies > 0) setNotice(dropboxImportNotice({ jobs: 0, alreadyThere: result.skippedAsCopies, failed: [] }));
        else setClientError("No files imported.");
        return;
      }
      if (result.jobs > 0 || result.failed.length > 0) {
        // Files keep importing on the server. The form is done with them: show their progress, Go to
        // Review, and Upload more instead of fields that would no longer apply to these files.
        setBusy(false);
        setJobsVersion((v) => v + 1);
        setLanded(0);
        const meta: DropboxImportMetadata = sentWith ?? currentMetadata();
        const names = new Map(facilities.map((facility) => [facility.id, facility.name]));
        setSent({
          batchId: result.batchId,
          jobs: result.jobs,
          notice: dropboxImportNotice({
            jobs: result.jobs,
            alreadyThere: result.skippedAsCopies + result.alreadyThere,
            failed: result.failed,
            background: result.background,
          }),
          details: dropboxSentDetails({
            facilityNames: meta.facilityIds.map((id) => names.get(id) ?? "Unknown facility"),
            tags: addTags(meta.tags, meta.tagInput),
            creatorNames: (meta.creators ?? []).map((creator) => creator.name || creator.email || "").filter(Boolean),
            uploadedBy: meta.uploadedBy,
            expiresOn: meta.expiresOn,
            expiryAction: meta.expiryAction,
          }),
        });
        if (result.jobs > 0) {
          showToast({
            text: `Dropbox import started. ${result.jobs === 1 ? "1 file is" : `${result.jobs.toLocaleString("en-US")} files are`} importing in the background.`,
          });
        }
        return;
      }
      router.push(dropboxReturnPath(result.redirect, returnTo));
    } catch (err) {
      setBusy(false);
      const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code) : "";
      if (code === "dropbox_auth") {
        void confirmLeaveIfUploading().then((ok) => {
          if (ok) window.location.href = dropboxOauthHref(uploadPage);
        });
        return;
      }
      // Never a raw parser message: dropboxImport.ts turns timeouts and error pages into a sentence.
      setJobsVersion((v) => v + 1);
      setClientError(err instanceof Error ? err.message : "Dropbox import failed.");
    }
  }

  /** Back to an empty form for the next pick (or local files). */
  function uploadMore() {
    setSent(null);
    setLanded(0);
    setNotice(null);
    setClientError(null);
    setFacilityIds([]);
    setRegionIds([]);
    setFiles([]);
    setTags([]);
    setTagInput("");
    setCreators([{ user_id: me.id, name: me.displayName || me.email, email: me.email }]);
    setExpiresOn("");
    setExpiryAction("restrict");
  }

  if (sent) {
    const goReview = dropboxReviewHref({ reviewHref, batchId: sent.batchId, landed });
    return (
      <section className="card space-y-5 p-5 sm:p-6" aria-labelledby="dropbox-sent-title">
        <div>
          <h2 id="dropbox-sent-title" ref={sentHeading} tabIndex={-1} className="section-title" style={{ outline: "none" }}>
            {sent.jobs > 0 ? "Importing from Dropbox" : "Dropbox import"}
          </h2>
          <p role="status" className="mt-1 text-sm text-ink-muted">
            {sent.notice}
          </p>
        </div>

        <div className="rounded-lg bg-subtle px-4 py-3 text-sm">
          <p className="field-label">Sent with</p>
          <dl className="mt-1 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
            {sent.details.map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-ink-muted">{row.label}</dt>
                <dd className="min-w-0 break-words text-ink">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-ink-muted">
            These went with the files. To change them now, edit the files{reviewHref ? " in Review" : " once they are reviewed"}.
          </p>
        </div>

        <DropboxJobsPanel refreshKey={jobsVersion} batchId={sent.batchId} reviewHref={reviewHref} onSummary={(summary) => setLanded(summary.done)} />

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
          <span className="mr-auto text-xs text-ink-muted">Files keep importing if you leave this page.</span>
          <button type="button" className="btn btn-secondary" onClick={uploadMore}>
            Upload more
          </button>
          {goReview ? (
            <Link href={goReview} className="btn btn-primary">
              Go to Review
            </Link>
          ) : (
            <Link href={returnTo} className="btn btn-primary">
              {uploadReturnLabel(returnTo)}
            </Link>
          )}
        </div>
      </section>
    );
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="card space-y-5 p-5 sm:p-6">
      {dialog}
      <h2 className="section-title">Upload an asset</h2>

      {notice && !clientError ? (
        <p role="status" className="alert">
          {notice}
        </p>
      ) : null}
      {(clientError || error) && (
        <p role="alert" className="alert alert-danger">
          {clientError ?? error}
        </p>
      )}

      <label className="block text-sm">
        <span className="field-label">Facilities (optional)</span>
        <FacilityMultiSelect
          facilities={facilities}
          value={facilityIds}
          onChange={setFacilityIds}
          placeholder="No facility / unassigned"
        />
      </label>

      {regions.length > 0 ? (
        <label className="block text-sm">
          <span className="field-label">Regions (optional)</span>
          <RegionMultiSelect regions={regions} value={regionIds} onChange={setRegionIds} />
          <span className="field-hint mt-1 block">For files uploaded from this computer. Dropbox imports do not carry regions yet.</span>
        </label>
      ) : null}

      <div className="text-sm">
        <span className="field-label">Files (any type)</span>
        <span className="block text-xs text-ink-muted">{uploadSizeHelp(maxBytes)}. Big files upload in parts and pick up where they stopped if the connection drops.</span>
        <FileDropZone
          inputClass={field}
          files={files}
          onChange={setFiles}
          preview
          disabled={busy}
        />
        {dropboxAppKey ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-subtle px-3 py-2.5">
            <DropboxChooserButton appKey={dropboxAppKey} disabled={busy} onChoose={onDropboxFiles} />
            <span className="text-xs text-ink-muted">
              Multi-select in Dropbox, up to {DROPBOX_MAX_FILES.toLocaleString("en-US")} files at a time (more than{" "}
              {DROPBOX_SOFT_LIMIT} takes a while). Same pending Review pipeline as a local upload. Files import in the
              background; you can leave this page.
            </span>
            {dropboxSession?.oauth ? (
              <a href={dropboxOauthHref(uploadPage)} className="text-xs link">
                {dropboxSession.connected ? "Reconnect Dropbox" : "Connect Dropbox (Send to ALMDAM)"}
              </a>
            ) : null}
          </div>
        ) : null}
        {dropboxAppKey ? <DropboxJobsPanel refreshKey={jobsVersion} reviewHref={reviewHref} /> : null}
      </div>

      <div className="text-sm">
        <span id="creators-label" className="field-label">
          Who made this?
        </span>
        <span className="block text-xs text-ink-muted">
          Everyone who made these files: ALMDAM users or anyone else (a freelancer or an agency). Dropbox imports use this list too.
        </span>
        <CreatorPicker value={creators} onChange={setCreators} disabled={busy} labelledBy="creators-label" />
      </div>

      <label className="block text-sm">
        <span className="field-label">Uploaded by (optional display name)</span>
        <input type="text" name="uploaded_by" className={field} />
      </label>

      {expiryEnabled ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="field-label">Expires on (optional)</span>
            <input type="date" className={field} value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
          </label>
          <label className="block text-sm">
            <span className="field-label">When it expires</span>
            <select
              className={field}
              value={expiryAction}
              onChange={(event) => setExpiryAction(event.target.value === "archive" ? "archive" : "restrict")}
            >
              <option value="restrict">Restrict</option>
              <option value="archive">Archive</option>
            </select>
          </label>
        </div>
      ) : null}

      <label className="block text-sm">
        <span className="field-label">Descriptive tags (optional)</span>
        <TagInput
          tags={tags}
          input={tagInput}
          disabled={busy}
          onChange={(nextTags, nextInput) => {
            setTags(nextTags);
            setTagInput(nextInput);
          }}
        />
      </label>

      <div className="flex items-center justify-end gap-3 border-t border-border pt-4">
        <span className="mr-auto text-xs text-ink-muted">
          New uploads are reviewed before they appear in the Library. You go back to the page you came from while they upload.
        </span>
        <button type="submit" disabled={busy} className="btn btn-primary">
          {busy ? "Uploading…" : "Upload"}
        </button>
      </div>
    </form>
  );
}
