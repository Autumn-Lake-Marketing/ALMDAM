import { getPortalFacility, PortalAnswer, portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/facilities/{id}: one facility details row; 404 when unknown. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return portalRead(request, "facility", async () => {
    const { id } = await context.params;
    const facility = await getPortalFacility(id);
    if (!facility) throw new PortalAnswer(404, { error: "Facility not found." });
    return { body: { facility }, resource: facility.id };
  });
}
