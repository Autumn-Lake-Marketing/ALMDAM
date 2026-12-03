"use client";

import { useEffect, useState } from "react";
import { AssetImage } from "@/app/components/AssetPreview";
import type { MediaUrls } from "@/lib/media";

export type PickedAsset = {
  id: string;
  filename: string;
  cloudinary_url: string;
  media: MediaUrls;
  mime_type: string;
};

export function AssetPicker({
  excludeIds = [],
  onPick,
  label = "Search library",
  status,
}: {
  excludeIds?: string[];
  onPick: (asset: PickedAsset) => void;
  label?: string;
  /** "any" includes pending, rejected, and restricted assets (approver+ on the API). */
  status?: "any";
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PickedAsset[]>([]);
  const [busy, setBusy] = useState(false);

  const excludeKey = excludeIds.join(",");

  useEffect(() => {
    const t = setTimeout(() => {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (status) params.set("status", status);
      for (const id of excludeIds) params.append("exclude", id);
      setBusy(true);
      void fetch(`/api/assets?${params}`)
        .then((res) => res.json())
        .then((data: { assets?: PickedAsset[] }) => {
          setResults(Array.isArray(data.assets) ? data.assets : []);
        })
        .catch(() => setResults([]))
        .finally(() => setBusy(false));
    }, 200);
    return () => clearTimeout(t);
    // excludeKey stands in for excludeIds (stable when membership is unchanged).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, excludeKey, status]);

  return (
    <div className="space-y-2">
      <label className="block text-sm">
        <span className="field-label">{label}</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filename, tag, or facility"
          className="field mt-1 w-full"
        />
      </label>
      {busy ? <p className="text-xs text-ink-muted">Searching…</p> : null}
      {results.length === 0 && !busy ? (
        <p className="text-xs text-ink-muted">No matching assets.</p>
      ) : (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {results.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => onPick(a)}
                className="w-full overflow-hidden rounded-md border border-border bg-surface text-left hover:border-ink-faint hover:shadow-raised"
              >
                <AssetImage
                  src={a.media.grid}
                  alt={a.filename}
                  className="aspect-[4/3] w-full"
                />
                <span className="block truncate px-1.5 py-1 text-xs" title={a.filename}>
                  {a.filename}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
