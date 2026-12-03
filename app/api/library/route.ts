import { after, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { presentCoverForClient, presentForPerson } from "@/lib/media-server";
import { guestDownloadFlag } from "@/lib/guest-share-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { listLibraryResults } from "@/lib/library";
import { parseLibraryQuery, shouldLogLibrarySearch } from "@/lib/library-query";
import { libraryWindowFrom, parseAsOf, parseKnownTotal } from "@/lib/library-batches-rules";
import { recordSearchEvent } from "@/lib/search-events";
import { brandingCardForClient, collectionCardForClient } from "@/lib/library-cards";
import { can, pictureRole, pictureRoleFor } from "@/lib/access-grant-rules";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  // An old saved-search id (`saved=`) is ignored; the words and filters still apply.
  const query = parseLibraryQuery(url.searchParams);
  // Infinite scroll (lib/library-batches-rules.ts): `offset` and `limit` pick the batch; older
  // callers' `page=` still works (page N is offset (N − 1) × 100).
  // Later batches send `as_of` back, so the order does not move between batches.
  // They also send the first batch's `total`, so a later batch does not count every match again.
  const range = libraryWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") }, query.page);
  const batch = {
    ...range,
    asOf: parseAsOf(url.searchParams.get("as_of"), Date.now()),
    knownTotal: parseKnownTotal(url.searchParams.get("total"), range.offset),
  };
  const { assets, kits, branding, brandingTotal, collections, total, page, pageSize, offset, asOf, hasMore, searchMode } =
    await listLibraryResults(query, {
      role: auth.role,
      capabilities: auth.capabilities,
      collectionGrants: auth.collectionGrants,
      guestFiles: auth.guestFiles,
      id: auth.id,
      email: auth.email,
    }, undefined, batch);
  const reviewer = can(auth, "review_queue");
  // Later batches of the same search are not searches of their own.
  if (offset === 0 && shouldLogLibrarySearch(query)) {
    after(() =>
      recordSearchEvent({
        userId: auth.id,
        userEmail: auth.email,
        query,
        resultCount: total + brandingTotal + collections.length,
        searchMode,
      }),
    );
  }
  const covers = [...branding, ...collections].map((card) => ({ cover: card.cover }));
  const media = await mediaDelivery({ assetIds: mediaIdsOf([...assets, ...kits, ...covers]) });
  return NextResponse.json({
    total,
    page,
    pageSize,
    offset,
    asOf,
    hasMore,
    searchMode,
    assets: assets.map((a) => {
      const shown = presentForPerson(auth, a, media);
      return {
      id: shown.id,
      cloudinary_url: shown.cloudinary_url,
      media: shown.media,
      cloudinary_public_id: shown.cloudinary_public_id,
      filename: shown.filename,
      mime_type: shown.mime_type,
      file_size_bytes: a.file_size_bytes,
      status: a.status,
      // Cards draw the Restricted / Expired badges from these, on every batch (infinite scroll).
      restriction_reason: a.restriction_reason ?? null,
      expires_at: a.expires_at ?? null,
      expired_at: a.expired_at ?? null,
      facilities: a.facilities,
      tags: a.tags,
      created_at: a.created_at,
      width: a.width ?? null,
      height: a.height ?? null,
      has_alpha: a.has_alpha ?? null,
      core_kit_id: a.core_kit_id ?? null,
      smart_match: a.smart_match === true,
      ...guestDownloadFlag(auth, a.id),
      ...(reviewer && a.phi_open ? { phi_open: true } : {}),
    };
    }),
    kits: kits.map((k) => ({
      id: k.id,
      name: k.name,
      cover: presentCoverForClient(pictureRole(auth), k.cover, media),
    })),
    branding: branding.map((card) => brandingCardForClient(pictureRole(auth), card, media)),
    brandingTotal,
    collections: collections.map((card) => collectionCardForClient(pictureRoleFor(auth, card.cover?.id), card, media)),
  });
}
