import { listPortalRegions, portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/regions: every region (ready false and [] before the regions migration). */
export async function GET(request: Request) {
  return portalRead(request, "regions", async () => ({ body: await listPortalRegions() }));
}
