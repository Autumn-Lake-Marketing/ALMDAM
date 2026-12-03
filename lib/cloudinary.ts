/** Cloudinary delivery transforms. Files stay on Cloudinary; the app only embeds. */

/**
 * Insert `transform` after `/upload/`. A delivery signature already on the URL is dropped,
 * because it no longer matches (Cloudinary is retired; nothing signs these strings any more).
 */
export function cloudinaryTransform(url: string, transform: string): string {
  return url.replace(/\/upload\/(?:s--[A-Za-z0-9_-]{8,32}--\/)?/, `/upload/${transform}/`);
}

/** Named transforms registered in Cloudinary (see lib/cloudinary-named.ts). */
export const NAMED_GRID = "almdam_grid";
export const NAMED_DETAIL = "almdam_detail";

/** Definitions must match eager upload + delivery. No DB columns. */
export const NAMED_TRANSFORM_DEFS: Record<string, string> = {
  [NAMED_GRID]: "c_fill,w_400,h_300,f_auto,q_auto:good",
  [NAMED_DETAIL]: "c_limit,w_1600,f_auto,q_auto:good",
};

/** Library / review / list thumbs — ~w_400 sharp. */
export const CLOUDINARY_GRID = `t_${NAMED_GRID}`;
/**
 * The same crop at twice the size, for tiles the thumbnail slider made large (Nov 12 speed list,
 * item 4). Made on first use, not eagerly: most people keep the default size, where 400 is enough.
 */
export const CLOUDINARY_GRID_LARGE = "c_fill,w_800,h_600,f_auto,q_auto:good";
/** Core kit covers — fit inside the box (CSS contain); do not crop logos. */
export const CLOUDINARY_CORE_THUMB = "c_fit,w_400,h_300,f_auto,q_auto:good";
/** Asset detail preview — 1600 long edge. */
export const CLOUDINARY_DETAIL = `t_${NAMED_DETAIL}`;
/** Fullscreen — on-demand from master; CDN caches. Not eager. */
export const CLOUDINARY_FULL = "c_limit,w_2560,f_auto,q_auto:good";
/** Review lightbox, in a modern format like the file page's preview (Nov 12 speed list, item 17). */
export const CLOUDINARY_REVIEW = "c_limit,w_1200,f_auto,q_auto:good";

/** Print / non-image sources cannot paint in a browser <img> without a raster format. */
export function needsBrowserRaster(mime: string, filename?: string): boolean {
  const name = (filename ?? "").toLowerCase();
  if (/\.(ai|pdf|eps|ps)$/i.test(name)) return true;
  const m = mime.toLowerCase();
  if (m.startsWith("video/")) return false;
  if (m.startsWith("image/")) return false;
  return true;
}

/**
 * Where a transform's `f_auto` comes from. Cloudinary applies `f_auto` written in the URL, but not
 * `f_auto` stored inside a named transform (`t_almdam_grid`, `t_almdam_detail`): format selection
 * happens per request, so through a named transform Cloudinary answers in the URL's own extension.
 * For a PDF that is the PDF itself, which an `<img>` cannot show (the Library and file-page
 * previews of PDF, Illustrator, and EPS files from Nov 12 to Nov 15, 2026; parity run ed650a52).
 */
function autoFormatSource(transform: string): "inline" | "named" | null {
  let named = false;
  for (const part of transform.split("/")) {
    if (part.split(",").includes("f_auto")) return "inline";
    const name = /^t_(.+)$/.exec(part);
    if (name && (NAMED_TRANSFORM_DEFS[name[1]] ?? "").split(",").includes("f_auto")) named = true;
  }
  return named ? "named" : null;
}

function isSvg(mime: string, filename?: string): boolean {
  return mime.toLowerCase() === "image/svg+xml" || /\.svg$/i.test(filename ?? "");
}

/**
 * The size `transform` of `url`, in a format a browser can draw. Files a browser cannot paint
 * (PDF, Illustrator, EPS) get a picture format: when the only `f_auto` is inside a named
 * transform, `/f_auto` is written after it (`t_almdam_grid/f_auto`), so Cloudinary picks WebP or
 * AVIF per request with clear areas kept, as the engine does; with no `f_auto` at all, `/f_png`.
 * SVGs get the same `/f_auto` after a named transform, so Cloudinary draws the tile instead of
 * sending the SVG back uncropped. Pictures (JPEG, PNG, WebP, GIF, …) are unchanged.
 */
export function derivativeUrl(url: string, mime: string, transform: string, filename?: string): string {
  const source = autoFormatSource(transform);
  let tx = transform;
  if (needsBrowserRaster(mime, filename)) {
    if (source === "named") tx = `${transform}/f_auto`;
    else if (source === null) tx = `${transform}/f_png`;
  } else if (isSvg(mime, filename) && source === "named") {
    tx = `${transform}/f_auto`;
  }
  const out = cloudinaryTransform(url, tx);
  if (mime.startsWith("video/")) return out.replace(/\.[a-z0-9]+$/i, ".jpg");
  return out;
}

/**
 * Corporate Icon · Light PNG, already stored in Cloudinary.
 * Slashes become colons in the overlay: `l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21`.
 */
export const WATERMARK_TREE_PUBLIC_ID = "asset-library/corporate/a22b1bb3-6429-433f-918b-201ca6d46f21";

