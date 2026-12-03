import "server-only";
import exifr from "exifr";
import { normalizeEmbedded, type EmbeddedMetadata } from "./embedded-metadata";

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function asIsoDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const exif = trimmed.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (exif) {
    const iso = `${exif[1]}-${exif[2]}-${exif[3]}T${exif[4]}:${exif[5]}:${exif[6]}`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  return null;
}

function asCamera(make: unknown, model: unknown): string | null {
  const mk = asString(make);
  const md = asString(model);
  if (mk && md) {
    if (md.toLowerCase().startsWith(mk.toLowerCase())) return md;
    return `${mk} ${md}`;
  }
  return md ?? mk;
}

function asKeywordList(value: unknown): unknown {
  if (Array.isArray(value) || typeof value === "string") return value;
  return [];
}

export async function extractEmbeddedMetadata(
  bytes: ArrayBuffer,
  mimeType: string,
): Promise<EmbeddedMetadata | null> {
  const mime = mimeType.toLowerCase();
  if (!mime.startsWith("image/") || mime.includes("svg")) return null;
  try {
    const parsed = (await exifr.parse(bytes, {
      tiff: true,
      xmp: true,
      iptc: true,
      icc: false,
      gps: false,
      interop: false,
      mergeOutput: true,
      sanitize: true,
      translateKeys: true,
      reviveValues: true,
    })) as Record<string, unknown> | undefined;
    if (!parsed || typeof parsed !== "object") return null;
    return normalizeEmbedded({
      captured_at: asIsoDate(
        parsed.DateTimeOriginal ?? parsed.CreateDate ?? parsed.DateCreated ?? parsed.DateTime,
      ),
      camera: asCamera(parsed.Make ?? parsed.make, parsed.Model ?? parsed.model),
      title: asString(
        parsed.ObjectName ?? parsed.Headline ?? parsed.title ?? parsed.Title ?? parsed.XPTitle,
      ),
      description: asString(
        parsed.ImageDescription ??
          parsed.Caption ??
          parsed.description ??
          parsed.Description ??
          parsed.XPComment,
      ),
      keywords: asKeywordList(
        parsed.Keywords ?? parsed.keywords ?? parsed.Subject ?? parsed.subject,
      ),
    });
  } catch {
    return null;
  }
}

