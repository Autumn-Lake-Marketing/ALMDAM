import { brandingOn, isKitSlug, PortalAnswer, portalKitLogos, portalRead, PORTAL_LINK_TTL_S } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/portal/v1/kits/{id}/logos: one kit's approved, unexpired logos; id "corporate" gives
 * every Corporate kit. 404 when the kit is unknown.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return portalRead(request, "kit_logos", async () => {
    await brandingOn();
    const { id } = await context.params;
    const slug = id.toLowerCase();
    const found = isKitSlug(slug) ? await portalKitLogos(slug) : null;
    if (!found) throw new PortalAnswer(404, { error: "Branding kit not found." });
    return { body: { kits: found.kits, link_ttl_seconds: PORTAL_LINK_TTL_S, expires_at: found.expires_at }, resource: slug };
  });
}
