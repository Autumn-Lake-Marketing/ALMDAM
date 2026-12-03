import "server-only";
import { createHash } from "node:crypto";
import { cloudinaryTransform } from "./cloudinary";
import {
  boxForSize,
  cloudinaryDownloadTransform,
  downloadFilename,
  isSvgMime,
  logoLimitFromPreset,
  type DownloadFormat,
  type DownloadSize,
} from "./core-download";
import { getActivePresetBySlug } from "./download-presets-db";
import { isMissingRelation } from "./pg-errors";
import { isPdfFile } from "./core-cover";
import { pickMonoMaster } from "./core-recolor";
import {
  enforceCoreKitRestrictions,
  getCoreKit,
  getCoreKitDetail,
  type CoreKitDetail,
  type CoreVariant,
} from "./core-kits";
import { isCoreVariantDownloadable } from "./core-variant-rules";
import type { AppRole } from "./auth-rules";
import { pngHasImageData, recolorPng } from "./png-recolor";
import { brandSwatchByHex, sizeSvg, svgAspect, tintSvg } from "./svg-tint";
import { zipBuffers } from "./zip";
import { FileDeletedError, writeWhileLive } from "./live-write";
import { mediaDelivery, type MediaDelivery, type MediaRef } from "./media-delivery";
import { fetchMedia } from "./media-fetch";
import { parseCloudinaryChain, type DerivedStore } from "./image-ops";
import { intakeState } from "./original-intake";
import { deleteDerivedPrefix, getTintObject, putOriginalObject } from "./r2";
import { tintDerivedPrefix } from "./rejected-purge-db";
import { tintKey } from "./r2-plan";
import { CORE_PALETTE_TRANSFORM } from "./media-warm-rules";

export type DownloadVariant =
  | { type: "uploaded"; assetId: string }
  | { type: "swatch"; hex: string };

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "DownloadError";
  }
}

export function parseDownloadVariant(raw: string | null): DownloadVariant | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (v.startsWith("swatch:")) {
    const hex = v.slice("swatch:".length);
    return brandSwatchByHex(hex) ? { type: "swatch", hex: brandSwatchByHex(hex)!.hex } : null;
  }
  const id = v.startsWith("uploaded:") ? v.slice("uploaded:".length) : v;
  return { type: "uploaded", assetId: id };
}

/** A kit file (or a size of it) from the image engine. */
async function fetchBytes(
  media: MediaDelivery,
  url: string,
  ref: MediaRef | null,
): Promise<{ body: Buffer; contentType: string | null }> {
  const res = await fetchMedia(media, url, ref ?? { assetId: null, mime: "" });
  // 404: the file is gone (deleted, or deleted while this copy was being made).
  if (res.status === 404) throw new DownloadError("That file is not available to download.", 404);
  if (!res.ok) throw new DownloadError("Could not fetch file.", 502);
  return {
    body: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get("content-type"),
  };
}

async function fetchText(media: MediaDelivery, url: string, ref: MediaRef | null): Promise<string> {
  const { body } = await fetchBytes(media, url, ref);
  return body.toString("utf8");
}

function refOf(variant: CoreVariant): MediaRef {
  return { assetId: variant.id, mime: variant.mime_type };
}

/**
 * A recoloured swatch is drawn by the image engine from bytes made here (tinted SVG text, or a
 * recoloured PNG). Each size is kept in R2 by a hash of those bytes.
 */
/**
 * `owner` is the file the bytes were made from; `kept` says the bytes are stored under
 * `tints/<owner>/`. Sizes are kept in R2 only from kept bytes: a delete finds them by hashing the
 * stored tint, so a size made from bytes that were never stored could never be found again.
 */
type LocalRaster = { bytes: Buffer; mime: string; owner: string; kept: boolean; /** The tint's key when kept. */ key?: string };

/** For sizes of a tint that is not kept: made each time, never stored. */
const NOT_STORED: DerivedStore = { get: async () => null, exists: async () => false, put: async () => undefined };

