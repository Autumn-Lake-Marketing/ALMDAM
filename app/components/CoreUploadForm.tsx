"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  applyDuplicateChoices,
  hashFiles,
  lookupDuplicates,
  useDuplicatePrompt,
} from "@/app/components/DuplicateDialog";
import { FileDropZone } from "@/app/components/FileDropZone";
import { FacilityMultiSelect } from "@/app/components/FacilityPicker";
import { TagInput } from "@/app/components/TagInput";
import { addTags } from "@/app/components/reviewEnrichment";
import { resumeFor, uploadFiles, uploadNewVersion } from "@/app/components/uploadBatch";
import type { Facility } from "@/lib/assets";
import { type UploadSignResponse } from "@/lib/upload-sign";
import { guessVariantLabel, isSvgMime, VARIANT_ROLE_PRESETS } from "@/lib/core-download";
import { CLOUDINARY_MAX_BYTES, fileTooLargeMessage } from "@/lib/large-upload";
import { CreatorPicker, creatorPayload } from "@/app/components/CreatorPicker";
import { CREATORS_REQUIRED, type AssetCreator } from "@/lib/creator-rules";
import { useStaffAccess } from "@/app/components/ui/AccessContext";
import { can } from "@/lib/access-grant-rules";

const field = "field mt-1 w-full";

// Branding variants keep the 10 MB cap they always had (the image engine recolours and sizes them).
const MAX_BYTES = CLOUDINARY_MAX_BYTES;

type Slot = { file: File; label: string };

function fileIsSvg(file: File): boolean {
  return isSvgMime(file.type || "application/octet-stream", file.name);
}

function defaultMasterIndex(slots: Slot[], current: number | null): number | null {
  if (current != null && slots[current] && fileIsSvg(slots[current].file)) return current;
  const svgIdx = slots.findIndex((s) => fileIsSvg(s.file));
  return svgIdx >= 0 ? svgIdx : null;
}

