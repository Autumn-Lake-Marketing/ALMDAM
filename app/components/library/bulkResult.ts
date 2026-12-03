import type { BulkResult } from "@/lib/bulk";

/**
 * The bulk result's small helpers, apart from the bar itself, so the Library page can read a
 * ZIP's result header without loading the bulk bar (which loads on the first selection).
 */

/** Id of the bar's result list (the toast's See why scrolls to it). */
export const BULK_RESULT_ID = "bulk-result";

/** The `X-Bulk-Result` header of a bulk ZIP (base64url JSON), or null. */
export function decodeBulkResultHeader(value: string): BulkResult | null {
  try {
    const pad = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = pad + "=".repeat((4 - (pad.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const json = JSON.parse(new TextDecoder().decode(bytes)) as BulkResult;
    if (!json || !Array.isArray(json.ok) || !Array.isArray(json.failed)) return null;
    return json;
  } catch {
    return null;
  }
}
