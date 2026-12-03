import Link from "next/link";
import { AssetImage } from "@/app/components/AssetPreview";
import type { MediaUrls } from "@/lib/media";
import { previewTileMatte } from "@/lib/core-layout";
import { coreKitDisplayName } from "@/lib/core-sections";

export type CoreKitCard = {
  id: string;
  name: string;
  variant_count: number;
  cover: {
    media: MediaUrls;
    mime_type: string;
    filename: string;
  } | null;
};

export function CoreKitGrid({ kits }: { kits: CoreKitCard[] }) {
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
      {kits.map((k) => (
        <li key={k.id}>
          <Link
            href={`/branding/brand/${k.id}`}
            className="card block h-full overflow-hidden transition-[box-shadow,border-color] hover:border-border-strong hover:shadow-raised"
            title={k.name}
          >
            <span className={`block border-b border-border p-3 ${k.cover && previewTileMatte(k.cover.filename) === "black" ? "bg-black" : "bg-white"}`}>
              {k.cover ? (
                <AssetImage
                  src={k.cover.media.core}
                  alt={k.name}
                  objectFit="contain"
                  matte={previewTileMatte(k.cover.filename)}
                  className="aspect-[4/3] w-full"
                />
              ) : (
                <span className="flex aspect-[4/3] w-full items-center justify-center text-sm text-ink-muted">
                  No cover
                </span>
              )}
            </span>
            <span className="block space-y-0.5 px-3.5 py-3">
              <span className="block truncate text-sm font-semibold text-ink">{coreKitDisplayName(k.name)}</span>
              <span className="block text-xs text-ink-muted">
                {k.variant_count} {k.variant_count === 1 ? "file" : "files"}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
