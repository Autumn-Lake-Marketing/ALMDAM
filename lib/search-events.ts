import "server-only";

import { db } from "./db";
import {
  librarySearchFilters,
  librarySearchKey,
  shouldLogLibrarySearch,
  type LibraryQuery,
} from "./library-query";

function isMissingRelation(error: unknown): boolean {
  const code =
    typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  return code === "42P01" || code === "3F000";
}

/**
 * Library searches are recorded in asset_library.search_events. They feed search suggestions
 * (lib/search-suggest.ts), Analytics, and Activity. There is no visible Recent or Saved list.
 */

export async function recordSearchEvent(input: {
  userId: string;
  userEmail: string;
  query: LibraryQuery;
  resultCount: number;
  searchMode?: "keyword" | "hybrid";
}): Promise<void> {
  if (!shouldLogLibrarySearch(input.query)) return;
  const queryString = librarySearchKey(input.query);
  try {
    const recent = await db().query(
      `select 1 from asset_library.search_events
        where user_id = $1::uuid
          and query_string = $2
          and occurred_at > now() - interval '60 seconds'
        limit 1`,
      [input.userId, queryString],
    );
    if ((recent.rowCount ?? 0) > 0) return;
    const filters = JSON.stringify(librarySearchFilters(input.query));
    const mode = input.searchMode === "hybrid" ? "hybrid" : "keyword";
    try {
      await db().query(
        `insert into asset_library.search_events
           (user_id, user_email, query, filters, query_string, result_count, search_mode)
         values ($1::uuid, $2, $3, $4::jsonb, $5, $6, $7)`,
        [input.userId, input.userEmail, input.query.q, filters, queryString, input.resultCount, mode],
      );
    } catch (error) {
      const code =
        typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
      if (code !== "42703") throw error;
      await db().query(
        `insert into asset_library.search_events
           (user_id, user_email, query, filters, query_string, result_count)
         values ($1::uuid, $2, $3, $4::jsonb, $5, $6)`,
        [input.userId, input.userEmail, input.query.q, filters, queryString, input.resultCount],
      );
    }
  } catch (error) {
    if (isMissingRelation(error)) return;
    console.error("[search]", error);
  }
}