export function CoreUploadForm({
  me,
  facilities,
  error,
}: {
  /** The signed-in uploader: "Who made this?" starts with them. */
  me: { id: string; email: string; displayName?: string | null };
  facilities: Facility[];
  error?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [facilityIds, setFacilityIds] = useState<string[]>([]);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [masterIndex, setMasterIndex] = useState<number | null>(null);
  const [tintable, setTintable] = useState(true);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [creators, setCreators] = useState<AssetCreator[]>(() => [{ user_id: me.id, name: me.displayName || me.email, email: me.email }]);
  const { prompt, dialog } = useDuplicatePrompt(true);
  const router = useRouter();
  const access = useStaffAccess();
  // A new file with no kit waits for review: Review for people with the queue, Branding for everyone else.
  const afterUpload = access && can(access, "review_queue") ? "/review" : "/branding";
  const files = slots.map((s) => s.file);
  const svgIndexes = slots.map((s, i) => (fileIsSvg(s.file) ? i : -1)).filter((i) => i >= 0);
  const effectiveMaster = defaultMasterIndex(slots, masterIndex);

  function applyFiles(nextFiles: File[]) {
    setSlots((cur) =>
      nextFiles.map((file) => {
        const existing = cur.find((s) => s.file === file);
        return { file, label: existing?.label || guessVariantLabel(file.name) };
      }),
    );
  }

  function dropFile(file: File) {
    applyFiles(files.filter((f) => f !== file));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (!name) {
      setClientError("Name is required.");
      return;
    }
    const selected = files.filter((f) => f.size > 0);
    if (selected.length === 0) {
      setClientError("Drop at least one file.");
      return;
    }
    const oversized = selected.find((f) => f.size > MAX_BYTES);
    if (oversized) {
      setClientError(fileTooLargeMessage(oversized.name, MAX_BYTES));
      return;
    }
    if (creators.length === 0) {
      setClientError(CREATORS_REQUIRED);
      return;
    }
      const missing = selected.find((_, i) => !slots[i]?.label.trim());
    if (missing) {
      setClientError("Every file needs a variant label.");
      return;
    }

    setBusy(true);
    setClientError(null);

    try {
      const hashed = await hashFiles(selected);
      const matches = await lookupDuplicates(hashed);
      const { upload, versions, skipped } = await applyDuplicateChoices(
        hashed,
        matches,
        prompt,
        (item) => dropFile(item.file),
      );
      if (upload.length === 0 && versions.length === 0) {
        setBusy(false);
        setClientError(skipped.length ? "No files uploaded." : "Drop at least one file.");
        return;
      }

      const uploadedBy = String(new FormData(form).get("uploaded_by") ?? "");
      const tagList = addTags(tags, tagInput).join(",");
      const description = String(new FormData(form).get("description") ?? "").trim() || null;

      if (upload.length > 0) {
        const signRes = await fetch("/api/upload/sign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            count: upload.length,
            facility_ids: facilityIds,
            mimes: upload.map((u) => u.file.type),
            // Sizes let the server open an R2 slot (and part size) for each original.
            sizes: upload.map((u) => u.file.size),
            resume: resumeFor(
              upload.map((u) => u.file),
              {},
            ),
          }),
        });
        const signed = (await signRes.json()) as UploadSignResponse;
        if (!signRes.ok) throw new Error(signed.error ?? "Could not sign upload.");

        const { succeeded, failed } = await uploadFiles(upload, signed);
        if (succeeded.length > 0) {
          const variantMeta = succeeded.map((asset, i) => {
            const file = upload[i]?.file;
            const idx = file ? selected.indexOf(file) : -1;
            return {
              id: asset.id,
              label: (idx >= 0 ? slots[idx]?.label : guessVariantLabel(asset.filename)).trim(),
            };
          });
          const masterFile = effectiveMaster != null ? selected[effectiveMaster] : null;
          const masterUploadIndex = masterFile ? upload.findIndex((u) => u.file === masterFile) : -1;
          const masterAsset = masterUploadIndex >= 0 ? succeeded[masterUploadIndex] : null;
          const completeRes = await fetch("/api/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              facility_ids: facilityIds,
              uploaded_by: uploadedBy,
              tags: tagList,
              creators: creatorPayload(creators),
              assets: succeeded,
              core_kit: {
                name,
                description,
                variants: variantMeta,
                master_svg_asset_id: masterAsset?.id ?? null,
                tintable: tintable && Boolean(masterAsset),
              },
            }),
          });
          const complete = (await completeRes.json()) as {
            error?: string;
            redirect?: string;
          };
          if (!completeRes.ok) throw new Error(complete.error ?? "Could not record kit.");
          if (failed.length) {
            throw new Error(
              `Uploaded ${succeeded.length} of ${upload.length}. Failed: ${failed.map((f) => `${f.name} (${f.error})`).join("; ")}`,
            );
          }
          for (const v of versions) {
            await uploadNewVersion({
              assetId: v.assetId,
              file: v.item.file,
              content_sha256: v.item.content_sha256,
              uploadedBy: uploadedBy.trim() || null,
            });
          }
          router.push(complete.redirect && complete.redirect !== "/review" ? complete.redirect : afterUpload);
          return;
        }
        if (failed.length) {
          throw new Error(
            `Uploaded 0 of ${upload.length}. Failed: ${failed.map((f) => `${f.name} (${f.error})`).join("; ")}`,
          );
        }
      }

      for (const v of versions) {
        await uploadNewVersion({
          assetId: v.assetId,
          file: v.item.file,
          content_sha256: v.item.content_sha256,
          uploadedBy: uploadedBy.trim() || null,
        });
      }
      const ids = [...new Set(versions.map((v) => v.assetId))];
      router.push(ids.length === 1 ? `/assets/${ids[0]}` : "/");
    } catch (err) {
      setBusy(false);
      setClientError(err instanceof Error ? err.message : "Upload failed.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-5 p-5 sm:p-6">
      {dialog}

      {(clientError || error) && (
        <p role="alert" className="alert alert-danger">
          {clientError ?? error}
        </p>
      )}

      <label className="block text-sm">
        <span className="field-label">Name</span>
        <input type="text" name="name" required className={field} />
      </label>

      <label className="block text-sm">
        <span className="field-label">Description (optional)</span>
        <textarea name="description" rows={2} className={field} />
      </label>

      <label className="block text-sm">
        <span className="field-label">Facilities (optional)</span>
        <FacilityMultiSelect
          facilities={facilities}
          value={facilityIds}
          onChange={setFacilityIds}
          placeholder="No facility / unassigned"
        />
      </label>

      <div className="text-sm">
        <span className="field-label">Files (drop every variant in one go, up to 10 MB per file)</span>
        <FileDropZone
          inputClass={field}
          files={files}
          onChange={applyFiles}
          preview={false}
          disabled={busy}
        />
      </div>

      {files.length > 0 ? (
        <fieldset className="space-y-3 rounded-lg border border-border bg-subtle p-4">
          <legend className="eyebrow px-1">Variant labels</legend>
          <datalist id="core-variant-roles">
            {VARIANT_ROLE_PRESETS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-surface">
            {slots.map((slot, i) => (
              <li key={`${slot.file.name}:${slot.file.size}:${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={slot.file.name}>
                  {slot.file.name}
                </span>
                <input
                  type="text"
                  list="core-variant-roles"
                  value={slot.label}
                  onChange={(e) =>
                    setSlots((cur) => {
                      const next = [...cur];
                      next[i] = { ...next[i], label: e.target.value };
                      return next;
                    })
                  }
                  className="field w-44 py-1"
                  aria-label={`Label for ${slot.file.name}`}
                />
                {fileIsSvg(slot.file) ? (
                  <label className="flex items-center gap-1.5 text-xs text-ink-muted">
                    <input
                      type="radio"
                      name="master_svg"
                      checked={effectiveMaster === i}
                      onChange={() => {
                        setMasterIndex(i);
                        setTintable(true);
                      }}
                    />
                    Master SVG
                  </label>
                ) : null}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => dropFile(slot.file)}
                  className="btn btn-ghost btn-xs"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {svgIndexes.length > 0 ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={tintable && effectiveMaster != null}
                disabled={effectiveMaster == null}
                onChange={(e) => setTintable(e.target.checked)}
              />
              Tintable (Download builder can generate Black / White / Autumn Lake Orange / Maroon from
              the master SVG)
            </label>
          ) : (
            <p className="text-xs text-ink-muted">
              Add an SVG and mark it master to offer brand-swatch generates.
            </p>
          )}
        </fieldset>
      ) : null}

      <div className="text-sm">
        <span id="core-creators-label" className="field-label">
          Who made this?
        </span>
        <CreatorPicker value={creators} onChange={setCreators} disabled={busy} labelledBy="core-creators-label" />
      </div>

      <label className="block text-sm">
        <span className="field-label">Uploaded by (optional)</span>
        <input type="text" name="uploaded_by" className={field} />
      </label>

      <label className="block text-sm">
        <span className="field-label">Descriptive tags (optional)</span>
        <TagInput
          tags={tags}
          input={tagInput}
          onChange={(nextTags, nextInput) => {
            setTags(nextTags);
            setTagInput(nextInput);
          }}
        />
      </label>

      <div className="flex justify-end border-t border-border pt-4">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {busy ? "Uploading…" : "Upload branding kit"}
        </button>
      </div>
    </form>
  );
}
