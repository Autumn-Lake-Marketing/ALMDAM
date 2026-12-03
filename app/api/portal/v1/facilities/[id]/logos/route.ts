import { brandingOn, getPortalFacility, PortalAnswer, portalKitLogos, portalRead, PORTAL_LINK_TTL_S } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/portal/v1/facilities/{id}/logos: the facility's linked Branding kit with its approved,
 * unexpired logos. A facility with no kit linked answers 200 with kit_linked false and kits [].
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return portalRead(request, "facility_logos", async () => {
    // Branding off answers 403 for every facility, linked or not.
    await brandingOn();
    const { id } = await context.params;
    const facility = await getPortalFacility(id);
    if (!facility) throw new PortalAnswer(404, { error: "Facility not found." });
    const summary = { id: facility.id, display_name: facility.display_name, core_kit_id: facility.core_kit_id };
    const found = facility.core_kit_id ? await portalKitLogos(facility.core_kit_id) : null;
    return {
      body: {
        facility: summary,
        kit_linked: Boolean(found),
        kits: found?.kits ?? [],
        link_ttl_seconds: PORTAL_LINK_TTL_S,
        expires_at: found?.expires_at ?? null,
      },
      resource: facility.id,
    };
  });
}