/** Longest edge of a restricted preview. Quality stays low so the file is not a usable original. */
export const PROTECTED_PREVIEW_MAX = 1200;

/** Overlay token. Slashes in a public id become colons inside `l_`. */
export function watermarkOverlayId(publicId = WATERMARK_TREE_PUBLIC_ID): string {
  return publicId.replace(/\//g, ":");
}

/**
 * Small, stable shift of the tile so two files do not share an identical pattern.
 * x/y are pixels; width is a relative Cloudinary width (12, 14, or 16 percent; bigger trees since
 * Oct 27, 2026, item 9). On a tiled overlay x/y never move the tiles; they only decide whether
 * the picture grows, where the first tile (centred, moved by x/y) reaches past it (Nov 17, 2026;
 * lib/image-text-layout.ts tileGrowth), on Cloudinary and in the engine alike.
 */
export function tileJitter(seed: string): { x: number; y: number; widthHundredths: number } {
  let hash = 2166136261;
  const text = seed || "almdam";
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const mixed = hash >>> 0;
  const widths = [12, 14, 16] as const;
  return {
    x: mixed % 41,
    y: (mixed >>> 8) % 41,
    widthHundredths: widths[(mixed >>> 16) % widths.length],
  };
}

/**
 * The protected watermark (restricted, expired, and guest previews, and the share links' tiled
 * style), made stronger on Oct 27, 2026 (item 9) so a preview is clearly not a usable picture:
 * - the tree, tilted and tiled, now a mid grey at 60 % (was white at 22 %), so the trees show
 *   on bright photos as well as dark ones;
 * - "Autumn Lake", repeated diagonally across the whole picture in three shades from near black
 *   to light grey, each tiled at its own size so the rows interleave instead of stacking.
 * Every layer is tiled (`fl_tiled`), so the mark covers the whole picture; a layer grows the
 * picture only where its first tile, moved by its offset, reaches past it (a tiny PDF page or a
 * wide banner; lib/image-text-layout.ts tileGrowth). Every token is one the in-house engine draws
 * (lib/image-ops.ts), so R2-only files get the same mark.
 */
export const WATERMARK_TREE_COLOR = "9ca3af";
export const WATERMARK_TREE_OPACITY = 60;
export const WATERMARK_TEXT = "Autumn Lake";
/** Darkest to lightest. Sizes are pixels of the (capped) preview. */
export const WATERMARK_TEXT_SHADES: readonly { size: number; color: string; opacity: number }[] = Object.freeze([
  { size: 64, color: "111111", opacity: 45 },
  { size: 46, color: "57534e", opacity: 50 },
  { size: 34, color: "d6d3d1", opacity: 65 },
]);

/** One Cloudinary path component: the grey tree, tilted and tiled. */
export function tiledLogoLayer(seed?: string | null): string {
  const jitter = tileJitter(seed ?? "");
  const width = `w_0.${String(jitter.widthHundredths).padStart(2, "0")}`;
  return `l_${watermarkOverlayId()},e_colorize:100,co_rgb:${WATERMARK_TREE_COLOR},fl_relative,${width},o_${WATERMARK_TREE_OPACITY},a_-30,x_${jitter.x},y_${jitter.y},fl_tiled`;
}

/** "Autumn Lake" tiled diagonally, one path component per shade (dark to light). */
export function tiledTextLayers(): string[] {
  const text = encodeURIComponent(WATERMARK_TEXT);
  return WATERMARK_TEXT_SHADES.map(
    (shade) => `l_text:Arial_${shade.size}_bold:${text},co_rgb:${shade.color},o_${shade.opacity},a_-30,fl_tiled`,
  );
}

/** The whole protected mark: the tree, then the words in each shade. Path components joined by "/". */
export function protectedMarkChain(seed?: string | null): string {
  return [tiledLogoLayer(seed), ...tiledTextLayers()].join("/");
}

/**
 * Restricted / expired preview chain. The server signs it before it reaches a browser
 * (lib/media-server.ts), so once strict transformations are on, an edited path is refused.
 * Non-Cloudinary URLs become empty so the original is not sent through.
 */
export function protectedPreviewUrl(
  url: string,
  mime: string,
  /** `page`: which PDF page (Oct 27, 2026, item 10: every page of a PDF can be shown); 1 by default. */
  options?: { assetId?: string | null; page?: number },
): string {
  if (!url.includes("/upload/")) return "";
  const layer = protectedMarkChain(options?.assetId);
  const cap = `c_limit,w_${PROTECTED_PREVIEW_MAX},q_auto:low`;
  const lower = mime.toLowerCase();
  if (lower.startsWith("video/")) {
    return cloudinaryTransform(url, `so_0,f_jpg,${cap}/${layer}`).replace(/\.[a-z0-9]+$/i, ".jpg");
  }
  if (lower === "application/pdf" || /\.pdf($|\?)/i.test(url)) {
    const page = Math.max(1, Math.floor(options?.page ?? 1));
    return cloudinaryTransform(url, `pg_${page},${cap},f_jpg/${layer}`).replace(/\.[a-z0-9]+$/i, ".jpg");
  }
  if (lower === "image/svg+xml") {
    return cloudinaryTransform(url, `${cap},f_png/${layer}`).replace(/\.[a-z0-9]+$/i, ".png");
  }
  return cloudinaryTransform(url, `${cap}/${layer}`);
}
