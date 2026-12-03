import { CORPORATE_DETAILS } from "@/lib/brand-template-rules";
import { listPortalFacilities, portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/facilities: every facility details row (service token required). */
export async function GET(request: Request) {
  return portalRead(request, "facilities", async () => {
    const facilities = await listPortalFacilities();
    return { body: { facilities, count: facilities.length, corporate: CORPORATE_DETAILS } };
  });
}
