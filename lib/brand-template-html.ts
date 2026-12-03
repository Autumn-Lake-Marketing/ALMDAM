/**
 * Brand template layouts. Pure and client-safe: the generator page draws the live preview from
 * these, and the server renders the same markup to PDF and PNG in headless Chromium
 * (lib/brand-template-render.ts), so the preview and the download match.
 *
 * Print items are SVG pages in points, laid out from the designer's PDFs (Brand Refresh, read
 * with pdftotext -bbox and the PDF content streams):
 * - Letterhead: Al_<Facility>_Letterhead.pdf, 612 × 792 pt, no bleed.
 * - Business card: Advanced Rehab.pdf and Corporate_BC_Example.pdf, 252 × 144 pt, two sides,
 *   0.125 in bleed and crop marks on the print PDF.
 * - Envelope: AL_Envelope.pdf (the #10 front at 684 × 297 pt, sand or orange).
 * - Name tag: Corporate Branding - Lanyards Horizontal - Facility.pdf, 270 × 162 pt.
 * The email signature is a table with inline styles (Outlook and Gmail ignore <style> blocks),
 * after "ALH - Signature Final - Facility/Corporate.png".
 *
 * Fonts: the designs use Proxima Nova. Until it is licensed for server-side embedding the
 * templates print in Figtree (OFL), the closest open match; see templateFontCss.
 */

import { addressLines, cityStateZip, type FacilityPrintDetails } from "./facility-details-rules";
import { fitFontSize, textWidthEm, type MetricWeight } from "./brand-template-metrics";
import { CORPORATE_DETAILS, type EnvelopeStyle, type PersonFields, type TemplateItemId } from "./brand-template-rules";

/** A logo ready to place. `width`/`height` are the file's own size; `crop` is the part with ink, in the same units. */
export type TemplateLogo = {
  src: string;
  width: number;
  height: number;
  crop: { x: number; y: number; width: number; height: number } | null;
  alt: string;
  /** Hosted, trimmed PNG for email (signatures cannot carry data: images). Display size in px. */
  email?: { src: string; width: number; height: number } | null;
};

/** Fixed brand art. URLs in the browser and in copied email HTML; data: URIs in server renders. */
export type TemplateArt = {
  /** "Keep good going." vector, horizontal (letterhead). */
  tagline: string;
  /** "Keep good going" vector, vertical (name tag). */
  taglineVertical: string;
  /** PNG of the tagline for email. */
  taglineEmail: string;
  /** Awards and partners row for email. */
  awards: string;
  /** "Keep good going." in sand, for the orange envelope. */
  taglineSand: string;
  /** Corporate horizontal lockup (tree and AUTUMN LAKE HEALTHCARE), business card front. */
  alhHorizontal: string;
  /** The big orange leaves on the business card back, drawn over the bleed box. */
  leaves: string;
  /** The tree on its own, bottom right of the sand envelope. */
  envelopeTree: string;
};

export type TemplateInput = {
  item: TemplateItemId;
  /** Null is Corporate. */
  facility: FacilityPrintDetails | null;
  logo: TemplateLogo | null;
  person: PersonFields;
  /** data: URL, name tag only. */
  photo: string | null;
  art: TemplateArt;
  options?: {
    awards?: boolean;
    emailFont?: "email" | "brand";
    /** Business card print PDF: 0.125 in bleed and crop marks around each side. */
    marks?: boolean;
    /** Live preview only: blank office and fax lines show as grey placeholders. Downloads leave them off. */
    placeholders?: boolean;
    envelopeStyle?: EnvelopeStyle;
  };
};

export type PrintPageId = "page" | "front" | "back";
export type PrintPage = { id: PrintPageId; label: string; svg: string };

/**
 * A print item is one or more pages of the same size (the business card has a front and a back).
 * `svg` is the first page, kept for single-page callers.
 */
export type BuiltTemplate =
  | {
      kind: "print";
      widthPt: number;
      heightPt: number;
      svg: string;
      pages: PrintPage[];
      /** Print PDFs with marks: where the trim and bleed sit, in points from each page edge (TrimBox, BleedBox). */
      boxes?: { trimInset: number; bleedInset: number };
    }
  | { kind: "email"; widthPx: number; html: string };

function printed(
  widthPt: number,
  heightPt: number,
  pages: PrintPage[],
  boxes?: { trimInset: number; bleedInset: number },
): BuiltTemplate {
  return { kind: "print", widthPt, heightPt, svg: pages[0]?.svg ?? "", pages, ...(boxes ? { boxes } : {}) };
}

// ---- Fonts -------------------------------------------------------------------------------------

/** Bundled stand-in (OFL). `ALH Brand Sans` is the licensed Proxima Nova when its files are installed. */
export const PRINT_FONT_STACK = "'ALH Brand Sans', 'ALH Figtree', Arial, Helvetica, sans-serif";
/** Email readers get Proxima Nova when it is installed on their computer, otherwise Arial. */
export const EMAIL_FONT_STACK = "'Proxima Nova', Arial, Helvetica, sans-serif";
/** The signature PNG uses the template font so it matches the designed signature. */
export const EMAIL_BRAND_FONT_STACK = `'Proxima Nova', ${PRINT_FONT_STACK}`;