async function localRasterSize(raster: LocalRaster, transform: string, format: "png" | "jpeg"): Promise<Buffer> {
  const job = parseCloudinaryChain(transform, { mime: raster.mime, extension: format === "jpeg" ? "jpg" : "png" });
  if (!job) throw new DownloadError("That size is not available for logos.");
  const { derivedFromBytes } = await import("./media-engine-server");
  // A kept tint's size is stored only while exactly these bytes are still the stored tint (checked
  // under the delete guard): a delete that removed the tint and then failed must not leave a size
  // it can no longer find.
  const stillKept = raster.kept && raster.key ? () => tintStillStored(raster.key as string, raster.bytes) : undefined;
  return (await derivedFromBytes(raster.bytes, raster.mime, job, raster.kept ? null : NOT_STORED, raster.owner, stillKept)).bytes;
}

async function tintStillStored(key: string, bytes: Buffer): Promise<boolean> {
  const stored = await getTintObject(key);
  return Boolean(stored && stored.equals(bytes));
}

function masterSvg(kit: CoreKitDetail): CoreVariant | null {
  if (!kit.master_svg_asset_id) return null;
  return kit.variants.find((v) => v.id === kit.master_svg_asset_id) ?? null;
}

/** Ties a tint to one stored version of its master (public ids are unique per version). */
function sourceTag(master: CoreVariant): string {
  return createHash("sha256").update(`${master.id}:${master.cloudinary_public_id}`).digest("hex").slice(0, 16);
}

/**
 * The recoloured source of a Core swatch (tinted SVG text, or a recoloured mono PNG). With R2
 * originals on it is kept in R2 (`tints/<master id>/...`, deleted with the master, with the sizes
 * made from it) and read back from there next time.
 */
async function tintSource(
  master: CoreVariant,
  hex: string,
  ext: "svg" | "png",
  make: () => Promise<Buffer>,
): Promise<{ bytes: Buffer; kept: boolean; key?: string }> {
  const state = await intakeState();
  if (!state.r2Originals) return { bytes: await make(), kept: false };
  const key = tintKey(master.id, sourceTag(master), hex, ext);
  // A read error is an error, not "missing" (a missing tint answers null).
  const kept = await getTintObject(key);
  // A PNG tint kept before the palette fix has no picture in it: make it again (overwrites the key).
  if (kept && (ext === "svg" || pngHasImageData(kept))) return { bytes: kept, kept: true, key };
  const bytes = await make();
  // Sizes are made only from tint bytes that are stored, so a later delete (which hashes the
  // stored bytes) finds every size. A broken PNG kept before the palette fix is replaced, and the
  // sizes made from it are deleted first. A failed write fails this download (nothing is sized).
  if (kept) await deleteDerivedPrefix(tintDerivedPrefix(key, kept));
  // Kept only while the master is not deleted (its delete sweeps `tints/<master id>/`).
  await writeWhileLive([master.id], () =>
    putOriginalObject(key, bytes, ext === "svg" ? "image/svg+xml" : "image/png", undefined, { replaceTint: Boolean(kept) }),
  );
  // Size what is stored: when another request wrote the key first (a 412 the write ignores),
  // its bytes are the ones a later delete hashes.
  const stored = await getTintObject(key);
  if (!stored) throw new DownloadError("Could not keep the recoloured file. Try again.", 503);
  return { bytes: stored, kept: true, key };
}

/** The mono file as an 8-bit palette PNG, recoloured to `hex` (bytes only, nothing stored). */
async function recoloredMonoPng(media: MediaDelivery, master: CoreVariant, hex: string): Promise<Buffer> {
  const png8Url = cloudinaryTransform(master.cloudinary_url, CORE_PALETTE_TRANSFORM);
  let pngBytes: Buffer;
  try {
    pngBytes = (await fetchBytes(media, png8Url, refOf(master))).body;
  } catch {
    pngBytes = (await fetchBytes(media, master.cloudinary_url, refOf(master))).body;
  }
  return recolorPng(pngBytes, hex);
}

function contentTypeFor(format: DownloadFormat): string {
  if (format === "png") return "image/png";
  if (format === "jpeg") return "image/jpeg";
  if (format === "pdf") return "application/pdf";
  return "image/svg+xml";
}

async function concreteCoreSize(size: DownloadSize): Promise<DownloadSize> {
  if (size.kind !== "shared") return size;
  let preset: Awaited<ReturnType<typeof getActivePresetBySlug>> = null;
  try {
    preset = await getActivePresetBySlug(size.slug);
  } catch (error) {
    if (isMissingRelation(error)) throw new DownloadError("That size is not available for logos.");
    throw error;
  }
  const limit = preset
    ? logoLimitFromPreset({
        slug: preset.slug,
        name: preset.name,
        format: preset.format,
        max_width: preset.max_width,
        max_height: preset.max_height,
        crop_aspect: preset.crop_aspect,
        transform: preset.transform,
        active: preset.active,
      })
    : null;
  if (!limit) throw new DownloadError("That size is not available for logos.");
  return { kind: "limit", maxWidth: limit.maxWidth, maxHeight: limit.maxHeight };
}

