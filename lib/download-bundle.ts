/** One asset, several download sizes. Pure. Never accepts a raw Cloudinary transform. */

export const DOWNLOAD_BUNDLE_MAX = 12;

export type BundleItem =
  | { kind: "preset"; slug: string; crop: unknown }
  | { kind: "personal"; id: string; crop: unknown }
  | { kind: "custom"; w: unknown; h: unknown; fit: unknown; fmt: unknown; crop: unknown };

function takeCrop(row: Record<string, unknown>): { ok: true; crop: unknown } | { ok: false; error: string } {
  if (!("crop" in row) || row.crop == null || row.crop === "") return { ok: true, crop: null };
  const crop = row.crop;
  if (typeof crop === "string") {
    if (/[a-z]/i.test(crop)) return { ok: false, error: "Send the crop as x, y, width, and height." };
    return { ok: true, crop };
  }
  if (typeof crop === "object") {
    if ("transform" in (crop as Record<string, unknown>)) {
      return { ok: false, error: "Send the crop as x, y, width, and height." };
    }
    return { ok: true, crop };
  }
  return { ok: false, error: "Send the crop as x, y, width, and height." };
}

export function parseBundleItems(body: unknown): { ok: true; items: BundleItem[] } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Send a list of sizes." };
  const raw = (body as { items?: unknown }).items;
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: "Pick at least one size." };
  if (raw.length > DOWNLOAD_BUNDLE_MAX) {
    return { ok: false, error: `Pick at most ${DOWNLOAD_BUNDLE_MAX} sizes.` };
  }
  const items: BundleItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return { ok: false, error: "Each pick needs a size." };
    const row = item as Record<string, unknown>;
    const crop = takeCrop(row);
    if (!crop.ok) return crop;
    if (typeof row.preset === "string" && row.preset.trim()) {
      items.push({ kind: "preset", slug: row.preset.trim().toLowerCase(), crop: crop.crop });
      continue;
    }
    if (typeof row.size === "string" && row.size.trim()) {
      items.push({ kind: "personal", id: row.size.trim(), crop: crop.crop });
      continue;
    }
    if ("w" in row || "fmt" in row) {
      items.push({ kind: "custom", w: row.w, h: row.h, fit: row.fit, fmt: row.fmt, crop: crop.crop });
      continue;
    }
    return { ok: false, error: "Each pick needs a size." };
  }
  return { ok: true, items };
}
