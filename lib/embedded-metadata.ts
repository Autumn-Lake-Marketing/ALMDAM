/** Useful EXIF/IPTC/XMP fields from the current file. Not a CMS. */

export type EmbeddedMetadata = {
  captured_at: string | null;
  camera: string | null;
  title: string | null;
  description: string | null;
  keywords: string[];
};

export const EMBEDDED_KEYWORD_MAX = 10;
export const EMBEDDED_KEYWORD_LEN = 64;

function asTrimmed(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  if (!text) return null;
  return text.length > max ? text.slice(0, max).trim() : text;
}

function asKeywords(value: unknown): string[] {
  const raw: unknown[] = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[;,]/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const name = item.trim().replace(/\s+/g, " ");
    if (!name || name.length > EMBEDDED_KEYWORD_LEN) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= EMBEDDED_KEYWORD_MAX) break;
  }
  return out;
}

export function normalizeEmbedded(raw: unknown): EmbeddedMetadata | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const captured_at = asTrimmed(rec.captured_at, 40);
  const camera = asTrimmed(rec.camera, 120);
  const title = asTrimmed(rec.title, 200);
  const description = asTrimmed(rec.description, 500);
  const keywords = asKeywords(rec.keywords);
  if (!captured_at && !camera && !title && !description && keywords.length === 0) return null;
  return { captured_at, camera, title, description, keywords };
}

function uniqueTags(tags: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const name = tag.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Apply file keywords only when the user (or form) did not enter tags. */
export function prefillTags(existing: string[], meta: EmbeddedMetadata | null): string[] {
  const have = uniqueTags(existing);
  if (have.length > 0) return have;
  return meta ? uniqueTags(meta.keywords) : [];
}

/** One-line staff readout. Empty when the file had nothing useful. */
export function formatFromFile(meta: EmbeddedMetadata | null): string | null {
  if (!meta) return null;
  const bits: string[] = [];
  if (meta.captured_at) bits.push(meta.captured_at.slice(0, 10));
  if (meta.camera) bits.push(meta.camera);
  if (meta.title) bits.push(meta.title);
  if (meta.keywords.length > 0) bits.push(meta.keywords.join(", "));
  return bits.length > 0 ? bits.join(" · ") : null;
}
