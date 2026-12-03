import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { HEADER_SEARCH_FILES, HEADER_SEARCH_SUGGESTIONS, headerSearchReady } from "@/lib/header-search-rules";
import { listLibraryResults } from "@/lib/library";
import { DEFAULT_LIBRARY_QUERY, libraryItemHrefWithReturn, libraryQueryString } from "@/lib/library-query";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { presentForPerson } from "@/lib/media-server";
import { suggestSearches } from "@/lib/search-suggest";

export const runtime = "nodejs";

/**
 * The header search dropdown (Oct 27, 2026, item 12): up to three suggested searches and the top
 * five Library files for the words, in the Library's own order and with its own rules (only files
 * this person may open; restricted files left out, as in the Library by default), each with its
 * small picture. Not recorded as a search: the Library records the search the person opens.
 */
export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 200);
  if (!headerSearchReady(q)) {
    return NextResponse.json({ suggestions: [], files: [] }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const viewer = { role: auth.role, capabilities: auth.capabilities, collectionGrants: auth.collectionGrants, id: auth.id, email: auth.email };
  const query = { ...DEFAULT_LIBRARY_QUERY, q };
  const [suggested, results] = await Promise.all([suggestSearches(viewer, q), listLibraryResults(query, viewer, undefined, { offset: 0, limit: HEADER_SEARCH_FILES })]);
  const top = results.assets.slice(0, HEADER_SEARCH_FILES);
  const media = await mediaDelivery({ assetIds: mediaIdsOf(top) });
  const back = libraryQueryString(query);
  return NextResponse.json(
    {
      suggestions: suggested.slice(0, HEADER_SEARCH_SUGGESTIONS).map((item) => item.text),
      total: results.total,
      files: top.map((asset) => {
        const shown = presentForPerson(auth, asset, media);
        return {
          id: asset.id,
          filename: asset.filename,
          mime_type: shown.mime_type,
          thumb: shown.media.grid,
          href: libraryItemHrefWithReturn(asset, back),
        };
      }),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
