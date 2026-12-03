import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { recentSearches, suggestSearches } from "@/lib/search-suggest";

export const runtime = "nodejs";

/**
 * Library search suggestions (S3): up to three text completions of `q`, for the signed-in
 * person and only from what they may open. See lib/search-suggest-rules.ts. `suggestions` is the
 * words; `items` adds what each one is (the person's recent search, a popular search, a file name,
 * a tag, a creator, ...), shown beside it in the strip. With no `q` (the bar was focused with
 * nothing typed) the answer is up to three of the person's own recent searches.
 */
export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const items = q.trim()
    ? await suggestSearches(
        { role: auth.role, capabilities: auth.capabilities, collectionGrants: auth.collectionGrants, id: auth.id, email: auth.email },
        q,
      )
    : await recentSearches({ id: auth.id });
  return NextResponse.json(
    { suggestions: items.map((item) => item.text), items },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
