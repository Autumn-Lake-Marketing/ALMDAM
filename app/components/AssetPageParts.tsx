import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, Download, Ellipsis, Share2 } from "lucide-react";
import { AssetName } from "@/app/components/AssetPreview";
import { CreatorPill } from "@/app/components/CreatorPill";
import { FromFileReadout } from "@/app/components/FromFileReadout";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { TagList } from "@/app/components/TagList";
import { mergeTagLists } from "@/lib/tag-list-rules";
import type { AssetStatus } from "@/lib/assets";
import type { EmbeddedMetadata } from "@/lib/embedded-metadata";

/*
 * The file page's header and details, shared by the page and its loading view. When a file is opened
 * from a Library card, the loading view draws these from the card's data in the same boxes, so the
 * name, status, buttons, and details are on screen with the picture instead of arriving with the server.
 */

/** Pulls the page up under the nav bar (the staff `main` pads every page) so the preview sits higher. */
export const ASSET_PAGE_CLASS = "-mt-2 space-y-4 sm:space-y-5 lg:-mt-4";

/** Padding around the large preview inside its grey frame. */
export const HERO_FRAME_CLASS = "flex items-center justify-center p-2 sm:p-3";

/**
 * Plain `W × H` under the preview, with the file size when it is known.
 * Missing dimensions hide the line. Not a pill, and not tucked into a popover.
 */
export function PreviewMeasures({
  width,
  height,
  fileSizeBytes,
}: {
  width?: number | null;
  height?: number | null;
  fileSizeBytes?: number | null;
}) {
  if (!width || !height) return null;
  return (
    <p className="mt-1.5 text-center text-sm tabular-nums text-ink-muted">
      {width} × {height}
      {fileSizeBytes ? <> · {formatBytes(fileSizeBytes)}</> : null}
    </p>
  );
}

export type BackLink = { href: string; label: string };

