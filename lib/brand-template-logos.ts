import "server-only";
import {
  cloudinaryLogoFailure,
  LOGO_LOAD_PROBLEM,
  logoPngUrl,
  logoRasterChain,
  type LogoRasterOptions,
} from "./brand-template-logo-url";
import { mediaDelivery, type MediaDelivery, type MediaRef } from "./media-delivery";
import { fetchMedia } from "./media-fetch";
import { getCoreBrand } from "./core-kits";
import { pngContentBox, type PngContentBox } from "./png-recolor";
import { svgAspect, tintSvg } from "./svg-tint";
import { CORPORATE_ART, CORPORATE_STACKED_FALLBACK, publicFileDataUri, publicFileText } from "./brand-template-assets";
import { envelopeLogoTint, type TemplateLogo } from "./brand-template-html";
import {
  logoChoiceLabel,
  logoFormat,
  logoNeedsTint,
  rankTemplateLogos,
  type LogoCandidate,
  type TemplateItem,
} from "./brand-template-rules";

/**
 * Branding kit logos for brand templates. Only approved, unexpired kit files are used (getCoreBrand
 * runs the release and expiry checks first). SVG is preferred and stays vector in the PDF; PNG is
 * the fallback. Files are trimmed to their ink, and one-colour templates recolour to the template
 * orange. Email signatures get a hosted, trimmed PNG instead, because mail apps cannot show data:
 * images. The PNG derivative is resized and forced to 8-bit before it is trimmed, then signed
 * only after the `.png` extension is on the URL.
 */

export type LogoSource = { corporate: true } | { corporate: false; kitId: string | null };

export type LogoChoice = { id: string; label: string };

export type LoadedLogo = {
  logo: TemplateLogo | null;
  choices: LogoChoice[];
  chosenId: string | null;
  /** Why there is no logo, in plain words. */
  problem: string | null;
};

/** Hex used when a one-colour template recolours a logo, per item (from the designer PDFs). */
const TINT: Record<TemplateItem["id"], string> = {
  letterhead: "#f36329",
  "name-tag": "#f25d22",
  "email-signature": "#f47734",
  "business-card": "#f36329",
  envelope: "#f47734",
};

const SVG_MAX_BYTES = 3 * 1024 * 1024;
const PNG_MAX_BYTES = 12 * 1024 * 1024;
/**
 * Longest edge Cloudinary resizes to before `e_trim`. Core print PNGs are often 8000 × 4500
 * (36 MP), over Cloudinary's 25 MP limit for effects. A 3000 px canvas keeps a logo that fills
 * half of it near 400 ppi on the letterhead.
 */
const PRINT_EDGE = 3000;
/** Enough to measure an SVG's inked box; the SVG itself stays vector. */
const MEASURE_EDGE = 1600;
const EMAIL_EDGE = 800;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 64;

type LogoHttpError = Error & { status?: number; cldError?: string | null };

export type Candidate = LogoCandidate & { cloudinary_url: string };

const cache = new Map<string, { at: number; value: TemplateLogo }>();

function cached(key: string): TemplateLogo | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function remember(key: string, value: TemplateLogo): void {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

function failureFields(error: unknown): { status: number | null; cldError: string | null; message: string } {
  const http = error instanceof Error ? (error as LogoHttpError) : null;
  const status = http && typeof http.status === "number" ? http.status : null;
  const cld = http?.cldError;
  const cldError = typeof cld === "string" || cld === null ? cld : null;
  return { status, cldError, message: error instanceof Error ? error.message : "unknown" };
}

/** Cloudinary, or the image engine when the logo's original is in R2 (lib/media-delivery.ts). */
async function fetchCapped(media: MediaDelivery, url: string, ref: MediaRef, cap: number): Promise<Buffer> {
  const res = await fetchMedia(media, url, ref, { cache: "no-store" });
  if (!res.ok) {
    const failure = cloudinaryLogoFailure(res.status, res.headers.get("x-cld-error"));
    const error = new Error("Logo fetch failed.") as LogoHttpError;
    error.status = failure.status;
    error.cldError = failure.cldError;
    throw error;
  }
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > cap) throw new Error("Logo file is too large.");
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > cap) throw new Error("Logo file is too large.");
  return body;
}

