"use client";

import { useLayoutEffect } from "react";
import { useParams } from "next/navigation";
import { HERO_BOX_CLASS, HERO_FITTED_CLASS, ThumbPlaceholder, heroFittedStyle } from "@/app/components/AssetPreview";
import { headerStatusPill, heroAspect, heroWatermark } from "@/lib/asset-page-rules";
import {
  ASSET_PAGE_CLASS,
  AssetPageHeader,
  FactsGrid,
  FileFacts,
  HERO_FRAME_CLASS,
  HeaderActionsPreview,
  PreviewMeasures,
  type BackLink,
} from "@/app/components/AssetPageParts";
import { readAssetPeek, type AssetPeek, type AssetPeekCard } from "@/app/components/library/assetPeek";
import { KeepPreviousPage } from "@/app/components/ui/KeepPreviousPage";

/**
 * Shown the moment a file is opened, while the server prepares the page. Laid out like the file
 * page. When the file was opened from a Library card, the card's name, picture, status, buttons, and
 * details are drawn right away in the same places the page puts them, so nothing pops in later.
 */
export function AssetPageLoading() {
  const params = useParams<{ id: string }>();
  const peek = params?.id ? readAssetPeek(params.id) : null;
  // Without a card to draw from, the page the visitor is on stays put (NavProgress shows the bar).
  if (!peek) return <KeepPreviousPage fallback={<AssetLoadingView peek={null} />} />;
  return <AssetLoadingView peek={peek} />;
}

/** Same as the page's back links for a file opened from the Library (Core kit files never warm a peek). */
function peekBacks(card: AssetPeekCard): BackLink[] {
  const backs = [{ href: card.returnHref, label: "Library" }];
  if ((card.status === "pending" || card.status === "rejected") && card.approver) backs.push({ href: "/review", label: "Review" });
  return backs;
}

/** Images get an AI description, which the page shows beside the details. */
function describedType(mime: string): boolean {
  return mime.startsWith("image/") && mime !== "image/svg+xml";
}

function AssetLoadingView({ peek }: { peek: AssetPeek | null }) {
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const card = peek?.card ?? null;
  // The same fitted box and watermark as the page, when the card knows the picture's shape.
  const shape = peek?.thumb && !(card?.facts.mime_type ?? "").startsWith("video/") ? heroAspect(peek.width, peek.height) : null;
  const watermark = card ? heroWatermark(card.status, card.restrictionReason, card.expiryEnabled) : null;
  return (
    // The same Wall layout as the page (header in the drawer, preview on the stage, details below the
    // header), so the page swaps in without moving anything.
    <div className={`${ASSET_PAGE_CLASS} wall-asset`} aria-busy="true" data-asset-loading="">
      <span className="sr-only">Loading</span>
      <div className="wall-head space-y-3">
        {peek && card ? (
          <AssetPageHeader
            backs={peekBacks(card)}
            filename={peek.filename}
            // Same pill rule as the page (batch 10-29b, items 12 and 13).
            status={headerStatusPill(card.status, card.admin ? "admin" : "viewer")}
            statusLabel={card.expiryEnabled && card.restrictionReason === "asset_expired" ? "Expired" : undefined}
            statusNote={heroWatermark(card.status, card.restrictionReason, card.expiryEnabled)}
            actions={
              <HeaderActionsPreview
                assetId={peek.id}
                filename={peek.filename}
                download={card.download}
                otherSizes={card.download && Boolean(peek.thumb)}
                more={card.staff}
              />
            }
          />
        ) : (
          <AssetPageHeader
            // Every file page leads with a Library back link.
            backs={[{ href: "/", label: "Library" }]}
            filename={peek?.filename ?? ""}
            status={null}
            actions={
              <>
                <div className="asset-skeleton h-9 w-28 rounded-md" />
                <div className="asset-skeleton h-8 w-32 rounded-md" />
              </>
            }
          />
        )}
      </div>
      <div className="wall-stage space-y-4 sm:space-y-5">
        <div className="asset-hero mx-auto w-full max-w-[1400px]">
          <div
            className={`asset-hero-fly relative overflow-hidden rounded-xl ${shape ? "hero-fitted-frame border border-border" : "bg-subtle"}`}
            style={shape ? heroFittedStyle(shape) : undefined}
          >
            {watermark ? (
              <span className="hero-watermark" aria-hidden>
                <span>{watermark}</span>
              </span>
            ) : null}
            <div className={shape ? "flex" : HERO_FRAME_CLASS}>
              {peek?.thumb ? (
                <span
                  className={`relative block overflow-hidden ${peek.alpha ? "alm-matte-white" : "bg-canvas"} ${shape ? HERO_FITTED_CLASS : HERO_BOX_CLASS}`}
                >
                  <ThumbPlaceholder
                    source={{ src: peek.thumb, width: peek.width, height: peek.height, alpha: peek.alpha }}
                  />
                </span>
              ) : (
                <span className={`asset-skeleton block ${HERO_BOX_CLASS}`} />
              )}
            </div>
          </div>
          <PreviewMeasures width={peek?.width} height={peek?.height} fileSizeBytes={card?.facts.file_size_bytes} />
        </div>
      </div>
      <div className="asset-after space-y-4 sm:space-y-5">
        {card ? (
          <FactsGrid
            facts={
              <FileFacts
                asset={card.facts}
                // Same layout as the page: below Approver, only the facts that describe the file (item 10).
                simple={!card.approver}
                approvedPending={Boolean(card.admin) && card.status === "approved"}
                editLabels={
                  card.approver ? (
                    <span className="btn btn-secondary btn-sm pointer-events-none" aria-hidden>
                      Edit labels
                    </span>
                  ) : null
                }
              />
            }
            context={
              card.approver && describedType(card.facts.mime_type) ? (
                <section className="card card-section space-y-3" aria-hidden>
                  <div className="asset-skeleton h-4 w-32 rounded" />
                  <div className="asset-skeleton h-14 w-full rounded" />
                </section>
              ) : null
            }
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="asset-skeleton h-56 rounded-xl" />
            <div className="asset-skeleton h-56 rounded-xl" />
          </div>
        )}
      </div>
    </div>
  );
}
