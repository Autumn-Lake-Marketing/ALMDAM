import { portalIndex, portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1: the Marketing Portal API index (service token required; lib/portal-api.ts). */
export async function GET(request: Request) {
  return portalRead(request, "index", async () => ({ body: await portalIndex() }));
}
