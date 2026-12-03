import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { coreTurnedOff } from "@/lib/core-api";
import { loadTemplateLogo } from "@/lib/brand-template-logos";
import { envelopeLogoTint } from "@/lib/brand-template-html";
import { facilityContactDefaults, parseEnvelopeStyle, templateItem } from "@/lib/brand-template-rules";
import { resolveTemplatePlace } from "@/lib/brand-templates";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * What the generator page needs to draw a live preview for one item and facility: the printed
 * facility details, the office, fax, and website a business card starts with, and the Core logo
 * (inlined for print items, hosted for email). The person's own fields never leave the browser
 * until they download.
 */
export async function GET(request: Request) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;

  const url = new URL(request.url);
  const item = templateItem(url.searchParams.get("item"));
  if (!item) return NextResponse.json({ error: "Pick an item." }, { status: 400 });
  const resolved = await resolveTemplatePlace(item, url.searchParams.get("facility"));
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  const place = resolved.value;

  const loaded = await loadTemplateLogo(place.source, item, {
    variantId: url.searchParams.get("logo"),
    alt: place.alt,
    mode: "preview",
    tint: item.envelopeStyles ? envelopeLogoTint(parseEnvelopeStyle(url.searchParams.get("style"))) : null,
  });

  return NextResponse.json(
    {
      facility: place.facility,
      place: place.place,
      needsReview: place.needsReview,
      missing: place.missing,
      defaults: facilityContactDefaults(place.facility),
      logo: loaded.logo,
      logoChoices: loaded.choices,
      logoId: loaded.chosenId,
      logoProblem: loaded.problem,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
