import "server-only";
import { NextResponse } from "next/server";
import { EMBED_PLACEHOLDER_PNG } from "./embed-placeholder";

/** Same grey "Image unavailable" PNG as embeds, so an <img> never shows a broken icon. */
export function unavailable(status: number): NextResponse {
  return new NextResponse(new Uint8Array(EMBED_PLACEHOLDER_PNG), {
    status,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export function redirect(url: string, cacheControl: string, cache?: string): NextResponse {
  const response = NextResponse.redirect(url, 302);
  response.headers.set("Cache-Control", cacheControl);
  response.headers.set("Referrer-Policy", "no-referrer");
  if (cache) response.headers.set("X-Media-Cache", cache);
  return response;
}

/** Vercel sends at most 4.5 MB in one buffered body; bigger fresh files go out as a presigned R2 link. */
export const INLINE_MAX_BYTES = 4 * 1024 * 1024;
