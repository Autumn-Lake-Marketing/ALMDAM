import { CORPORATE_DETAILS, ENVELOPE_STYLES, TEMPLATE_ITEMS } from "@/lib/brand-template-rules";
import { mediaPublicOrigin } from "@/lib/media-delivery";
import { TEMPLATE_ART } from "@/lib/portal-catalogue";
import { portalRead } from "@/lib/portal-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/portal/v1/templates: brand template items and the public template art (static). */
export async function GET(request: Request) {
  return portalRead(request, "templates", async () => {
    const origin = mediaPublicOrigin();
    return {
      body: {
        items: TEMPLATE_ITEMS,
        envelope_styles: ENVELOPE_STYLES,
        corporate: CORPORATE_DETAILS,
        art: TEMPLATE_ART.map((file) => ({ ...file, url: `${origin}${file.path}` })),
        note: "Art files are public static files (no token needed to fetch them). Layouts are ALMDAM code (lib/brand-template-html.ts), not data.",
      },
    };
  });
}