export type FontFile = { family: "ALH Figtree" | "ALH Brand Sans"; weight: 300 | 400 | 500 | 600; src: string; format: "woff2" | "woff" | "opentype" | "truetype" };

/** @font-face rules for the template fonts. `src` is a URL in the browser or a data: URI on the server. */
export function templateFontCss(files: readonly FontFile[]): string {
  return files
    .map(
      (f) =>
        `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight};font-display:block;src:url("${f.src}") format("${f.format}")}`,
    )
    .join("\n");
}

// ---- Escaping ----------------------------------------------------------------------------------

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Only data:, https:, and same-site paths reach a src attribute. */
export function safeSrc(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(v)) return v;
  if (/^https:\/\/[^\s"'<>]+$/i.test(v)) return v;
  if (/^\/[^/\\\s"'<>][^\s"'<>]*$/.test(v)) return v;
  return "";
}

function n(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

// ---- Shared pieces -----------------------------------------------------------------------------

/** Fit the logo's inked area inside a box, anchored top-left (or centred). */
export function placeLogo(
  logo: Pick<TemplateLogo, "width" | "height" | "crop">,
  box: { maxWidth: number; maxHeight: number },
): { width: number; height: number; viewBox: { x: number; y: number; width: number; height: number } } {
  const crop = logo.crop ?? { x: 0, y: 0, width: logo.width, height: logo.height };
  const aspect = crop.width > 0 && crop.height > 0 ? crop.width / crop.height : 1;
  let width = box.maxWidth;
  let height = width / aspect;
  if (height > box.maxHeight) {
    height = box.maxHeight;
    width = height * aspect;
  }
  return { width, height, viewBox: crop };
}

function svgLogo(
  logo: TemplateLogo | null,
  box: { x: number; y: number; maxWidth: number; maxHeight: number },
  align: "start" | "center" = "start",
): string {
  const src = logo ? safeSrc(logo.src) : "";
  if (!logo || !src) {
    const size = Math.min(9, box.maxHeight * 0.3);
    return `<g><rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.maxWidth)}" height="${n(box.maxHeight * 0.75)}" fill="none" stroke="#b9b4a8" stroke-width="0.75" stroke-dasharray="3 2"/><text x="${n(box.x + 8)}" y="${n(box.y + box.maxHeight * 0.42)}" font-family="${escapeXml(PRINT_FONT_STACK)}" font-size="${n(size)}" fill="#8a8578">Logo not found in Branding</text></g>`;
  }
  const placed = placeLogo(logo, box);
  const vb = placed.viewBox;
  const x = align === "center" ? box.x + (box.maxWidth - placed.width) / 2 : box.x;
  const y = align === "center" ? box.y + (box.maxHeight - placed.height) / 2 : box.y;
  return `<svg x="${n(x)}" y="${n(y)}" width="${n(placed.width)}" height="${n(placed.height)}" viewBox="${n(vb.x)} ${n(vb.y)} ${n(vb.width)} ${n(vb.height)}" preserveAspectRatio="xMinYMin meet" overflow="hidden" role="img" aria-label="${escapeXml(logo.alt)}"><image href="${escapeXml(src)}" x="0" y="0" width="${n(logo.width)}" height="${n(logo.height)}" preserveAspectRatio="none"/></svg>`;
}

function svgText(
  text: string,
  attrs: {
    x: number;
    y: number;
    size: number;
    weight: number;
    fill: string;
    tracking?: number;
    transform?: string;
    /** Squeeze the line to this width when it is still too long at the smallest size. */
    maxWidth?: number;
  },
): string {
  if (!text) return "";
  const spacing = attrs.tracking ? `;letter-spacing:${n(attrs.tracking)}px` : "";
  const place = attrs.transform ? `transform="${attrs.transform}"` : `x="${n(attrs.x)}" y="${n(attrs.y)}"`;
  const squeeze =
    attrs.maxWidth && isMetricWeight(attrs.weight) && lineWidth(text, attrs.weight, attrs.size, attrs.tracking ?? 0) > attrs.maxWidth
      ? ` textLength="${n(attrs.maxWidth)}" lengthAdjust="spacingAndGlyphs"`
      : "";
  return `<text ${place}${squeeze} font-family="${escapeXml(PRINT_FONT_STACK)}" font-size="${n(attrs.size)}" font-weight="${attrs.weight}" fill="${attrs.fill}" style="font-kerning:normal${spacing}">${escapeXml(text)}</text>`;
}

function isMetricWeight(weight: number): weight is MetricWeight {
  return weight === 400 || weight === 500 || weight === 600;
}

/** Printed width in points, letter-spacing included. */
function lineWidth(text: string, weight: MetricWeight, size: number, tracking = 0): number {
  return textWidthEm(text, weight, tracking / size) * size;
}

/** Largest size that fits, with the tracking scaled along with the type (as InDesign does). */
function fitTracked(text: string, opts: { weight: MetricWeight; max: number; min: number; maxWidth: number; tracking: number }): { size: number; tracking: number } {
  const size = fitFontSize(text, { weight: opts.weight, max: opts.max, min: opts.min, maxWidth: opts.maxWidth, letterSpacingEm: opts.tracking / opts.max });
  return { size, tracking: (opts.tracking * size) / opts.max };
}

function page(widthPt: number, heightPt: number, body: string, label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${widthPt} ${heightPt}" width="${widthPt}pt" height="${heightPt}pt" role="img" aria-label="${escapeXml(label)}">${body}</svg>`;
}

// ---- Letterhead --------------------------------------------------------------------------------

/** From Al_ArlingtonWest_Letterhead.pdf (and 64 more that share the layout). */
export const LETTERHEAD = {
  widthPt: 612,
  heightPt: 792,
  /** 50% Sand tint as printed. */
  background: "#f8f9f2",
  orange: "#f36329",
  maroon: "#8a1826",
  /** Every facility lockup prints 213.8 pt wide from (36.7, 37.4); sub-brand marks are height-limited. */
  logo: { x: 36.7, y: 37.4, maxWidth: 213.8, maxHeight: 78 },
  /** Proxima Nova Light 8 pt, tracking 150 (1.2 pt), leading 9.6 pt. */
  text: { size: 8, tracking: 1.2, weight: 300 },
  address: { x: 33.92, firstBaseline: 756.58, leading: 9.6 },
  /** Reads bottom to top; baseline at x 574.6, starting 702.95 pt from the top. */
  website: { x: 574.6161, y: 702.9483 },
  rule: { y: 727.54, width: 1 },
  tagline: { x: 396.879, y: 748.164, width: 175.887, height: 27.863 },
} as const;

/** The website as printed: upper case, no scheme or trailing slash. */
export function printedWebsite(website: string | null | undefined): string {
  return (website ?? "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toUpperCase();
}

function buildLetterhead(input: TemplateInput): BuiltTemplate {
  const L = LETTERHEAD;
  const facility = input.facility;
  const lines = facility ? addressLines(facility).map((line) => line.toUpperCase()) : [];
  const website = printedWebsite(facility?.website);
  const textAttrs = { size: L.text.size, weight: L.text.weight, fill: L.maroon, tracking: L.text.tracking };
  const body = [
    `<rect x="0" y="0" width="${L.widthPt}" height="${L.heightPt}" fill="${L.background}"/>`,
    svgLogo(input.logo, L.logo),
    website
      ? svgText(website, { ...textAttrs, x: 0, y: 0, transform: `translate(${L.website.x} ${L.website.y}) rotate(-90)` })
      : "",
    `<line x1="0" y1="${L.rule.y}" x2="${L.widthPt}" y2="${L.rule.y}" stroke="${L.orange}" stroke-width="${L.rule.width}"/>`,
    ...lines.map((line, i) => svgText(line, { ...textAttrs, x: L.address.x, y: L.address.firstBaseline + i * L.address.leading })),
    artImage(input.art.tagline, L.tagline, "Keep good going."),
  ].join("");
  return printed(L.widthPt, L.heightPt, [
    { id: "page", label: "Letterhead", svg: page(L.widthPt, L.heightPt, body, `${facility?.displayName ?? "Autumn Lake Healthcare"} letterhead`) },
  ]);
}

function artImage(src: string, box: { x: number; y: number; width: number; height: number }, alt: string): string {
  const safe = safeSrc(src);
  if (!safe) return "";
  return `<image href="${escapeXml(safe)}" x="${n(box.x)}" y="${n(box.y)}" width="${n(box.width)}" height="${n(box.height)}" preserveAspectRatio="xMidYMid meet"><title>${escapeXml(alt)}</title></image>`;
}

// ---- Name tag ----------------------------------------------------------------------------------

/** From Corporate Branding - Lanyards Horizontal - Facility.pdf. */
export const NAME_TAG = {
  widthPt: 270,
  heightPt: 162,
  /** Sand, CMYK 5/3/9/0. */
  background: "#f2f2e5",
  maroon: "#7a1520",
  logo: { x: 26, y: 26.5, maxWidth: 130.75, maxHeight: 46 },
  /** Proxima Nova Semibold 26.09 pt; shrinks to fit before the tagline. */
  name: { x: 25.34, baseline: 100.22, size: 26.09, min: 12, weight: 600 },
  /** Proxima Nova Medium 10.03 pt, upper case. */
  title: { x: 27.46, baseline: 113.76, size: 10.03, min: 6.5, weight: 500 },
  /** Text stops before the vertical tagline. */
  textRight: 226,
  tagline: { x: 234.473, y: 8.688, width: 23.883, height: 145.805 },
  /** Optional portrait, above the name and left of the tagline. */
  photo: { x: 172, y: 14, width: 54, height: 66, radius: 4 },
} as const;

function buildNameTag(input: TemplateInput): BuiltTemplate {
  const T = NAME_TAG;
  const name = input.person.name;
  const title = input.person.title.toUpperCase();
  const nameSize = fitFontSize(name, { weight: 600, max: T.name.size, min: T.name.min, maxWidth: T.textRight - T.name.x });
  const titleSize = fitFontSize(title, { weight: 500, max: T.title.size, min: T.title.min, maxWidth: T.textRight - T.title.x });
  const photo = input.photo ? safeSrc(input.photo) : "";
  const logoBox = photo ? { ...T.logo, maxWidth: Math.min(T.logo.maxWidth, T.photo.x - 8 - T.logo.x) } : T.logo;
  const body = [
    `<rect x="0" y="0" width="${T.widthPt}" height="${T.heightPt}" fill="${T.background}"/>`,
    svgLogo(input.logo, logoBox),
    photo
      ? `<defs><clipPath id="nt-photo"><rect x="${T.photo.x}" y="${T.photo.y}" width="${T.photo.width}" height="${T.photo.height}" rx="${T.photo.radius}"/></clipPath></defs><image href="${escapeXml(photo)}" x="${T.photo.x}" y="${T.photo.y}" width="${T.photo.width}" height="${T.photo.height}" preserveAspectRatio="xMidYMid slice" clip-path="url(#nt-photo)"/>`
      : "",
    svgText(name, { x: T.name.x, y: T.name.baseline, size: nameSize, weight: T.name.weight, fill: T.maroon, maxWidth: T.textRight - T.name.x }),
    svgText(title, { x: T.title.x, y: T.title.baseline, size: titleSize, weight: T.title.weight, fill: T.maroon, maxWidth: T.textRight - T.title.x }),
    artImage(input.art.taglineVertical, T.tagline, "Keep good going"),
  ].join("");
  return printed(T.widthPt, T.heightPt, [{ id: "page", label: "Name tag", svg: page(T.widthPt, T.heightPt, body, `${name || "Name"} name tag`) }]);
}

// ---- Business card -----------------------------------------------------------------------------

/**
 * From Advanced Rehab.pdf (trim, 252 × 144 pt) and Corporate_BC_Example.pdf (the same card with
 * bleed and marks, 294 × 186 pt). Coordinates are trim points from the top-left; the bleed runs to
 * -9 and 261 × 153. Every facility package shares this design: the front is the same corporate
 * card with the person's details, and the back carries the facility lockup beside the leaves.
 */
export const BUSINESS_CARD = {
  widthPt: 252,
  heightPt: 144,
  /** 0.125 in. */
  bleed: 9,
  /** Crop marks as in Corporate_BC_Example.pdf: 0.25 pt, 15 pt long, 6 pt off the trim, on a 21 pt margin. */
  marks: { margin: 21, length: 15, offset: 6, width: 0.25 },
  /** The front is white paper, bleed included, as on the designer PDFs. */
  front: "#ffffff",
  /** CMYK 30/100/90/38. */
  maroon: "#7a1520",
  /** CMYK 0/66/89/0. */
  orange: "#f36329",
  /** AL_SingleColor_Secondary_Horizontal, as placed on every front. */
  frontLogo: { x: 11.238, y: 14.172, width: 107.942, height: 17.008 },
  /** Proxima Nova Semibold 15 pt. */
  name: { x: 40.4612, baseline: 63.0933, size: 15, min: 9, weight: 600 },
  /** Proxima Nova Medium 6 pt, tracking 165 (0.99 pt), upper case. */
  title: { x: 40.4612, baseline: 72.3099, size: 6, min: 4.5, weight: 500, tracking: 0.99 },
  /** Proxima Nova Regular 6 pt, tracking 70 (0.42 pt): P. and O. on the left, F. and E. on the right. */
  contact: { size: 6, min: 5, weight: 400, tracking: 0.42, columns: [40.4612, 101.1057], firstBaseline: 94.217, leading: 9, gutter: 4 },
  /** Proxima Nova 5 pt, tracking 140 (0.7 pt), orange, upper case. */
  website: { x: 40.4612, baseline: 129.23, size: 5, min: 4, weight: 500, tracking: 0.7 },
  /** Text stops before the vertical tagline. */
  textRight: 212,
  /** "Keep good going." reading bottom to top: the inked box on the trim. */
  tagline: { x: 217.57, y: 11.04, width: 19.42, height: 122.64 },
  /** Facility lockup on the back: centred where the corporate AUTUMN LAKE HEALTHCARE sits (95.5, 60.1, 137.4 × 23.8). */
  backLogo: { x: 95.46, y: 41, maxWidth: 137.4, maxHeight: 62 },
} as const;

export type ContactKey = "phone" | "office" | "fax" | "email";
export type PlacedContact = { key: ContactKey; text: string; x: number; baseline: number; ghost: boolean };

const CONTACT_PREFIX: Record<ContactKey, string> = { phone: "P.", office: "O.", fax: "F.", email: "E." };
/** Preview-only stand-ins for a blank office or fax. About as wide as a number, so the columns match the download. */
const CONTACT_GHOST: Partial<Record<ContactKey, string>> = { office: "placeholder", fax: "placeholder" };

/**
 * Where the P. / O. / F. / E. lines go. The design has two columns (P. and O. left, F. and E.
 * right); blank lines close up within their column, and a lone right column moves left. When a
 * line would run past its column (a long email or an extension), the lines stack in one column
 * instead, in P. O. F. E. order, and shrink only if they still do not fit.
 */
export function layoutContactLines(
  person: Pick<PersonFields, ContactKey>,
  opts: { placeholders?: boolean } = {},
): { lines: PlacedContact[]; size: number; tracking: number } {
  const C = BUSINESS_CARD.contact;
  const entry = (key: ContactKey) => {
    const value = person[key].trim();
    if (value) return { key, text: `${CONTACT_PREFIX[key]} ${value}`, ghost: false };
    const ghost = opts.placeholders ? CONTACT_GHOST[key] : undefined;
    return ghost ? { key, text: `${CONTACT_PREFIX[key]} ${ghost}`, ghost: true } : null;
  };
  const present = (["phone", "office", "fax", "email"] as const).map(entry).filter((e) => e !== null);
  let left = present.filter((e) => e.key === "phone" || e.key === "office");
  let right = present.filter((e) => e.key === "fax" || e.key === "email");
  if (left.length === 0) {
    left = right;
    right = [];
  }
  const width = (text: string) => lineWidth(text, C.weight, C.size, C.tracking);
  const leftRoom = right.length ? C.columns[1] - C.columns[0] - C.gutter : BUSINESS_CARD.textRight - C.columns[0];
  const rightRoom = BUSINESS_CARD.textRight - C.columns[1];
  const fits = left.every((e) => width(e.text) <= leftRoom) && right.every((e) => width(e.text) <= rightRoom);
  if (fits) {
    const place = (col: typeof left, x: number) =>
      col.map((e, i) => ({ ...e, x, baseline: C.firstBaseline + i * C.leading }));
    return { lines: [...place(left, C.columns[0]), ...place(right, C.columns[1])], size: C.size, tracking: C.tracking };
  }
  const stacked = [...left, ...right];
  const longest = stacked.reduce((a, e) => (width(e.text) > width(a) ? e.text : a), "");
  const fit = fitTracked(longest, { weight: C.weight, max: C.size, min: C.min, maxWidth: BUSINESS_CARD.textRight - C.columns[0], tracking: C.tracking });
  // Four lines start one line higher so the last one clears the website.
  const first = stacked.length > 3 ? C.firstBaseline - C.leading * 0.75 : C.firstBaseline;
  return {
    lines: stacked.map((e, i) => ({ ...e, x: C.columns[0], baseline: first + i * C.leading })),
    size: fit.size,
    tracking: fit.tracking,
  };
}

const GHOST_FILL = "#a29d90";

/** A dotted rule under a placeholder line, so it reads as an empty slot. */
function placeholderRule(x: number, baseline: number, width: number): string {
  return `<line x1="${n(x)}" y1="${n(baseline + 1.6)}" x2="${n(x + width)}" y2="${n(baseline + 1.6)}" stroke="${GHOST_FILL}" stroke-width="0.4" stroke-dasharray="0.8 0.8"/>`;
}

function cardFront(input: TemplateInput): string {
  const B = BUSINESS_CARD;
  const p = input.person;
  const room = B.textRight - B.name.x;
  const nameSize = fitFontSize(p.name, { weight: B.name.weight, max: B.name.size, min: B.name.min, maxWidth: room });
  const title = p.title.toUpperCase();
  const titleFit = fitTracked(title, { weight: B.title.weight, max: B.title.size, min: B.title.min, maxWidth: room, tracking: B.title.tracking });
  const website = printedWebsite(p.website);
  const siteFit = fitTracked(website, { weight: B.website.weight, max: B.website.size, min: B.website.min, maxWidth: room, tracking: B.website.tracking });
  const contact = layoutContactLines(p, { placeholders: input.options?.placeholders });
  const contactLines = contact.lines.map((line) => {
    const text = svgText(line.text, {
      x: line.x,
      y: line.baseline,
      size: contact.size,
      weight: B.contact.weight,
      fill: line.ghost ? GHOST_FILL : B.maroon,
      tracking: contact.tracking,
      maxWidth: B.textRight - line.x,
    });
    if (!line.ghost) return text;
    return text + placeholderRule(line.x, line.baseline, lineWidth(line.text, B.contact.weight, contact.size, contact.tracking));
  });
  const T = B.tagline;
  return [
    `<rect x="${-B.bleed}" y="${-B.bleed}" width="${B.widthPt + 2 * B.bleed}" height="${B.heightPt + 2 * B.bleed}" fill="${B.front}"/>`,
    artImage(input.art.alhHorizontal, B.frontLogo, "Autumn Lake Healthcare"),
    svgText(p.name, { x: B.name.x, y: B.name.baseline, size: nameSize, weight: B.name.weight, fill: B.maroon, maxWidth: room }),
    svgText(title, { x: B.title.x, y: B.title.baseline, size: titleFit.size, weight: B.title.weight, fill: B.maroon, tracking: titleFit.tracking, maxWidth: room }),
    ...contactLines,
    svgText(website, { x: B.website.x, y: B.website.baseline, size: siteFit.size, weight: B.website.weight, fill: B.orange, tracking: siteFit.tracking, maxWidth: room }),
    // The horizontal tagline art turned to read bottom to top.
    `<g transform="translate(${n(T.x)} ${n(T.y + T.height)}) rotate(-90)">${artImage(input.art.tagline, { x: 0, y: 0, width: T.height, height: T.width }, "Keep good going.")}</g>`,
  ].join("");
}

function cardBack(input: TemplateInput): string {
  const B = BUSINESS_CARD;
  return [
    `<rect x="${-B.bleed}" y="${-B.bleed}" width="${B.widthPt + 2 * B.bleed}" height="${B.heightPt + 2 * B.bleed}" fill="${B.maroon}"/>`,
    artImage(input.art.leaves, { x: -B.bleed, y: -B.bleed, width: B.widthPt + 2 * B.bleed, height: B.heightPt + 2 * B.bleed }, ""),
    svgLogo(input.logo, B.backLogo, "center"),
  ].join("");
}

/** Crop marks at the trim corners, outside the bleed, as InDesign draws them on the example. */
function cropMarks(): string {
  const B = BUSINESS_CARD;
  const { length, offset, width } = B.marks;
  const W = B.widthPt;
  const H = B.heightPt;
  const out = offset + length;
  const d = [
    // Horizontal marks on the top and bottom trim lines.
    `M ${-out} 0 H ${-offset}`,
    `M ${W + offset} 0 H ${W + out}`,
    `M ${-out} ${H} H ${-offset}`,
    `M ${W + offset} ${H} H ${W + out}`,
    // Vertical marks on the left and right trim lines.
    `M 0 ${-out} V ${-offset}`,
    `M ${W} ${-out} V ${-offset}`,
    `M 0 ${H + offset} V ${H + out}`,
    `M ${W} ${H + offset} V ${H + out}`,
  ].join(" ");
  return `<path d="${d}" fill="none" stroke="#000000" stroke-width="${width}"/>`;
}

function cardSide(body: string, side: "front" | "back", marks: boolean, label: string): string {
  const B = BUSINESS_CARD;
  if (!marks) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${B.widthPt} ${B.heightPt}" width="${B.widthPt}pt" height="${B.heightPt}pt" role="img" aria-label="${escapeXml(label)}">${body}</svg>`;
  }
  const m = B.marks.margin;
  const w = B.widthPt + 2 * m;
  const h = B.heightPt + 2 * m;
  const clip = `bc-${side}-bleed`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-m} ${-m} ${w} ${h}" width="${w}pt" height="${h}pt" role="img" aria-label="${escapeXml(label)}"><defs><clipPath id="${clip}"><rect x="${-B.bleed}" y="${-B.bleed}" width="${B.widthPt + 2 * B.bleed}" height="${B.heightPt + 2 * B.bleed}"/></clipPath></defs><rect x="${-m}" y="${-m}" width="${w}" height="${h}" fill="#ffffff"/><g clip-path="url(#${clip})">${body}</g>${cropMarks()}</svg>`;
}

function buildBusinessCard(input: TemplateInput): BuiltTemplate {
  const B = BUSINESS_CARD;
  const marks = input.options?.marks === true;
  const who = input.person.name || "Name";
  const pages: PrintPage[] = [
    { id: "front", label: "Front", svg: cardSide(cardFront(input), "front", marks, `${who} business card, front`) },
    { id: "back", label: "Back", svg: cardSide(cardBack(input), "back", marks, `${who} business card, back`) },
  ];
  if (!marks) return printed(B.widthPt, B.heightPt, pages);
  const m = B.marks.margin;
  return printed(B.widthPt + 2 * m, B.heightPt + 2 * m, pages, { trimInset: m, bleedInset: m - B.bleed });
}

// ---- Envelope ----------------------------------------------------------------------------------

/**
 * From AL_Envelope.pdf: the two #10 fronts (684 × 297 pt, drawn 1:1 on the slide). Sand: orange
 * logo and return address, the tree bottom right. Orange: sand logo and address, "Keep good
 * going." bottom right. Facilities swap in their lockup and address; Corporate keeps the design.
 */
export const ENVELOPE = {
  widthPt: 684,
  heightPt: 297,
  sand: "#f0efe5",
  orange: "#f47734",
  /** The corporate lockup is 176.1 pt wide at (36.4, 36); facility lockups (with the script line) are taller. */
  logo: { x: 36.4, y: 36, maxWidth: 176.1, maxHeight: 52 },
  /** Proxima Nova Regular 7 pt, tracking 145 (1.015 pt), upper case, one line, 19 pt below the logo. */
  address: { x: 36.03, gapBelowLogo: 19, size: 7, min: 5.5, weight: 400, tracking: 1.015, maxWidth: 420 },
  tree: { x: 610.59, y: 232.05, width: 39.425, height: 42.043 },
  tagline: { x: 368.75, y: 241.33, width: 288.75, height: 45.74 },
} as const;

/** The orange envelope recolours every logo to sand; the sand one keeps the usual one-colour orange. */
export function envelopeLogoTint(style: EnvelopeStyle | undefined): string | null {
  return style === "orange" ? ENVELOPE.sand : null;
}

/** `4201 ROUTE 9, HOWELL, NJ 07731`. */
export function envelopeAddress(d: Pick<FacilityPrintDetails, "street" | "city" | "state" | "zip">): string {
  return [d.street ?? "", cityStateZip(d)]
    .filter((part) => part.trim() !== "")
    .join(", ")
    .toUpperCase();
}

function buildEnvelope(input: TemplateInput): BuiltTemplate {
  const E = ENVELOPE;
  const orange = input.options?.envelopeStyle === "orange";
  const ink = orange ? E.sand : E.orange;
  const details = input.facility ?? CORPORATE_DETAILS;
  const address = envelopeAddress(details);
  const logoHeight = input.logo ? placeLogo(input.logo, E.logo).height : E.logo.maxHeight * 0.75;
  const baseline = E.logo.y + logoHeight + E.address.gapBelowLogo;
  const fit = fitTracked(address, { weight: E.address.weight, max: E.address.size, min: E.address.min, maxWidth: E.address.maxWidth, tracking: E.address.tracking });
  const body = [
    `<rect x="0" y="0" width="${E.widthPt}" height="${E.heightPt}" fill="${orange ? E.orange : E.sand}"/>`,
    svgLogo(input.logo, E.logo),
    svgText(address, { x: E.address.x, y: baseline, size: fit.size, weight: E.address.weight, fill: ink, tracking: fit.tracking, maxWidth: E.address.maxWidth }),
    orange ? artImage(input.art.taglineSand, E.tagline, "Keep good going.") : artImage(input.art.envelopeTree, E.tree, ""),
  ].join("");
  const label = `${input.facility?.displayName ?? "Autumn Lake Healthcare"} #10 envelope`;
  return printed(E.widthPt, E.heightPt, [{ id: "page", label: "Envelope", svg: page(E.widthPt, E.heightPt, body, label) }]);
}

// ---- Email signature ---------------------------------------------------------------------------

/** After ALH - Signature Final (1030 × 300 px), drawn at 600 px wide with readable type. */
export const SIGNATURE = {
  widthPx: 600,
  panelPx: 180,
  sand: "#f0efe5",
  orange: "#f47734",
  maroon: "#7c141d",
  logo: { maxWidth: 128, maxHeight: 104 },
  tagline: { width: 82, height: 13 },
  awards: { width: 216, height: 30 },
} as const;

function emailLogoCell(logo: TemplateLogo | null): string {
  const email = logo?.email;
  const src = email ? safeSrc(email.src) : "";
  if (!email || !src) {
    return `<span style="font-size:12px;color:#8a8578;">Logo not found in Branding</span>`;
  }
  const scale = Math.min(1, SIGNATURE.logo.maxWidth / email.width, SIGNATURE.logo.maxHeight / email.height);
  const w = Math.round(email.width * scale);
  const h = Math.round(email.height * scale);
  return `<img src="${escapeXml(src)}" width="${w}" height="${h}" alt="${escapeXml(logo?.alt ?? "Autumn Lake Healthcare")}" style="display:block;margin:0 auto;border:0;outline:none;width:${w}px;height:${h}px;">`;
}

function buildSignature(input: TemplateInput): BuiltTemplate {
  const S = SIGNATURE;
  const font = input.options?.emailFont === "brand" ? EMAIL_BRAND_FONT_STACK : EMAIL_FONT_STACK;
  const fontAttr = escapeXml(font);
  const p = input.person;
  const line = (text: string) =>
    `<tr><td style="font-family:${fontAttr};font-size:11px;line-height:17px;color:${S.maroon};padding:0;">${text}</td></tr>`;
  const contact: string[] = [];
  if (p.phone) contact.push(line(`P: ${escapeXml(p.phone)}`));
  if (p.email) {
    const email = escapeXml(p.email);
    contact.push(line(`E: <a href="mailto:${email}" style="color:${S.maroon};text-decoration:none;">${email}</a>`));
  }
  const tagline = safeSrc(input.art.taglineEmail);
  const awards = input.options?.awards === false ? "" : safeSrc(input.art.awards);
  const rows = [
    `<tr><td style="font-family:${fontAttr};font-size:19px;line-height:24px;font-weight:600;color:${S.orange};padding:0;">${escapeXml(p.name || "Your Name")}</td></tr>`,
    p.title
      ? `<tr><td style="font-family:${fontAttr};font-size:10px;line-height:14px;font-weight:500;letter-spacing:0.2px;text-transform:uppercase;color:${S.maroon};padding:4px 0 0 0;">${escapeXml(p.title.toUpperCase())}</td></tr>`
      : "",
    contact.length ? `<tr><td style="padding:9px 0 0 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${contact.join("")}</table></td></tr>` : "",
    tagline
      ? `<tr><td style="padding:10px 0 0 0;"><img src="${escapeXml(tagline)}" width="${S.tagline.width}" height="${S.tagline.height}" alt="Keep good going." style="display:block;border:0;outline:none;width:${S.tagline.width}px;height:${S.tagline.height}px;"></td></tr>`
      : "",
    awards
      ? `<tr><td style="padding:12px 0 0 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr><td style="border-top:1px solid ${S.orange};font-size:0;line-height:0;height:1px;">&nbsp;</td></tr></table></td></tr><tr><td style="padding:12px 0 0 0;"><img src="${escapeXml(awards)}" width="${S.awards.width}" height="${S.awards.height}" alt="Best Nursing Homes, U.S. News &amp; World Report. Great Place to Work Certified. Proud partners of the Baltimore Ravens and Orioles." style="display:block;border:0;outline:none;width:${S.awards.width}px;height:${S.awards.height}px;"></td></tr>`
      : "",
  ].join("");
  const html = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${S.widthPx}" style="border-collapse:collapse;width:${S.widthPx}px;background:#ffffff;"><tr><td width="${S.panelPx}" valign="middle" align="center" style="width:${S.panelPx}px;background:${S.sand};padding:24px 16px;text-align:center;vertical-align:middle;">${emailLogoCell(input.logo)}</td><td valign="top" style="padding:22px 24px 20px 26px;vertical-align:top;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${rows}</table></td></tr></table>`;
  return { kind: "email", widthPx: S.widthPx, html };
}

// ---- Entry points ------------------------------------------------------------------------------

export function buildTemplate(input: TemplateInput): BuiltTemplate {
  if (input.item === "letterhead") return buildLetterhead(input);
  if (input.item === "name-tag") return buildNameTag(input);
  if (input.item === "business-card") return buildBusinessCard(input);
  if (input.item === "envelope") return buildEnvelope(input);
  return buildSignature(input);
}

/** Only the pages listed, in that order (a PNG of one card side). Email templates come back as they are. */
export function pickPages(built: BuiltTemplate, ids: readonly PrintPageId[]): BuiltTemplate {
  if (built.kind !== "print") return built;
  const pages = ids.map((id) => built.pages.find((p) => p.id === id)).filter((p): p is PrintPage => Boolean(p));
  return printed(built.widthPt, built.heightPt, pages, built.boxes);
}

/** A whole document for headless Chromium: page size from the template, one PDF page per print page, fonts inlined by the caller. */
export function templateDocument(built: BuiltTemplate, fontCss: string): string {
  const pageCss =
    built.kind === "print"
      ? `@page{size:${built.widthPt}pt ${built.heightPt}pt;margin:0}html,body{margin:0;padding:0;background:#ffffff}.sheet{width:${built.widthPt}pt;height:${built.heightPt}pt;overflow:hidden;break-after:page}.sheet:last-child{break-after:auto}.sheet>svg{display:block;width:${built.widthPt}pt;height:${built.heightPt}pt}`
      : `html,body{margin:0;padding:0;background:#ffffff}#sheet{display:inline-block;width:${built.widthPx}px}`;
  const body =
    built.kind === "print"
      ? built.pages.map((p, i) => `<div class="sheet"${i === 0 ? ' id="sheet"' : ""}>${p.svg}</div>`).join("")
      : `<div id="sheet">${built.html}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Brand template</title><style>${fontCss}\n${pageCss}</style></head><body>${body}</body></html>`;
}

/** What Outlook and Gmail receive when the signature is copied: the table alone, inside a body. */
export function signatureClipboardHtml(built: BuiltTemplate): string {
  if (built.kind !== "email") return "";
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${built.html}</body></html>`;
}

/** Plain-text fallback for the clipboard. */
export function signaturePlainText(person: PersonFields, place: string): string {
  return [person.name, person.title, place, person.phone ? `P: ${person.phone}` : "", person.email ? `E: ${person.email}` : "", "Keep good going."]
    .filter(Boolean)
    .join("\n");
}