function rasterOptions(edge: number, tint: string | null, scaleHeight: number | null, trim: boolean): LogoRasterOptions {
  return { edge, tint: tint ? hexForCloudinary(tint) : null, scaleHeight, trim };
}

/** Trimmed derivative when Cloudinary allows it, otherwise the same chain without `e_trim`. */
async function fetchRaster(
  media: MediaDelivery,
  ref: MediaRef,
  originalUrl: string,
  edge: number,
  tint: string | null,
  scaleHeight: number | null,
  assetId: string,
): Promise<{ body: Buffer; trim: boolean }> {
  const trimmed = logoPngUrl(originalUrl, logoRasterChain(rasterOptions(edge, tint, scaleHeight, true)));
  if (!trimmed) throw new Error("Logo fetch failed.");
  try {
    return { body: await fetchCapped(media, trimmed, ref, PNG_MAX_BYTES), trim: true };
  } catch (error) {
    const failure = failureFields(error);
    console.error("brand template: trimmed logo fetch failed", assetId, failure);
    // Only a refused transformation (400) or a Cloudinary outage is worth a second try.
    if (failure.status == null || (failure.status !== 400 && failure.status < 500)) throw error;
    const plain = logoPngUrl(originalUrl, logoRasterChain(rasterOptions(edge, tint, scaleHeight, false)));
    if (!plain) throw error;
    return { body: await fetchCapped(media, plain, ref, PNG_MAX_BYTES), trim: false };
  }
}

/**
 * The logo chains the brand templates read for one Core file, so the warm-up (lib/media-warm-run.ts)
 * makes those exact keys: for a PNG or JPEG, the trimmed print logo untinted, in every template
 * tint, and in the orange envelope's sand; the email probe for every type; for an SVG, also the
 * measuring copy. The email logo's own size
 * depends on what the probe measures, so it is made the first time a signature is built.
 */
export function brandTemplateWarmChains(mime: string, filename: string): string[] {
  const svg = mime.toLowerCase() === "image/svg+xml" || /\.svg$/i.test(filename);
  // The signature reads the trimmed email probe for every file type, SVG included.
  const emailProbe = logoRasterChain(rasterOptions(EMAIL_EDGE, null, null, true));
  if (svg) return [logoRasterChain(rasterOptions(MEASURE_EDGE, null, null, false)), emailProbe];
  // Untinted, every item's template tint, and the orange envelope's sand.
  const tints = [...new Set<string | null>([null, ...Object.values(TINT), envelopeLogoTint("orange")])];
  return [...tints.map((tint) => logoRasterChain(rasterOptions(PRINT_EDGE, tint, null, true))), emailProbe];
}

