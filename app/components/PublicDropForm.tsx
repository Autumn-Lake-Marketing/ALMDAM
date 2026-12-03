"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { TagInput } from "@/app/components/TagInput";
import { FacilityMultiSelect, RegionMultiSelect } from "@/app/components/FacilityPicker";
import { FileDropZone } from "@/app/components/FileDropZone";
import { TagChipPick } from "@/app/components/TagChipPick";
import { AssetImage } from "@/app/components/AssetPreview";
import {
  applyDuplicateChoices,
  hashFiles,
  lookupDuplicates,
  useDuplicatePrompt,
} from "@/app/components/DuplicateDialog";
import { addTags, committedTags, type EnrichmentDraft } from "@/app/components/reviewEnrichment";
import { plainListKeyBlocks } from "@/lib/tag-input-rules";
import {
  resumeFor,
  UPLOAD_FAILED,
  uploadFiles,
  uploadNewVersion,
  type FileProgress,
} from "@/app/components/uploadBatch";
import type { AssetStatus, Facility } from "@/lib/assets";
import { type UploadSignResponse } from "@/lib/upload-sign";
import type { MediaUrls } from "@/lib/media";
import { hashFile } from "@/app/components/fileHash";
import { fileTooLargeMessage, formatMegabytes } from "@/lib/large-upload";
import { MAX_ORIGINAL_BYTES } from "@/lib/originals-config";
import { UploadProgressList, type ProgressRow } from "@/app/components/UploadProgressList";
import { CREATORS_REQUIRED, MAX_CREATORS } from "@/lib/creator-rules";

