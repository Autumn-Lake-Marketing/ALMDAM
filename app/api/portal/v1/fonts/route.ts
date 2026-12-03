import { FONT_INFO } from "@/lib/portal-catalogue";
import { portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/fonts: font metadata only (no font files). */
export async function GET(request: Request) {
  return portalRead(request, "fonts", async () => ({ body: { fonts: FONT_INFO } }));
}
