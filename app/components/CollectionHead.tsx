import Link from "next/link";
import { FolderOpen, Lock, Users } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";

type FanFile = { id: string; filename?: string | null; media: { grid: string } };

/**
 * A collection's page head (Shelves, redesign mix): one soft card with the collection's first
 * pictures fanned like prints, its name, description, file count, who can see it, and the actions.
 * Same facts and buttons the page header had; only the layout changed.
 */
export function CollectionHead({
  title,
  description,
  countLine,
  limited,
  back,
  fan,
  actions,
}: {
  title: string;
  description: string | null;
  countLine: string;
  limited: boolean;
  back: { href: string; label: string };
  fan: FanFile[];
  actions?: React.ReactNode;
}) {
  const [front, ...rest] = fan;
  return (
    <div className="space-y-3">
      <Link href={back.href} className="back-link">
        <span aria-hidden>←</span> {back.label}
      </Link>
      <section className="shelf-head" aria-labelledby="collection-title">
        <div className="coll-fan shelf-head-fan" aria-hidden>
          {front ? (
            <>
              {rest.slice(0, 2).map((file, index) => (
                <span key={file.id} className="coll-fan-card" data-fan={index === 0 ? "left" : "right"}>
                  <AssetImage src={file.media.grid} alt="" filename={file.filename ?? undefined} className="h-full w-full" />
                </span>
              ))}
              <span className="coll-fan-card" data-fan="front">
                <AssetImage src={front.media.grid} alt="" filename={front.filename ?? undefined} className="h-full w-full" priority />
              </span>
            </>
          ) : (
            <span className="coll-fan-card coll-fan-empty" data-fan="front">
              <FolderOpen className="h-6 w-6" />
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 id="collection-title" className="page-title">
            {title}
          </h1>
          {description ? <p className="page-subtitle whitespace-pre-wrap">{description}</p> : null}
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <span>{countLine}</span>
            {limited ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-primary-strong">
                <Lock className="h-3.5 w-3.5" aria-hidden />
                Limited
                <span className="sr-only">: only people added to it can see it</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" aria-hidden />
                Everyone with Collections
              </span>
            )}
          </p>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2 sm:self-center">{actions}</div> : null}
      </section>
    </div>
  );
}