/** "Jane Doe, Studio North" → ["Jane Doe", "Studio North"] (the server checks each name again). */
function publicCreatorNames(text: string): string[] {
  const names = text
    .split(/[,;\n]/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  return [...new Set(names)].slice(0, MAX_CREATORS);
}

const field = "field mt-1 w-full";

const DEFAULT_MAX_FILES = 50;

const EMPTY_DRAFT: EnrichmentDraft = { facilityIds: [], tags: [], tagInput: "" };

export type PublicDropLink = {
  token: string;
  require_name: boolean;
  require_email: boolean;
  /** "Who made this?" must be filled in. Off: optional; blank credits the submitter. */
  require_creator: boolean;
  allowed_mime_prefixes: string[];
  max_file_size_bytes: number | null;
  max_file_count: number | null;
  preset_tags: string[];
  access_email: string | null;
  shared_gallery: boolean;
  core: boolean;
};

function acceptAttr(prefixes: string[]): string | undefined {
  if (prefixes.length === 0) return undefined;
  return prefixes.map((p) => `${p}/*`).join(",");
}

export type PublicLinkAsset = {
  id: string;
  filename: string;
  media: MediaUrls;
  mime_type: string;
  status: AssetStatus;
  rejection_reason: string | null;
  /** Set when stored copies of this rejected file are already gone. */
  purged?: boolean;
  /** "Resubmit by …" or "File deleted (rejected)", only while auto-delete is on. */
  retentionNote?: string | null;
};

export function PublicDropForm({
  link,
  facilities,
  regions = [],
  linkAssets = [],
  globalMaxBytes = MAX_ORIGINAL_BYTES,
}: {
  link: PublicDropLink;
  facilities: Facility[];
  /** Regions the visitor may add (Settings → Library → Regions). The link's own always apply. */
  regions?: Facility[];
  linkAssets?: PublicLinkAsset[];
  /** 100 GB with R2 originals, 200 MB on the older path. A link may set less. */
  globalMaxBytes?: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [draft, setDraft] = useState<EnrichmentDraft>(EMPTY_DRAFT);
  const [regionIds, setRegionIds] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<ProgressRow[]>([]);
  // "Who made this?" is always shown. When the link requires it, it follows "Your name" until the
  // visitor types something else; when optional it stays blank (blank credits the submitter).
  const [creatorText, setCreatorText] = useState("");
  const [creatorTouched, setCreatorTouched] = useState(false);
  const followName = (value: string) => {
    if (link.require_creator && !creatorTouched) setCreatorText(value);
  };
  const { prompt, dialog } = useDuplicatePrompt(false);

  // beforeunload warning while uploads are in progress
  useEffect(() => {
    if (!busy) return;

    function handleBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      return (e.returnValue = "");
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [busy]);

  const maxBytes = link.max_file_size_bytes && link.max_file_size_bytes > 0
    ? Math.min(link.max_file_size_bytes, globalMaxBytes)
    : globalMaxBytes;
  const maxCount = link.max_file_count && link.max_file_count >= 1
    ? link.max_file_count
    : DEFAULT_MAX_FILES;
  function togglePreset(tag: string) {
    setDraft((cur) => {
      const has = cur.tags.some((t) => t.toLowerCase() === tag.toLowerCase());
      return {
        ...cur,
        tags: has
          ? cur.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase())
          : addTags(cur.tags, tag),
      };
    });
  }

  function dropFile(file: File) {
    setFiles((cur) => cur.filter((f) => f !== file));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const selected = files.filter((f) => f.size > 0);
    if (selected.length === 0) {
      setError("No file provided.");
      return;
    }
    if (selected.length > maxCount) {
      setError(`Too many files (max ${maxCount}).`);
      return;
    }
    const oversized = selected.find((f) => f.size > maxBytes);
    if (oversized) {
      setError(fileTooLargeMessage(oversized.name, maxBytes));
      return;
    }
    const prefixes = link.allowed_mime_prefixes;
    if (prefixes.length > 0) {
      const bad = selected.find((f) => {
        const top = (f.type.split("/")[0] || "application").toLowerCase();
        return !prefixes.includes(top);
      });
      if (bad) {
        setError(`File "${bad.name}" is not an allowed type.`);
        return;
      }
    }

    const submitterName = String(new FormData(form).get("submitter_name") ?? "");
    const submitterEmail =
      String(new FormData(form).get("submitter_email") ?? "") || link.access_email || "";
    if (link.require_name && !submitterName.trim()) {
      setError("Name is required.");
      return;
    }
    if (link.require_email && !submitterEmail.trim()) {
      setError("Email is required.");
      return;
    }
    const creators = publicCreatorNames(creatorText);
    if (link.require_creator && creators.length === 0) {
      setError(CREATORS_REQUIRED);
      return;
    }

    const visitorTags = committedTags(draft);
    const chosenPresets = link.preset_tags.filter((p) =>
      visitorTags.some((t) => t.toLowerCase() === p.toLowerCase()),
    );

    setBusy(true);
    setError(null);
    setOk(null);

    setProgress(selected.map((file) => ({ name: file.name, progress: { phase: "waiting", loaded: 0, total: file.size } })));
    const update = (file: File, next: FileProgress) => {
      const index = selected.indexOf(file);
      setProgress((cur) => cur.map((row, i) => (i === index ? { ...row, progress: next } : row)));
    };
    try {
      const hashed = await hashFiles(selected, (i, done, total) => {
        const file = selected[i];
        if (file && total > 256 * 1024 * 1024) {
          update(file, { phase: "checking", loaded: done, total, note: "Checking the file before upload…" });
        }
      });
      let toUpload = hashed;
      let skipped = 0;
      if (link.shared_gallery) {
        const matches = await lookupDuplicates(hashed, link.token);
        const resolved = await applyDuplicateChoices(hashed, matches, prompt, (item) => {
          dropFile(item.file);
        });
        toUpload = resolved.upload;
        skipped = resolved.skipped.length;
      }
      if (toUpload.length === 0) {
        setBusy(false);
        setOk(skipped ? "No files uploaded." : null);
        return;
      }

      const signRes = await fetch("/api/upload/sign", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          count: toUpload.length,
          upload_link_token: link.token,
          facility_ids: draft.facilityIds,
          mimes: toUpload.map((u) => u.file.type),
          sizes: toUpload.map((u) => u.file.size),
          resume: resumeFor(
            toUpload.map((u) => u.file),
            { uploadLinkToken: link.token },
          ),
        }),
      });
      const signed = (await signRes.json()) as UploadSignResponse;
      if (!signRes.ok) throw new Error(signed.error ?? UPLOAD_FAILED);

      const { succeeded, failed } = await uploadFiles(toUpload, signed, {
        ctx: { uploadLinkToken: link.token },
        onProgress: (i, next) => {
          const file = toUpload[i]?.file;
          if (file) update(file, next);
        },
      });
      if (succeeded.length > 0) {
        const completeRes = await fetch("/api/upload", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            upload_link_token: link.token,
            submitter_name: submitterName,
            submitter_email: submitterEmail,
            ...(creators.length > 0 ? { creators } : {}),
            facility_ids: draft.facilityIds,
            ...(regionIds.length > 0 ? { region_ids: regionIds } : {}),
            tags: visitorTags,
            preset_tags: chosenPresets,
            assets: succeeded,
          }),
        });
        const complete = (await completeRes.json()) as { error?: string };
        if (!completeRes.ok) throw new Error(complete.error ?? UPLOAD_FAILED);
      }
      if (failed.length) {
        throw new Error(
          `Uploaded ${succeeded.length} of ${toUpload.length}. Failed: ${failed.map((f) => `${f.name} (${f.error})`).join("; ")}`,
        );
      }
      const skipNote = skipped ? ` ${skipped} ${skipped === 1 ? "file was" : "files were"} skipped as duplicates.` : "";
      const fileWord = succeeded.length === 1 ? "file" : "files";
      setOk(`Upload complete! ${succeeded.length} ${fileWord} sent to Review.${skipNote}`);
      setFiles([]);
      setDraft(EMPTY_DRAFT);
      setRegionIds([]);
      setCreatorText("");
      setCreatorTouched(false);
      form.reset();
      setBusy(false);
      router.refresh();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : UPLOAD_FAILED);
    }
  }

  const typeHint =
    link.allowed_mime_prefixes.length > 0
      ? link.allowed_mime_prefixes.join(", ")
      : "any type";

  return (
    <>
    <form onSubmit={onSubmit} className="card space-y-5 p-5 sm:p-6">
      {dialog}
      {link.core ? (
        <p className="alert border-border bg-subtle text-ink-muted">
          Files in this drop become a Branding kit (logos and variants grouped together).
        </p>
      ) : null}
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}
      {ok && (
        <p role="status" className="alert alert-success">{ok}</p>
      )}

      {link.require_name && (
        <label className="block text-sm">
          <span className="field-label">Your name</span>
          <input type="text" name="submitter_name" required className={field} onChange={(event) => followName(event.target.value)} />
        </label>
      )}
      {link.require_email && (
        <label className="block text-sm">
          <span className="field-label">Your email</span>
          <input
            type="email"
            name="submitter_email"
            required
            defaultValue={link.access_email ?? ""}
            className={field}
          />
        </label>
      )}

      <label className="block text-sm">
        <span className="field-label">
          {link.require_creator ? "Who made this? (required)" : "Who made this? (optional)"}
        </span>
        <input
          type="text"
          name="creators"
          required={link.require_creator}
          maxLength={600}
          value={creatorText}
          onChange={(event) => {
            setCreatorTouched(true);
            setCreatorText(event.target.value);
          }}
          className={field}
          placeholder="Photographer, designer, or agency"
          enterKeyHint="done"
          onKeyDown={(event) => {
            // A comma-separated list: Enter here never sends the upload (the Upload button does).
            if (plainListKeyBlocks({ key: event.key, isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode })) {
              event.preventDefault();
            }
          }}
        />
        <span className="field-hint">
          The person or team who took the photo or made the file. Separate several names with commas.
          {link.require_creator ? null : " Leave it blank if it was you."}
        </span>
      </label>

      <div className="text-sm">
        <span className="field-label">
          Files ({typeHint}, up to {formatMegabytes(maxBytes)} per file, {maxCount} at a time)
        </span>
        <FileDropZone
          inputClass={field}
          accept={acceptAttr(link.allowed_mime_prefixes)}
          files={files}
          onChange={setFiles}
          preview
          disabled={busy}
        />
        {progress.length > 0 ? (
          <div className="mt-3">
            <UploadProgressList rows={progress} />
          </div>
        ) : null}
      </div>

      <details className="group rounded-lg border border-border bg-subtle/60 p-4">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-ink">
          Advanced options
          <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          {!link.require_name && (
            <label className="block text-sm">
              <span className="field-label">Your name (optional)</span>
              <input type="text" name="submitter_name" className={field} onChange={(event) => followName(event.target.value)} />
            </label>
          )}
          {!link.require_email && (
            <label className="block text-sm">
              <span className="field-label">Your email (optional)</span>
              <input
                type="email"
                name="submitter_email"
                defaultValue={link.access_email ?? ""}
                className={field}
              />
            </label>
          )}

          <label className="block text-sm">
            <span className="field-label">Facilities (optional)</span>
            <FacilityMultiSelect
              facilities={facilities}
              value={draft.facilityIds}
              onChange={(facilityIds) => setDraft((cur) => ({ ...cur, facilityIds }))}
              placeholder="No facility / unassigned"
            />
          </label>

          {regions.length > 0 ? (
            <label className="block text-sm">
              <span className="field-label">Regions (optional)</span>
              <RegionMultiSelect regions={regions} value={regionIds} onChange={setRegionIds} />
            </label>
          ) : null}

          <fieldset className="text-sm">
            <legend className="field-label">Tags (optional)</legend>
            <TagInput
              tags={draft.tags}
              input={draft.tagInput}
              ariaLabel="Tags"
              onChange={(tags, tagInput) => setDraft((cur) => ({ ...cur, tags, tagInput }))}
            />
            <TagChipPick options={link.preset_tags} value={draft.tags} onToggle={togglePreset} />
          </fieldset>
        </div>
      </details>

      <div className="flex justify-end border-t border-border pt-4">
        <button type="submit" disabled={busy} className="btn btn-primary btn-lg">
          {busy ? "Uploading…" : "Upload"}
        </button>
      </div>
    </form>
    <PublicLinkAssets
      token={link.token}
      sharedGallery={link.shared_gallery}
      assets={linkAssets}
      accept={acceptAttr(link.allowed_mime_prefixes)}
      maxBytes={maxBytes}
      allowedPrefixes={link.allowed_mime_prefixes}
    />
    </>
  );
}

