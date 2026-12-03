import { headers } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { GalleryGrid } from "./GalleryGrid";
import { Download } from "lucide-react";
import { ShareAccessBlock } from "@/app/components/ShareAccessBlock";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import {
  COLLECTION_GONE_MESSAGE,
  galleryAccessLink,
  getCollectionWithChecks,
  getShareLinkByToken,
  isShareOpen,
  listCollectionFiles,
} from "@/lib/collections";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";
import { readAppSession } from "@/lib/auth";
import { type AppRole } from "@/lib/auth-rules";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { getFeatureFlag } from "@/lib/feature-flags";
import { recordShareOpen } from "@/lib/share-opens";
import { clientAddress, hashShareIp, resolveShareAccess } from "@/lib/share-access";
import { shareLoginPath } from "@/lib/share-access-rules";

export const metadata = { title: "Shared gallery", robots: { index: false, follow: false } };

export default async function PublicCollectionPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  await connection();
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return <PublicMessage>This link is unavailable.</PublicMessage>;
  }
  const { token } = await params;
  const link = await getShareLinkByToken(token);

  if (!link || !isShareOpen(link)) {
    return <PublicMessage>{COLLECTION_GONE_MESSAGE}</PublicMessage>;
  }

  const headerList = await headers();
  const decision = await resolveShareAccess({
    kind: "gallery",
    link: galleryAccessLink(link),
    cookieHeader: headerList.get("cookie"),
  });
  if (decision === "need_login") redirect(shareLoginPath("gallery", link.token));
  if (decision !== "allow") {
    return <ShareAccessBlock decision={decision} token={link.token} endpoint="/api/c/access" title="Shared collection" />;
  }

  const session = await readAppSession();
  await recordShareOpen({
    kind: "gallery",
    linkId: link.id,
    token: link.token,
    actorEmail: session?.active ? session.email : null,
    accessMode: galleryAccessLink(link).gate,
    ipHash: hashShareIp(clientAddress(headerList)),
  });
  // The collection row only (never its staff share-link list), then its first screen of files:
  // approved and unexpired (`isGalleryShareAssetEligible`), 100 at a time like the Library.
  const collection = await getCollectionWithChecks(link.collection_id);
  if (!collection) {
    return <PublicMessage>{COLLECTION_GONE_MESSAGE}</PublicMessage>;
  }
  const page = await listCollectionFiles(collection.id, { kind: "gallery" }, { offset: 0, limit: SCREEN_BATCH_SIZE });
  // A signed-in guest gets what a signed-out visitor gets (batch 10-27b item 2): the link is the key.
  const viewerRole: AppRole = session?.active && session.role !== "guest" ? session.role : "viewer";
  const media = await mediaDelivery({ assetIds: mediaIdsOf(page.assets) });
  const assets = page.assets.map((asset) => {
    const shown = presentForClient(viewerRole, asset, media);
    return { id: shown.id, filename: shown.filename, media: { grid: shown.media.grid } };
  });
  const total = page.total;

  return (
    <PublicShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1">
            <p className="eyebrow">Shared collection</p>
            <h1 className="page-title">{collection.name}</h1>
            {collection.description ? (
              <p className="whitespace-pre-wrap text-sm text-ink-muted">{collection.description}</p>
            ) : null}
            <p className="text-xs text-ink-faint">
              {total} {total === 1 ? "asset" : "assets"}
            </p>
          </div>
          {link.allow_download ? (
            <a href={`/api/c/${link.token}/zip`} className="btn btn-primary">
              <Download aria-hidden />
              Download ZIP
            </a>
          ) : null}
        </div>
        {assets.length === 0 ? (
          <div className="empty-state">
            <p className="text-sm font-semibold text-ink">This collection is empty.</p>
          </div>
        ) : (
          <GalleryGrid token={link.token} initial={assets} hasMore={page.hasMore} />
        )}
      </div>
    </PublicShell>
  );
}