/** Back links, then one row: the file name and status on the left, actions on the right. */
export function AssetPageHeader({
  backs,
  filename,
  status,
  statusLabel,
  actions,
  note = null,
  headingId,
  statusNote = null,
}: {
  backs: readonly BackLink[];
  /** Empty while loading without a card: a placeholder bar takes its place. */
  filename: string;
  /** Null while the status is not known yet (opened without a card). */
  status: AssetStatus | null;
  statusLabel?: string;
  actions: ReactNode;
  note?: ReactNode;
  /** Lets the sticky strip's Back to top move focus here. */
  headingId?: string;
  /** A status drawn on the picture instead of a pill (Restricted, item 12): read out with the name. */
  statusNote?: string | null;
}) {
  return (
    <header className="space-y-1">
      {backs.length > 0 ? (
        <nav aria-label="Back" className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {backs.map((link) => (
            <Link key={`${link.href}-${link.label}`} href={link.href} className="back-link">
              ← {link.label}
            </Link>
          ))}
        </nav>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1
          id={headingId}
          tabIndex={headingId ? -1 : undefined}
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-lg font-semibold leading-snug text-secondary focus:outline-none"
          title={filename}
        >
          {filename ? <AssetName filename={filename} /> : <span className="asset-skeleton inline-block h-5 w-64 max-w-full rounded" />}
          {status ? <StatusPill status={status} label={statusLabel} /> : null}
          {statusNote ? <span className="sr-only">({statusNote})</span> : null}
        </h1>
        <div className="relative ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div>
      </div>
      {note}
    </header>
  );
}

/**
 * The header buttons as the card worked them out, drawn while the page loads, in the page's order
 * (More actions, Share, then Download at the far right). Download is the real link (the route runs
 * every check); its Other sizes chevron, Share, and More actions look the same but wait for the page.
 */
export function HeaderActionsPreview({
  assetId,
  filename,
  download,
  otherSizes,
  more,
}: {
  assetId: string;
  filename: string;
  download: boolean;
  otherSizes: boolean;
  more: boolean;
}) {
  return (
    <>
      {more ? (
        <span className="btn btn-ghost btn-icon pointer-events-none" aria-hidden>
          <Ellipsis aria-hidden />
        </span>
      ) : null}
      {more ? (
        <span className="btn btn-secondary pointer-events-none" aria-hidden>
          <Share2 aria-hidden />
          Share
        </span>
      ) : null}
      {download ? (
        <div className="inline-flex items-stretch">
          <a
            className={`btn btn-primary ${otherSizes ? "rounded-r-none" : ""}`}
            href={`/api/assets/${encodeURIComponent(assetId)}/download?preset=original`}
            aria-label={`Download ${filename}`}
          >
            <Download aria-hidden />
            Download
          </a>
          {otherSizes ? (
            <span className="btn btn-primary download-split-chevron pointer-events-none" aria-hidden>
              <ChevronDown aria-hidden />
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export type FactsAsset = {
  facilities: readonly { id: string; name: string }[];
  tags: readonly string[];
  mime_type: string;
  file_size_bytes: number;
  width?: number | null;
  height?: number | null;
  uploaded_by?: string | null;
  created_at: string;
  approved_at?: string | null;
  approved_by?: string | null;
  embedded_metadata?: EmbeddedMetadata | null;
  /**
   * Who made it, by display name. Undefined while the page is still loading (the row keeps its place).
   * `user_id` (when sent) says whether the Creator is an ALMDAM user.
   */
  creators?: readonly { name: string; user_id?: string | null }[];
  /** Regions, shown under the facilities when the file has any (read only). */
  regions?: readonly { id: string; name: string }[];
};

export function FileFacts({
  asset,
  editLabels = null,
  editCreators = null,
  approvedPending = false,
  simple = false,
  aiTags = null,
  tagList = null,
}: {
  asset: FactsAsset;
  editLabels?: ReactNode;
  /** Approvers, Admins, and the person reviewing the file: change who made it. */
  editCreators?: ReactNode;
  /** The file is approved but who and when is still loading: keep the row's place. */
  approvedPending?: boolean;
  /**
   * Viewers and Contributors (Review page fixes, item 10): only the facts that describe the file
   * (facilities, tags and AI tags, type, size, dimensions, Creator). Who added or approved it is not
   * sent to them, and the from-file details move under "More details".
   */
  simple?: boolean;
  /** AI tags: one list with the tags, each marked "Added by AI" (batch 10-28, item 2). */
  aiTags?: readonly string[] | null;
  /** The editable list (people who may edit tags); replaces the read-only one. */
  tagList?: ReactNode;
}) {
  return (
    <section className="card card-section space-y-4" aria-labelledby="file-details-heading">
      <div>
        <div className="flex min-h-8 items-center justify-between gap-3">
          <h2 id="facilities-tags-heading" className="section-title">
            Facilities & tags
          </h2>
          {editLabels}
        </div>
        <p className="mt-3 text-xs font-medium text-ink-muted">Facilities</p>
        <div className="mt-1 flex flex-wrap gap-2">
          {asset.facilities.length === 0 ? (
            <span className="text-sm text-ink-muted">No facility</span>
          ) : (
            asset.facilities.map((facility) => (
              <span key={facility.id} className="badge">
                {facility.name}
              </span>
            ))
          )}
        </div>
        {asset.regions && asset.regions.length > 0 ? (
          <>
            <p className="mt-3 text-xs font-medium text-ink-muted">{asset.regions.length > 1 ? "Regions" : "Region"}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {asset.regions.map((region) => (
                <span key={region.id} className="badge">
                  {region.name}
                </span>
              ))}
            </div>
          </>
        ) : null}
        <p className="mt-3 text-xs font-medium text-ink-muted">Tags</p>
        {tagList ?? <TagList items={mergeTagLists(asset.tags, aiTags ?? [])} />}
      </div>
      <div className="border-t border-border pt-4">
        <h2 id="file-details-heading" className="section-title">
          File details
        </h2>
        <dl className="mt-3 grid grid-cols-[7.5rem_1fr] items-center gap-x-3 gap-y-2.5 text-sm">
          <dt className="text-ink-muted">Type</dt>
          <dd>{plainType(asset.mime_type)}</dd>
          <dt className="text-ink-muted">Size</dt>
          <dd className="tabular-nums">{formatBytes(asset.file_size_bytes)}</dd>
          {asset.width && asset.height ? (
            <>
              <dt className="text-ink-muted">Dimensions</dt>
              <dd className="tabular-nums">
                {asset.width} × {asset.height}
              </dd>
            </>
          ) : null}
          <dt className="text-ink-muted">{asset.creators && asset.creators.length > 1 ? "Creators" : "Creator"}</dt>
          {asset.creators ? (
            <dd className="relative flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 break-words">
              {asset.creators.length > 0 ? (
                asset.creators.map((creator, index) => (
                  <CreatorPill
                    key={`${index}-${creator.name}`}
                    name={creator.name}
                    account={creator.user_id === undefined ? null : Boolean(creator.user_id)}
                  />
                ))
              ) : (
                <span className="break-words">Not recorded</span>
              )}
              {editCreators ? <span className="ml-1">{editCreators}</span> : null}
            </dd>
          ) : (
            <dd className="flex h-5 items-center" aria-hidden>
              <span className="asset-skeleton h-3.5 w-40 max-w-full rounded" />
            </dd>
          )}
          {simple || !asset.created_at ? null : (
            <>
              <dt className="text-ink-muted">Added</dt>
              <dd className="break-words">
                {asset.uploaded_by ? <span className="break-all">{asset.uploaded_by}</span> : null}
                {asset.uploaded_by ? " · " : null}
                <span className="tabular-nums">{shortDate(asset.created_at)}</span>
              </dd>
            </>
          )}
          {simple ? null : asset.approved_at ? (
            <>
              <dt className="text-ink-muted">Approved</dt>
              <dd className="break-words">
                {asset.approved_by ? <span className="break-all">{asset.approved_by}</span> : null}
                {asset.approved_by ? " · " : null}
                <span className="tabular-nums">{shortDate(asset.approved_at)}</span>
              </dd>
            </>
          ) : approvedPending ? (
            <>
              <dt className="text-ink-muted">Approved</dt>
              <dd className="flex h-5 items-center" aria-hidden>
                <span className="asset-skeleton h-3.5 w-48 max-w-full rounded" />
              </dd>
            </>
          ) : null}
        </dl>
      </div>
      {simple ? null : <FromFileReadout meta={asset.embedded_metadata ?? null} description />}
    </section>
  );
}

export function FileContext({
  releaseLine,
  showExpiry,
  expiresAt,
  expired,
  description,
}: {
  releaseLine: string | null;
  showExpiry: boolean;
  expiresAt: string | null;
  expired: boolean;
  /** People with See AI descriptions only (lib/ai-description-rules.ts). AI tags are in the tag list. */
  description: string | null;
}) {
  return (
    <section className="card card-section space-y-4" aria-label="Release, expiry, and AI details">
      {releaseLine ? (
        <div>
          <h2 className="section-title">Photo release</h2>
          <p className="mt-2 text-sm text-ink">{releaseLine}</p>
        </div>
      ) : null}
      {showExpiry ? (
        <div>
          <h2 className="section-title">Expiry</h2>
          <p className="mt-2 text-sm tabular-nums text-ink">
            {expired ? "Expired" : null}
            {expired && expiresAt ? " · " : null}
            {expiresAt ? shortDate(expiresAt) : null}
          </p>
        </div>
      ) : null}
      {description ? (
        <div>
          <h2 className="section-title">AI description</h2>
          <p className="mt-2 text-sm text-ink-muted">{description}</p>
        </div>
      ) : null}
    </section>
  );
}

/**
 * The one details card: facts on the left; release, expiry, and AI description on the right when
 * there are any. Both keep their own sections; `.asset-details` draws them as one card with a hairline.
 */
export function FactsGrid({ facts, context }: { facts: ReactNode; context: ReactNode }) {
  return <div className={`asset-details card grid ${context ? "lg:grid-cols-[3fr_2fr]" : ""}`}>{facts}{context}</div>;
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function plainType(mime: string): string {
  const type = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (type === "image/jpeg" || type === "image/jpg") return "JPEG";
  if (type === "image/png") return "PNG";
  if (type === "image/webp") return "WebP";
  if (type === "image/gif") return "GIF";
  if (type === "image/svg+xml") return "SVG";
  if (type === "application/pdf") return "PDF";
  if (type.startsWith("video/")) return "Video";
  if (type.startsWith("image/")) return "Image";
  return "File";
}

export function shortDate(iso: string): string {
  const day = iso.slice(0, 10);
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