/**
 * One Core file for a signed-in role. Restriction checks run first. Restricted, archived, and
 * expired files never download; pending and rejected files download for approvers only.
 * Recolors only use a master or mono file the role may download.
 */
export async function buildCoreDownload(
  kitId: string,
  variant: DownloadVariant,
  size: DownloadSize,
  format: DownloadFormat,
  role: AppRole,
): Promise<{ body: Buffer; filename: string; contentType: string }> {
  await enforceCoreKitRestrictions([kitId]);
  return buildCoreDownloadChecked(kitId, variant, size, format, role);
}

/**
 * {@link buildCoreDownload} without the restriction checks, for a caller that has just run
 * `enforceCoreKitRestrictions` for this kit (the warm-up runs it once per kit pass).
 */
export async function buildCoreDownloadChecked(
  kitId: string,
  variant: DownloadVariant,
  size: DownloadSize,
  format: DownloadFormat,
  role: AppRole,
): Promise<{ body: Buffer; filename: string; contentType: string }> {
  try {
    return await buildCoreDownloadUnguarded(kitId, variant, size, format, role);
  } catch (error) {
    // A file deleted while its download was being made: a plain "not available", never a 500.
    if (error instanceof FileDeletedError) throw new DownloadError("That file is not available to download.", 404);
    throw error;
  }
}

