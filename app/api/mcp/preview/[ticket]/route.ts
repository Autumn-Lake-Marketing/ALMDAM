import { NextResponse } from "next/server";
import { authenticateAiConnection } from "@/lib/ai-access";
import { PREVIEW_TOOL, downloadTicketKey, verifyDownloadTicket } from "@/lib/ai-download-ticket";
import { hasLevel } from "@/lib/ai-levels";
import { countAiCall } from "@/lib/ai-rate";
import { getToolSwitches } from "@/lib/ai-tool-switches";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { getAsset } from "@/lib/assets";
import { EMBED_PLACEHOLDER_PNG } from "@/lib/embed-placeholder";
import { getFeatureFlags, ocrPhiEnabled } from "@/lib/feature-flags";
import { makeVisionPicture } from "@/lib/mcp-vision";
import { VISION_MIME, visionRefusal } from "@/lib/mcp-vision-rules";
import { isMissingRelation } from "@/lib/pg-errors";
import { openPhiIds } from "@/lib/phi-reviews";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { parsePurgedAt } from "@/lib/rejected-purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * A preview link an AI tool returned (preview_url in search_library, get_asset, find_similar,
 * get_collection, the Branding kit tools, and get_review_item). Public in proxy.ts: the signed
 * ticket is the capability, and it works for 5 minutes (lib/ai-download-ticket.ts).
 *
 * Every fetch checks everything again as the person who connected the AI app: the AI apps switch is
 * on (else 503 with Retry-After: paused), the connection is live, the person is active and still
 * allowed an AI app with Read, "Show me this image" (view_asset) is not switched off for their role
 * or this connection, the fetch fits the 500 pictures and download links a day (else 429), and the
 * file passes the same picture rule as view_asset
 * (lib/mcp-vision-rules.ts visionRefusal), after the read-time expiry and release checks. So a file
 * the person only sees with a watermark (restricted, expired, not approved yet, or anything for a
 * guest) never comes back clean or marked: the answer is the grey "Image unavailable" picture.
 * A served picture is the same capped JPEG view_asset sends (at most 768 px and 200 KB, no camera
 * or location data), made from a capped derivative, never the original, and the response never
 * redirects or carries a Cloudinary, engine, or storage URL. Nothing is cached.
 */
const HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
} as const;

function unavailable(status: 403 | 404 | 410 | 429 | 503, extra?: Record<string, string>): NextResponse {
  return new NextResponse(new Uint8Array(EMBED_PLACEHOLDER_PNG), {
    status,
    headers: { "Content-Type": "image/png", ...HEADERS, ...extra },
  });
}

export async function GET(_request: Request, context: { params: Promise<{ ticket: string }> }) {
  const { ticket } = await context.params;
  const key = downloadTicketKey(process.env.CRON_SECRET);
  if (!key) return unavailable(503);
  let raw = ticket;
  try {
    raw = decodeURIComponent(ticket);
  } catch {
    // Not percent-encoded; tickets are base64url and a dot.
  }
  const payload = verifyDownloadTicket(raw, key);
  if (!payload || payload.k !== "preview") return unavailable(410);

  const auth = await authenticateAiConnection(payload.c);
  if (!auth.ok) {
    return auth.retryAfter != null ? unavailable(503, { "Retry-After": String(auth.retryAfter) }) : unavailable(403);
  }
  const principal = auth.principal;
  if (!hasLevel(principal.levels, "read")) return unavailable(403);
  // A preview is view_asset's picture: its tool switch stops links already made, and each fetch
  // counts toward the same 500 pictures and download links a day.
  const switches = await getToolSwitches(principal.role, principal.connectionId);
  if (switches.roleOff.includes(PREVIEW_TOOL) || switches.connectionOff.includes(PREVIEW_TOOL)) return unavailable(403);
  const rate = await countAiCall(principal.connectionId, "download_link");
  if (!rate.allowed) return unavailable(429, { "Retry-After": String(rate.retryAfterSeconds) });

  const id = payload.a;
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const asset = await getAsset(id);
  if (!asset) return unavailable(410);
  const flags = await getFeatureFlags();
  const phiOpen = ocrPhiEnabled(flags)
    ? await openPhiIds([id]).then(
        (open) => open.has(id),
        (error) => {
          if (isMissingRelation(error)) return false;
          throw error;
        },
      )
    : false;
  const refusal = visionRefusal(
    {
      status: asset.status,
      expired_at: asset.expired_at,
      restriction_reason: asset.restriction_reason,
      purged: Boolean(parsePurgedAt(asset.purged_at)),
      phiOpen,
    },
    principal,
    id,
  );
  if (refusal) return unavailable(refusal === "purged" ? 410 : 403);

  const made = await makeVisionPicture(asset);
  if (!made.ok) return unavailable(404);
  return new NextResponse(new Uint8Array(made.picture.data), {
    headers: {
      "Content-Type": VISION_MIME,
      "Content-Length": String(made.picture.data.length),
      "Content-Disposition": "inline",
      ...HEADERS,
    },
  });
}