function PublicLinkAssets({
  token,
  sharedGallery,
  assets,
  accept,
  maxBytes,
  allowedPrefixes,
}: {
  token: string;
  sharedGallery: boolean;
  assets: PublicLinkAsset[];
  accept?: string;
  maxBytes: number;
  allowedPrefixes: string[];
}) {
  const router = useRouter();
  const rejected = assets.filter((a) => a.status === "rejected");
  const gallery = sharedGallery ? assets.filter((a) => a.status === "approved") : [];
  if (rejected.length === 0 && gallery.length === 0 && !sharedGallery) return null;

  return (
    <div className="space-y-6">
      {rejected.length > 0 ? (
        <section className="space-y-3">
          <h2 className="section-title flex items-center gap-2">
            Needs changes
            <StatusPill status="rejected" label={String(rejected.length)} />
          </h2>
          <ul className="space-y-3">
            {rejected.map((asset) => (
              <li key={asset.id}>
                <ResubmitCard
                  asset={asset}
                  token={token}
                  accept={accept}
                  maxBytes={maxBytes}
                  allowedPrefixes={allowedPrefixes}
                  onDone={() => router.refresh()}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {sharedGallery ? (
        <section className="space-y-3">
          <h2 className="section-title">Already uploaded</h2>
          {gallery.length === 0 ? (
            <div className="empty-state py-8">
              <p className="text-sm text-ink-muted">No files yet.</p>
            </div>
          ) : (
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {gallery.map((a) => (
                <li key={a.id} className="card overflow-hidden">
                  <AssetImage
                    src={a.media.grid}
                    alt={a.filename}
                    className="aspect-[4/3] w-full"
                  />
                  <p className="truncate border-t border-border px-3 py-2 text-xs font-medium text-ink" title={a.filename}>
                    {a.filename}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}

function ResubmitCard({
  asset,
  token,
  accept,
  maxBytes,
  allowedPrefixes,
  onDone,
}: {
  asset: PublicLinkAsset;
  token: string;
  accept?: string;
  maxBytes: number;
  allowedPrefixes: string[];
  onDone: () => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressRow | null>(null);

  // beforeunload warning while uploading
  useEffect(() => {
    if (!busy) return;

    function handleBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault();
      return (e.returnValue = "");
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [busy]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = files[0];
    if (!file || file.size === 0) {
      setError("Choose a replacement file.");
      return;
    }
    if (file.size > maxBytes) {
      setError(fileTooLargeMessage(file.name, maxBytes));
      return;
    }
    if (allowedPrefixes.length > 0) {
      const top = (file.type.split("/")[0] || "application").toLowerCase();
      if (!allowedPrefixes.includes(top)) {
        setError(`File "${file.name}" is not an allowed type.`);
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const content_sha256 = await hashFile(file, (done, total) => {
        if (total > 256 * 1024 * 1024) {
          setProgress({ name: file.name, progress: { phase: "checking", loaded: done, total, note: "Checking the file before upload…" } });
        }
      });
      await uploadNewVersion({
        assetId: asset.id,
        file,
        content_sha256,
        uploadLinkToken: token,
        onProgress: (next) => setProgress({ name: file.name, progress: next }),
      });
      setFiles([]);
      setBusy(false);
      onDone();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Could not resubmit.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="card overflow-hidden border-status-rejected-ring">
      <div className="flex flex-wrap gap-4 p-4">
        {asset.purged ? (
          <div className="flex h-20 w-28 items-center justify-center rounded-md border border-border bg-subtle px-2 text-center text-xs text-ink-muted">
            File deleted (rejected)
          </div>
        ) : (
          <AssetImage
            src={asset.media.grid}
            alt={asset.filename}
            className="h-20 w-28 rounded-md border border-border"
          />
        )}
        <div className="min-w-0 flex-1 space-y-2">
          <p className="truncate text-sm font-medium text-ink" title={asset.filename}>
            {asset.filename}
          </p>
          <p className="alert alert-warning">
            Needs changes: {asset.rejection_reason || "Please upload a new file."}
          </p>
          {asset.retentionNote && !asset.purged ? (
            <p className="text-sm font-medium text-ink">{asset.retentionNote}</p>
          ) : null}
          <FileDropZone
            inputClass={field}
            multiple={false}
            accept={accept}
            files={files}
            onChange={setFiles}
            preview
            disabled={busy}
            required={false}
          />
          {progress ? <UploadProgressList rows={[progress]} /> : null}
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? "Uploading…" : "Resubmit"}
          </button>
          {error ? (
            <p role="alert" className="alert alert-danger">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </form>
  );
}
