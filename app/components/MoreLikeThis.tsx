"use client";

import { useEffect, useState } from "react";
import { AssetImage, hasAlpha } from "@/app/components/AssetPreview";
import { warmAssetPage } from "@/app/components/library/assetPeek";
import { IntentLink } from "@/app/components/library/IntentLink";
import type { MediaUrls } from "@/lib/media";

/** Placeholder tiles while the similar files load (the route returns up to 12). */
const SIMILAR_PLACEHOLDERS = 6;

type SimilarCard = {
  id: string;
  filename: string;
  mime_type: string;
  media: MediaUrls;
};

export function MoreLikeThis({
  assetId,
  layout = "grid",
  countView = false,
}: {
  assetId: string;
  layout?: "grid" | "strip";
  /** The file page: this request also counts the page view (no separate view request). */
  countView?: boolean;
}) {
  const [items, setItems] = useState<SimilarCard[] | null>(null);

  useEffect(() => {
    let cancel = false;
    fetch(`/api/assets/${assetId}/similar${countView ? "?view=1" : ""}`)
      .then(async (res) => {
        if (!res.ok) return [] as SimilarCard[];
        const data = (await res.json()) as { assets?: SimilarCard[] };
        return data.assets ?? [];
      })
      .then((assets) => {
        if (!cancel) setItems(assets);
      })
      .catch(() => {
        if (!cancel) setItems([]);
      });
    return () => {
      cancel = true;
    };
  }, [assetId, countView]);

  // The strip keeps its place while it loads (placeholder tiles the same size as the real ones), so
  // the file page does not move when the similar files arrive; with none it says so in that space.
  const loading = items === null;
  const listClass =
    layout === "strip" ? "flex gap-2 overflow-x-auto px-3 py-2" : "grid grid-cols-2 gap-2 p-2 sm:grid-cols-3 lg:grid-cols-4";

  return (
    <section className="card overflow-hidden" aria-labelledby="more-like-this" aria-busy={loading || undefined}>
      <div className="card-header px-3 py-1.5">
        <h2 id="more-like-this" className="section-title text-xs">
          More like this
        </h2>
      </div>
      {loading ? (
        <ul className={listClass} aria-hidden>
          {Array.from({ length: SIMILAR_PLACEHOLDERS }, (_, i) => (
            <li key={i}>
              <span className={`block overflow-hidden rounded-md border border-border ${layout === "strip" ? "w-24" : ""}`}>
                <span className="asset-skeleton block aspect-[4/3] w-full" />
                <span className="block px-1.5 py-1">
                  <span className="asset-skeleton block h-[11px] w-3/4 rounded" />
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : items.length === 0 ? (
        <p className={`px-3 text-xs text-ink-muted ${layout === "strip" ? "py-2" : "p-2"}`}>Nothing similar yet.</p>
      ) : (
        <ul className={`${listClass} fade-in-soft`}>
          {items.map((item) => (
            <li key={item.id}>
              <SimilarLink item={item} strip={layout === "strip"} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SimilarLink({ item, strip }: { item: SimilarCard; strip: boolean }) {
  return (
    <IntentLink
      href={`/assets/${item.id}`}
      className={`block overflow-hidden rounded-md border border-border ${strip ? "w-24" : ""}`}
      title={item.filename}
      warm={() => warmAssetPage(item, hasAlpha(item.mime_type, item.filename))}
    >
      <AssetImage src={item.media.grid} alt={item.filename} className="aspect-[4/3] w-full" />
      <span className="block truncate px-1.5 py-1 text-[11px] font-medium leading-tight text-ink">{item.filename}</span>
    </IntentLink>
  );
}
