import { cache } from "react";
import { visibleTextForAsset } from "@/lib/phi-reviews";

// The file page renders this in two tabs; one read per request.
const loadVisibleText = cache(visibleTextForAsset);

/**
 * Collapsible OCR. "Text in image" stays visible to everyone who can open the file (decision of
 * Oct 25, 2026, final; not admin-only). Only text whose reading raised a possible-PHI flag
 * (review severity) waits for someone with review rights on the file.
 */
export async function TextInImage({ assetId, reviewer }: { assetId: string; reviewer: boolean }) {
  const row = await loadVisibleText(assetId);
  if (!row) return null;
  if (row.severity === "review" && !reviewer) return null;
  if (!row.text.trim()) return null;
  return (
    <details className="card overflow-hidden">
      <summary className="cursor-pointer px-5 py-3 text-sm font-medium text-ink">Text in image</summary>
      <p className="whitespace-pre-wrap border-t border-border px-5 py-3 text-sm text-ink">{row.text}</p>
    </details>
  );
}