function hexForCloudinary(hex: string): string {
  return hex.replace(/^#/, "").toLowerCase();
}

/**
 * The probe's chain (trimmed or not), cropped to the ink the probe measured, then scaled.
 * The crop is skipped when the probe is all ink, so the common case stays one trim.
 */
function emailChain(probe: PngContentBox, scaleHeight: number, trim: boolean): string {
  const whole = probe.x === 0 && probe.y === 0 && probe.boxWidth === probe.width && probe.boxHeight === probe.height;
  return logoRasterChain({
    ...rasterOptions(EMAIL_EDGE, null, scaleHeight, trim),
    crop: whole ? null : { x: probe.x, y: probe.y, width: probe.boxWidth, height: probe.boxHeight },
  });
}

/** Print logo: vector SVG (tinted when needed) with its inked box measured from a PNG copy. */
function refOf(c: Candidate): MediaRef {
  return { assetId: c.id, mime: c.mime_type };
}

async function loadSvgLogo(media: MediaDelivery, c: Candidate, tint: string | null, alt: string): Promise<TemplateLogo> {
  let svg = (await fetchCapped(media, c.cloudinary_url, refOf(c), SVG_MAX_BYTES)).toString("utf8");
  if (!/<svg\b/i.test(svg)) throw new Error("Not an SVG.");
  if (tint) svg = tintSvg(svg, tint);
  const aspect = svgAspect(svg) ?? 1;
  const width = 1000 * aspect;
  const height = 1000;
  let crop: TemplateLogo["crop"] = null;
  try {
    const measured = logoPngUrl(c.cloudinary_url, logoRasterChain(rasterOptions(MEASURE_EDGE, null, null, false)));
    if (!measured) throw new Error("Logo fetch failed.");
    const box = pngContentBox(await fetchCapped(media, measured, refOf(c), PNG_MAX_BYTES));
    if (box) {
      crop = {
        x: (box.x / box.width) * width,
        y: (box.y / box.height) * height,
        width: (box.boxWidth / box.width) * width,
        height: (box.boxHeight / box.height) * height,
      };
    }
  } catch (error) {
    console.error("brand template: logo measurement failed", c.id, failureFields(error));
    crop = null;
  }
  return { src: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`, width, height, crop, alt };
}

/** Print logo from a PNG or JPEG: Cloudinary trims (and recolours) a reduced 8-bit copy. */
async function loadRasterLogo(media: MediaDelivery, c: Candidate, tint: string | null, alt: string): Promise<TemplateLogo> {
  const { body } = await fetchRaster(media, refOf(c), c.cloudinary_url, PRINT_EDGE, tint, null, c.id);
  const box = pngContentBox(body);
  if (!box) throw new Error("The logo file is empty.");
  return {
    src: `data:image/png;base64,${body.toString("base64")}`,
    width: box.width,
    height: box.height,
    crop: { x: box.x, y: box.y, width: box.boxWidth, height: box.boxHeight },
    alt,
  };
}

/** Email logo: a hosted PNG, trimmed, at twice the size it shows in the signature. */
async function loadEmailLogo(media: MediaDelivery, c: Candidate, alt: string, inline: boolean): Promise<TemplateLogo> {
  const probeFetch = await fetchRaster(media, refOf(c), c.cloudinary_url, EMAIL_EDGE, null, null, c.id);
  const probe = pngContentBox(probeFetch.body);
  if (!probe) throw new Error("The logo file is empty.");
  const aspect = probe.boxWidth / probe.boxHeight;
  const display =
    aspect >= 128 / 104
      ? { width: 128, height: Math.round(128 / aspect) }
      : { width: Math.round(104 * aspect), height: 104 };
  const delivery = logoPngUrl(c.cloudinary_url, emailChain(probe, display.height * 2, probeFetch.trim));
  if (!delivery) throw new Error("Logo fetch failed.");
  // Pasted into mail apps, so it never expires: a signed Cloudinary URL, or an absolute engine
  // link that keeps working while the file stays approved (lib/media-access.ts).
  const hosted = media.url(delivery, refOf(c), { audience: { kind: "public" }, absolute: true });
  const src = inline
    ? `data:image/png;base64,${(await fetchCapped(media, delivery, refOf(c), PNG_MAX_BYTES)).toString("base64")}`
    : hosted;
  return { src, width: display.width, height: display.height, crop: null, alt, email: { src, ...display } };
}

/**
 * One kit file as the logo for `item`, uncached. Throws when Cloudinary refuses it; the
 * failure carries Cloudinary's status and `x-cld-error` for the log.
 */
export async function loadLogoFile(
  c: Candidate,
  item: TemplateItem,
  opts: { alt: string; inline: boolean; media?: MediaDelivery; tint?: string | null },
): Promise<TemplateLogo> {
  const media = opts.media ?? (await mediaDelivery({ assetIds: [c.id] }));
  if (item.id === "email-signature") return loadEmailLogo(media, c, opts.alt, opts.inline);
  const tint = opts.tint ?? (logoNeedsTint(c, item.logo) ? TINT[item.id] : null);
  return logoFormat(c) === "svg" ? loadSvgLogo(media, c, tint, opts.alt) : loadRasterLogo(media, c, tint, opts.alt);
}

/** The designer's Corporate mark for this item, recoloured. Small vector, so it is inlined in previews too. */
function corporateArtLogo(item: TemplateItem, tint: string, alt: string): TemplateLogo | null {
  const art = item.logo.corporateArt ? CORPORATE_ART[item.logo.corporateArt] : null;
  if (!art) return null;
  const svg = tintSvg(publicFileText(art.path), tint);
  return {
    src: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`,
    width: art.width,
    height: art.height,
    crop: null,
    alt,
  };
}

/** The shipped corporate stacked mark, when Core has no usable Corporate file. */
function corporateEmailFallback(inline: boolean): TemplateLogo {
  const src = inline ? publicFileDataUri(CORPORATE_STACKED_FALLBACK.path, "image/png") : CORPORATE_STACKED_FALLBACK.url;
  const display = { width: 120, height: 92 };
  return { src, ...display, crop: null, alt: "Autumn Lake Healthcare", email: { src, ...display } };
}

async function candidatesFor(source: LogoSource): Promise<Candidate[]> {
  if (!source.corporate && !source.kitId) return [];
  const kits = await getCoreBrand(source.corporate ? "corporate" : (source.kitId as string));
  if (!kits) return [];
  return kits.flatMap((kit) =>
    kit.variants
      .filter((v) => v.status === "approved" && !v.expired_at)
      .map((v) => ({
        id: v.id,
        filename: v.filename,
        mime_type: v.mime_type,
        label: v.label,
        layout: v.layout,
        position: v.position,
        kitName: kit.name,
        cloudinary_url: v.cloudinary_url,
      })),
  );
}

/**
 * The logo a template uses: `variantId` when it is one of the usable files, else the best match.
 * `mode` is `preview` for the page (email logos stay hosted) or `render` for downloads (everything inlined).
 */
export async function loadTemplateLogo(
  source: LogoSource,
  item: TemplateItem,
  opts: {
    variantId?: string | null;
    alt: string;
    mode: "preview" | "render";
    /** Recolour every file to this (the orange envelope's sand logo), not only files that are not one-colour. */
    tint?: string | null;
  },
): Promise<LoadedLogo> {
  if (source.corporate && item.logo.corporateArt) {
    const logo = corporateArtLogo(item, opts.tint ?? TINT[item.id], opts.alt);
    if (logo) return { logo, choices: [], chosenId: null, problem: null };
  }
  const ranked = rankTemplateLogos(await candidatesFor(source), item.logo);
  const choices = ranked.map((c) => ({ id: c.id, label: logoChoiceLabel(c) }));
  const chosen = (opts.variantId ? ranked.find((c) => c.id === opts.variantId) : null) ?? ranked[0] ?? null;
  const email = item.id === "email-signature";
  const inline = opts.mode === "render";

  if (!chosen) {
    if (email && source.corporate) {
      return { logo: corporateEmailFallback(inline), choices, chosenId: null, problem: null };
    }
    const problem = source.corporate || (source as { kitId: string | null }).kitId
      ? "No approved logo file was found in this Branding kit."
      : "This facility is not linked to a Branding kit yet. An admin can link it under Admin → Facility details.";
    return { logo: null, choices, chosenId: null, problem };
  }

  const tint = opts.tint ?? (logoNeedsTint(chosen, item.logo) ? TINT[item.id] : null);
  const media = await mediaDelivery({ assetIds: [chosen.id] });
  // The backend is in the key: a hosted email logo is a Cloudinary or an engine URL.
  const key = [chosen.id, item.id, email ? (inline ? "email-inline" : "email") : "print", tint ?? "", media.backend].join(":");
  const hit = cached(key);
  if (hit) return { logo: { ...hit, alt: opts.alt }, choices, chosenId: chosen.id, problem: null };

  try {
    const logo = await loadLogoFile(chosen, item, { alt: opts.alt, inline, media, tint });
    remember(key, logo);
    return { logo, choices, chosenId: chosen.id, problem: null };
  } catch (error) {
    console.error("brand template: logo load failed", chosen.id, failureFields(error));
    return { logo: null, choices, chosenId: chosen.id, problem: LOGO_LOAD_PROBLEM };
  }
}
