/**
 * Pure helpers about originals in Cloudflare R2 that outlived the retired Cloudinary → R2 copy
 * (moved here unchanged from lib/cloudinary-originals-backfill-rules.ts when that tool was
 * deleted). No env, no network, no database.
 */

import { createHash } from "node:crypto";
import { r2ObjectKey, uuidFromHex } from "./r2-plan";

/**
 * R2 key the retired Cloudinary → R2 copy wrote a version's original to: the upload scheme
 * (`originals/<slot>/<uuid>`) with the asset id as the slot and a uuid derived from the version
 * id. Deleting a file (lib/asset-delete.ts) still sweeps this key for every version, so a copy
 * made by that tool never outlives its file. Never change the derivation.
 */
export function backfillKeyFor(assetId: string, versionId: string): string {
  const hex = createHash("sha256").update(`almdam:cloudinary-originals-backfill:v1:${versionId.toLowerCase()}`).digest("hex");
  return r2ObjectKey(assetId, uuidFromHex(hex));
}

/** Settings → Integrations → Cloudflare R2: "Originals on Cloudflare: 15 of 2,102." */
export function cloudflareOriginalsLine(count: { inR2: number; total: number } | null): string | null {
  if (!count) return null;
  const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString("en-US");
  return `Originals on Cloudflare: ${fmt(count.inR2)} of ${fmt(count.total)}.`;
}
