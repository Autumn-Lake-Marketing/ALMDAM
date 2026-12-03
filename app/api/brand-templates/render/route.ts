import { NextResponse } from "next/server";
import { denyGuestDownload, requireRole } from "@/lib/auth";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { coreTurnedOff } from "@/lib/core-api";
import { renderArt, renderFontFiles } from "@/lib/brand-template-assets";
import { buildTemplate, envelopeLogoTint, pickPages, templateDocument, templateFontCss } from "@/lib/brand-template-html";
import { loadTemplateLogo } from "@/lib/brand-template-logos";
import { RenderUnavailableError, renderTemplate } from "@/lib/brand-template-render";
import {
  facilityContactDefaults,
  parseCardSide,
  parseEnvelopeStyle,
  parsePersonFields,
  parsePhotoDataUrl,
  templateFilename,
  templateItem,
} from "@/lib/brand-template-rules";
import { resolveTemplatePlace } from "@/lib/brand-templates";

export const runtime = "nodejs";
export const maxDuration = 60;

function bad(error: string, status = 400) {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Renders one brand template to PDF (print) or PNG in headless Chromium. Everything is rebuilt on
 * the server from the facility row and the Core kit: the browser sends only the choices and the
 * person's fields (on a business card that includes the office, fax, and website, which start from
 * facility details and can be edited). Same access as Core downloads: viewer and up, not guests,
 * Core turned on.
 */
export async function POST(request: Request) {
  const guest = await denyGuestDownload();
  if (guest) return guest;
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object") return bad("Send the template choices.");
    body = parsed as Record<string, unknown>;
  } catch {
    return bad("Send the template choices.");
  }

  const item = templateItem(typeof body.item === "string" ? body.item : null);
  if (!item) return bad("Pick an item.");
  const format = body.format;
  if (format !== "pdf" && format !== "png") return bad("Pick PDF or PNG.");
  if (!item.outputs.includes(format)) return bad(`${item.label} is not available as ${format.toUpperCase()}.`);
  // Two-sided items: a PNG is one side; the PDF has both.
  const side = item.sides && format === "png" ? (parseCardSide(body.side) ?? item.sides[0].id) : null;
  const marks = Boolean(item.printMarks) && format === "pdf" && body.marks === true;
  const envelopeStyle = item.envelopeStyles ? parseEnvelopeStyle(body.style) : undefined;

  const resolved = await resolveTemplatePlace(item, body.facility);
  if (!resolved.ok) return bad(resolved.error, resolved.status);
  const place = resolved.value;

  const person = parsePersonFields(item, body.person, facilityContactDefaults(place.facility));
  if (!person.ok) return bad(person.error);
  const photo = item.photo ? parsePhotoDataUrl(body.photo) : ({ ok: true, value: null } as const);
  if (!photo.ok) return bad(photo.error);

  const loaded = await loadTemplateLogo(place.source, item, {
    variantId: typeof body.logo === "string" ? body.logo : null,
    alt: place.alt,
    mode: "render",
    tint: envelopeLogoTint(envelopeStyle),
  });
  if (!loaded.logo) return bad(loaded.problem ?? "No logo was found for this facility.", 409);

  const full = buildTemplate({
    item: item.id,
    facility: place.facility,
    logo: loaded.logo,
    person: person.value,
    photo: photo.value,
    art: renderArt(),
    options: { awards: body.awards !== false, emailFont: "brand", marks, envelopeStyle },
  });
  const built = side ? pickPages(full, [side]) : full;

  let file: Buffer;
  try {
    file = await renderTemplate(templateDocument(built, templateFontCss(renderFontFiles())), built, format);
  } catch (error) {
    if (error instanceof RenderUnavailableError) return bad(error.message, 503);
    console.error("brand template: render failed", item.id, error instanceof Error ? error.name : "unknown");
    return bad("The file could not be made. Try again.", 500);
  }

  const variant = side ?? (marks ? "print" : envelopeStyle === "orange" ? "orange" : null);
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "brand_template.download",
    entityType: "facility",
    entityId: place.facility ? String(body.facility) : null,
    after: { item: item.id, format, place: place.place, logo: loaded.chosenId, ...(variant ? { variant } : {}) },
    summary: buildAuditSummary({
      action: "brand_template.download",
      actorEmail: auth.email,
      detail: `${item.label}, ${place.place}, ${format.toUpperCase()}${variant ? ` (${variant})` : ""}`,
    }),
  });

  const filename = templateFilename(item.id, place.place, person.value, format, variant);
  return new NextResponse(new Uint8Array(file), {
    headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "image/png",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