async function buildCoreDownloadUnguarded(
  kitId: string,
  variant: DownloadVariant,
  size: DownloadSize,
  format: DownloadFormat,
  role: AppRole,
): Promise<{ body: Buffer; filename: string; contentType: string }> {
  const concrete = await concreteCoreSize(size);
  const loaded = await getCoreKitDetail(kitId);
  if (!loaded) throw new DownloadError("Unknown Branding kit.", 404);
  const kit: CoreKitDetail = {
    ...loaded,
    variants: loaded.variants.filter((v) => isCoreVariantDownloadable(role, v)),
  };

  let label: string;
  let sourceUrl: string;
  /** Which file `sourceUrl` is; null for a tint already uploaded to Cloudinary. */
  let sourceRef: MediaRef | null = null;
  let localRaster: LocalRaster | null = null;
  let sourceSvg: string | null = null;
  let uploaded: CoreVariant | null = null;
  const media = await mediaDelivery({ assetIds: kit.variants.map((v) => v.id) });

  if (variant.type === "uploaded") {
    uploaded = kit.variants.find((v) => v.id === variant.assetId) ?? null;
    if (!uploaded) {
      if (loaded.variants.some((v) => v.id === variant.assetId)) {
        throw new DownloadError("That file is not available to download.", 403);
      }
      throw new DownloadError("That variant is not in this kit.");
    }
    label = uploaded.label;
    sourceUrl = uploaded.cloudinary_url;
    sourceRef = refOf(uploaded);
    const svgLike =
      uploaded.mime_type === "image/svg+xml" ||
      uploaded.mime_type === "image/svg" ||
      /\.svg$/i.test(uploaded.filename);
    if (format === "svg" && !svgLike) {
      throw new DownloadError("SVG is only available when the source is SVG.");
    }
    if (format === "pdf" && !isPdfFile(uploaded.mime_type, uploaded.filename)) {
      throw new DownloadError("PDF is only available when a print PDF exists.");
    }
    if (svgLike && (format === "svg" || concrete.kind !== "original")) {
      sourceSvg = await fetchText(media, sourceUrl, sourceRef);
    }
  } else {
    if (format === "pdf") throw new DownloadError("PDF is only available when a print PDF exists.");
    const swatch = brandSwatchByHex(variant.hex);
    if (!swatch) throw new DownloadError("Pick Black, White, Autumn Lake Orange, or Maroon.");
    label = swatch.id;
    const svgMaster = kit.tintable ? masterSvg(kit) : null;
    const mono = pickMonoMaster(kit.variants);
    const svgSource =
      svgMaster ??
      (mono && isSvgMime(mono.mime_type, mono.filename) ? mono : null);
    if (svgSource) {
      const tinted = tintSvg(await fetchText(media, svgSource.cloudinary_url, refOf(svgSource)), swatch.hex);
      sourceSvg = tinted;
      sourceUrl = svgSource.cloudinary_url;
      sourceRef = refOf(svgSource);
      if (format !== "svg") {
        const make = async () => Buffer.from(tinted, "utf8");
        // Sized here by the image engine from the tinted bytes; nothing goes to Cloudinary.
        localRaster = { ...(await tintSource(svgSource, swatch.hex, "svg", make)), mime: "image/svg+xml", owner: svgSource.id };
        sourceSvg = null;
      }
    } else if (mono) {
      if (format === "svg") {
        throw new DownloadError("SVG is only available when the source is SVG.");
      }
      const make = () => recoloredMonoPng(media, mono, swatch.hex);
      localRaster = { ...(await tintSource(mono, swatch.hex, "png", make)), mime: "image/png", owner: mono.id };
      sourceUrl = mono.cloudinary_url;
      sourceRef = refOf(mono);
      sourceSvg = null;
    } else {
      throw new DownloadError("This kit has no black/mono file to recolor.");
    }
  }

  const filename = downloadFilename(
    kit.name,
    label,
    format === "pdf" ? { kind: "original" } : size,
    format,
  );

  if (format === "pdf") {
    const { body } = await fetchBytes(media, sourceUrl, sourceRef);
    return { body, filename, contentType: contentTypeFor("pdf") };
  }

  if (format === "svg") {
    if (!sourceSvg) throw new DownloadError("SVG is only available when the source is SVG.");
    let svg = sourceSvg;
    if (concrete.kind !== "original") {
      const ar = svgAspect(svg) ?? 1;
      const fakeW = ar >= 1 ? 1000 : Math.round(1000 * ar);
      const fakeH = ar >= 1 ? Math.round(1000 / ar) : 1000;
      const box = boxForSize(concrete, fakeW, fakeH);
      if (box) svg = sizeSvg(svg, box.width, box.height);
    }
    return { body: Buffer.from(svg, "utf8"), filename, contentType: contentTypeFor("svg") };
  }

  const transform = cloudinaryDownloadTransform(concrete, format);
  if (localRaster) {
    return { body: await localRasterSize(localRaster, transform, format), filename, contentType: contentTypeFor(format) };
  }
  const url = cloudinaryTransform(sourceUrl, transform);
  const { body } = await fetchBytes(media, url, sourceRef);
  return { body, filename, contentType: contentTypeFor(format) };
}

export async function buildCoreDownloadBatch(
  kitId: string,
  items: { variant: DownloadVariant; size: DownloadSize; format: DownloadFormat }[],
  role: AppRole,
): Promise<{ body: Buffer; filename: string; contentType: string }> {
  return buildCoreDownloads(
    items.map((item) => ({ kitId, ...item })),
    role,
  );
}

export async function buildCoreDownloads(
  items: { kitId: string; variant: DownloadVariant; size: DownloadSize; format: DownloadFormat }[],
  role: AppRole,
): Promise<{ body: Buffer; filename: string; contentType: string }> {
  if (items.length === 0) throw new DownloadError("Add at least one download.");
  if (items.length > 40) throw new DownloadError("Too many downloads.");
  await enforceCoreKitRestrictions([...new Set(items.map((item) => item.kitId))]);
  if (items.length === 1) {
    return buildCoreDownloadChecked(items[0].kitId, items[0].variant, items[0].size, items[0].format, role);
  }
  const files: { filename: string; data: Buffer }[] = [];
  for (const item of items) {
    const file = await buildCoreDownloadChecked(item.kitId, item.variant, item.size, item.format, role);
    files.push({ filename: file.filename, data: file.body });
  }
  const kitIds = [...new Set(items.map((item) => item.kitId))];
  const kitNames: string[] = [];
  for (const id of kitIds) {
    const kit = await getCoreKit(id);
    if (kit) kitNames.push(kit.name);
  }
  const zipBase = kitNames.length === 1 ? kitNames[0] : "core";
  const slug =
    zipBase
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "core";
  return {
    body: zipBuffers(files),
    filename: `${slug}-download.zip`,
    contentType: "application/zip",
  };
}
