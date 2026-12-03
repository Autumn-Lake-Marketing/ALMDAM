import { listPortalKits, portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/kits: every Branding kit (no files; see /kits/{id}/logos). */
export async function GET(request: Request) {
  return portalRead(request, "kits", async () => {
    const kits = await listPortalKits();
    return { body: { kits, count: kits.length } };
  });
}
