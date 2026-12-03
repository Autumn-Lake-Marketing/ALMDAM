"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";
import { AssetPicker, type PickedAsset } from "@/app/components/AssetPicker";
import type { MediaUrls } from "@/lib/media";

const field = "field mt-1 w-full";

export type CollectionFormValues = {
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  featured: boolean;
  cover?: { cloudinary_url: string; media: MediaUrls; mime_type: string; filename: string } | null;
};

export function CollectionForm({
  initial,
  collectionId,
  canFeature = true,
}: {
  initial?: CollectionFormValues;
  collectionId?: string;
  /** Featured is for admins; people with Full access to one collection do not see the box. */
  canFeature?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cover, setCover] = useState<PickedAsset | null>(
    initial?.cover_asset_id && initial.cover
      ? {
          id: initial.cover_asset_id,
          filename: initial.cover.filename,
          cloudinary_url: initial.cover.cloudinary_url,
          media: initial.cover.media,
          mime_type: initial.cover.mime_type,
        }
      : null,
  );
  const [pickingCover, setPickingCover] = useState(!initial?.cover_asset_id);
  const [advancedOpen, setAdvancedOpen] = useState(
    Boolean(initial && (initial.description || initial.featured)),
  );

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = String(fd.get("name") ?? "").trim();
    if (!name) {
      setError("Name is required.");
      return;
    }
    const payload = {
      name,
      description: String(fd.get("description") ?? "").trim() || null,
      cover_asset_id: cover?.id ?? null,
      ...(canFeature ? { featured: fd.get("featured") === "on" } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(collectionId ? `/api/collections/${collectionId}` : "/api/collections", {
        method: collectionId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string; id?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not save collection.");
      router.push(`/collections/${collectionId ?? data.id}`);
      router.refresh();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Could not save collection.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-5 p-5 sm:p-6">
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}

      <label className="block text-sm">
        <span className="field-label">Name</span>
        <input type="text" name="name" required defaultValue={initial?.name ?? ""} className={field} />
      </label>

      <div className="space-y-2 text-sm">
        <span className="field-label">Cover (optional)</span>
        {cover ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-subtle p-2">
            <AssetImage
              src={cover.media.grid}
              alt={cover.filename}
              className="h-16 w-20 rounded-md"
            />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-ink" title={cover.filename}>
                {cover.filename}
              </p>
              <button
                type="button"
                className="mr-3 text-xs link"
                onClick={() => setPickingCover((v) => !v)}
              >
                {pickingCover ? "Hide picker" : "Change cover"}
              </button>
              <button
                type="button"
                className="text-xs link"
                onClick={() => {
                  setCover(null);
                  setPickingCover(true);
                }}
              >
                Clear cover
              </button>
            </div>
          </div>
        ) : (
          <p className="field-hint">
            Falls back to the first asset in the collection when none is set.
          </p>
        )}
        {pickingCover ? (
          <AssetPicker
            onPick={(a) => {
              setCover(a);
              setPickingCover(false);
            }}
            label="Pick a cover from the Library"
          />
        ) : !cover ? (
          <button
            type="button"
            className="text-xs link"
            onClick={() => setPickingCover(true)}
          >
            Pick a cover
          </button>
        ) : null}
      </div>

      <details
        className="group rounded-lg border border-border bg-subtle/60 p-4"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-ink">
          Advanced
          <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <label className="block text-sm">
            <span className="field-label">Description</span>
            <textarea
              name="description"
              rows={3}
              defaultValue={initial?.description ?? ""}
              className={field}
            />
          </label>
          {canFeature ? (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="featured" defaultChecked={initial?.featured ?? false} />
              Featured (marked on the Collections list)
            </label>
          ) : null}
        </div>
      </details>

      <div className="flex justify-end gap-2 border-t border-border pt-4">
        <Link href="/collections" className="btn btn-secondary">
          Cancel
        </Link>
        <button type="submit" disabled={busy} className="btn btn-primary">
          {busy ? "Saving…" : collectionId ? "Save collection" : "Create collection"}
        </button>
      </div>
    </form>
  );
}
