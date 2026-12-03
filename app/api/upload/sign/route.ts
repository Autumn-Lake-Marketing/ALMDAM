// Upload slots. The file itself never touches this server: the browser sends every original
// straight to Cloudflare R2 (multipart, resumable). Nothing goes to Cloudinary (Cloudinary
// removal, Nov 2026): the image engine makes every preview and size from the R2 original. Without
// R2 (not configured, or the originals migration not applied) uploads are refused.

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { firstFacilityName, isUuid } from "@/lib/assets";
import { clientAddress, hashShareIp } from "@/lib/share-access";
import { signRateLimited } from "@/lib/sign-rate";
import { DEFAULT_MAX_FILES, maxFiles, mimeAllowed } from "@/lib/upload-links";
import { formatMegabytes } from "@/lib/large-upload";
import { maxOriginalBytes } from "@/lib/originals-config";
import { intakeState } from "@/lib/original-intake";
import { createMultipart, listParts, R2_NOT_CONFIGURED, R2Error } from "@/lib/r2";
import { isR2Key, isUploadId, partSizeFor, r2KeySlot, r2ObjectKey } from "@/lib/r2-plan";
import { authorizeUpload, uploadSizeCap } from "@/lib/upload-authorize";
import type { UploadSignSlot } from "@/lib/upload-sign";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { count, facility_id, facility_ids, asset_id, mimes, sizes, upload_link_token, resume } = body as {
    count?: unknown;
    facility_id?: unknown;
    facility_ids?: unknown;
    asset_id?: unknown;
    mimes?: unknown;
    /** Byte size per file, same order as `mimes` (part size and the size cap). */
    sizes?: unknown;
    upload_link_token?: unknown;
    /** Per file, same order: an unfinished R2 upload this browser started before (key + upload id). */
    resume?: unknown;
  };

  const assetId = typeof asset_id === "string" && asset_id.trim() ? asset_id.trim() : null;
  const token =
    typeof upload_link_token === "string" && upload_link_token.trim() ? upload_link_token.trim() : "";
  const authorized = await authorizeUpload(request, { token, assetId });
  if (!authorized.ok) return authorized.response;
  const link = authorized.link;

  if (link) {
    const visitor = hashShareIp(clientAddress(request.headers)) ?? "unknown";
    if (signRateLimited(`${link.id}:${visitor}`)) {
      return NextResponse.json({ error: "Too many uploads at once. Wait a few minutes, then try again." }, { status: 429 });
    }
  }

  const cap = link ? maxFiles(link) : DEFAULT_MAX_FILES;
  const fileCount = assetId ? 1 : count;
  if (!Number.isInteger(fileCount) || (fileCount as number) < 1 || (fileCount as number) > cap) {
    return NextResponse.json({ error: `count must be 1–${cap}` }, { status: 400 });
  }
  if (assetId && count != null && count !== 1) {
    return NextResponse.json({ error: "Version upload is a single file." }, { status: 400 });
  }

  const mimeList = Array.isArray(mimes) ? mimes.map((m) => String(m ?? "")) : [];
  if (link) {
    const blocked = mimeList.find((m) => !mimeAllowed(link, m || "application/octet-stream"));
    if (blocked !== undefined) {
      return NextResponse.json({ error: "That file type is not allowed on this link." }, { status: 400 });
    }
  }

  const intake = await intakeState();
  if (!intake.r2Originals) return NextResponse.json({ error: R2_NOT_CONFIGURED }, { status: 503 });
  const sizeCap = uploadSizeCap(link, maxOriginalBytes(true));
  const sizeList = Array.isArray(sizes) ? sizes.map((n) => Number(n)) : [];
  for (const [i, size] of sizeList.entries()) {
    if (!Number.isFinite(size) || size < 0) {
      return NextResponse.json({ error: "Invalid file size." }, { status: 400 });
    }
    if (size > sizeCap) {
      return NextResponse.json({ error: `File ${i + 1} is bigger than ${formatMegabytes(sizeCap)}.` }, { status: 400 });
    }
  }
  // Resume: a multipart upload this browser started earlier for the same file keeps its slot,
  // so the parts already in R2 are not sent again. Anything that does not check out starts over.
  const resumeList = Array.isArray(resume) ? resume : [];
  const resumed: ({ key: string; uploadId: string; slot: string } | null)[] = await Promise.all(
    Array.from({ length: fileCount as number }, async (_, i) => {
      const row = resumeList[i] as { key?: unknown; upload_id?: unknown } | null | undefined;
      if (!row || typeof row !== "object" || !isR2Key(row.key) || !isUploadId(row.upload_id)) return null;
      const slot = r2KeySlot(row.key);
      if (!slot) return null;
      try {
        await listParts(row.key, row.upload_id);
      } catch {
        return null;
      }
      return { key: row.key, uploadId: row.upload_id, slot };
    }),
  );

  // The asset or the facilities must exist (unchanged checks; the folder name Cloudinary used is gone).
  if (assetId) {
    const { rows } = await db().query<{ id: string }>(`select id::text as id from asset_library.assets where id = $1`, [assetId]);
    if (rows.length === 0) return NextResponse.json({ error: "Unknown asset." }, { status: 404 });
  } else {
    const visitorIds = Array.isArray(facility_ids)
      ? facility_ids.map((id) => String(id).trim()).filter((id) => isUuid(id))
      : typeof facility_id === "string" && isUuid(facility_id.trim())
        ? [facility_id.trim()]
        : [];
    const ids = link
      ? [...new Set([...link.facilities.map((f) => f.id), ...visitorIds])]
      : visitorIds;
    if (ids.length > 0) {
      const name = await firstFacilityName(ids);
      if (!name) return NextResponse.json({ error: "Unknown facility." }, { status: 400 });
    }
  }

  // Originals: a multipart upload per file under the slot id, which the register step ties to
  // the new row. Keys are opaque.
  let uploads: UploadSignSlot[];
  try {
    uploads = await Promise.all(
      Array.from({ length: fileCount as number }, async (_, i): Promise<UploadSignSlot> => {
        const partSize = partSizeFor(sizeList[i] ?? 0);
        const prior = resumed[i];
        if (prior) {
          return {
            public_id: prior.slot,
            original: { storage: "r2", key: prior.key, upload_id: prior.uploadId, part_size: partSize, resumed: true },
          };
        }
        const publicId = randomUUID();
        const key = r2ObjectKey(publicId, randomUUID());
        const uploadId = await createMultipart(key, mimeList[i] || "application/octet-stream");
        return { public_id: publicId, original: { storage: "r2", key, upload_id: uploadId, part_size: partSize } };
      }),
    );
  } catch (error) {
    if (error instanceof R2Error) return NextResponse.json({ error: error.message }, { status: 503 });
    throw error;
  }

  return NextResponse.json({ uploads, max_bytes: sizeCap });
}
