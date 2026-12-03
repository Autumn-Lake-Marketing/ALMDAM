// Multipart uploads of originals to Cloudflare R2. The browser PUTs each part straight to R2
// with a presigned URL; this route only signs parts, lists them (resume), completes, and aborts.
// The upload itself is started by POST /api/upload/sign (same checks, same upload slot).
//
// Every action runs the same checks as the signature route first: contributor for staff, or an
// open upload link with the visitor's access cookie (and, for a replacement, the same browser).

import { NextResponse } from "next/server";
import { isUuid } from "@/lib/assets";
import { formatBytesShort, maxOriginalBytes, R2_PRESIGN_BATCH } from "@/lib/originals-config";
import { abortMultipart, completeMultipart, deleteObject, headObject, listParts, presignPart, R2Error } from "@/lib/r2";
import { isR2Key, isUploadId, parseCompletionParts, parsePartNumbers } from "@/lib/r2-plan";
import { clientAddress, hashShareIp } from "@/lib/share-access";
import { partSignRateLimited } from "@/lib/sign-rate";
import { authorizeUpload, uploadSizeCap } from "@/lib/upload-authorize";

export const runtime = "nodejs";
export const maxDuration = 60;

type Body = {
  action?: unknown;
  key?: unknown;
  upload_id?: unknown;
  part_numbers?: unknown;
  parts?: unknown;
  upload_link_token?: unknown;
  asset_id?: unknown;
};

function r2Failure(error: unknown): NextResponse {
  if (error instanceof R2Error) return NextResponse.json({ error: error.message }, { status: error.status });
  throw error;
}

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const token =
    typeof body.upload_link_token === "string" && body.upload_link_token.trim() ? body.upload_link_token.trim() : "";
  const assetId = typeof body.asset_id === "string" && isUuid(body.asset_id.trim()) ? body.asset_id.trim() : null;
  const authorized = await authorizeUpload(request, { token, assetId });
  if (!authorized.ok) return authorized.response;
  const link = authorized.link;

  const action = typeof body.action === "string" ? body.action : "";
  const key = body.key;
  const uploadId = body.upload_id;
  if (!isR2Key(key) || !isUploadId(uploadId)) {
    return NextResponse.json({ error: "Invalid upload." }, { status: 400 });
  }

  try {
    if (action === "sign") {
      if (link) {
        const visitor = hashShareIp(clientAddress(request.headers)) ?? "unknown";
        if (partSignRateLimited(`${link.id}:${visitor}`)) {
          return NextResponse.json({ error: "Too many requests. Wait a few minutes, then try again." }, { status: 429 });
        }
      }
      const numbers = parsePartNumbers(body.part_numbers, R2_PRESIGN_BATCH);
      if (!numbers) return NextResponse.json({ error: "Invalid part numbers." }, { status: 400 });
      const urls = await Promise.all(numbers.map((partNumber) => presignPart({ key, uploadId, partNumber })));
      return NextResponse.json(
        { urls: numbers.map((part_number, i) => ({ part_number, url: urls[i] })) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "list") {
      const parts = await listParts(key, uploadId);
      return NextResponse.json(
        { parts: parts.map((p) => ({ part_number: p.partNumber, etag: p.etag, size: p.size })) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (action === "complete") {
      const parts = parseCompletionParts(body.parts);
      if (!parts) return NextResponse.json({ error: "Some parts are missing. Try again." }, { status: 400 });
      await completeMultipart(key, uploadId, parts);
      const head = await headObject(key);
      if (!head) return NextResponse.json({ error: "The upload could not be confirmed. Try again." }, { status: 502 });
      // The toggle may have changed mid-upload; R2 objects already started keep the R2 cap.
      const cap = uploadSizeCap(link, maxOriginalBytes(true));
      if (head.size > cap) {
        await deleteObject(key).catch(() => undefined);
        return NextResponse.json({ error: `The file is bigger than ${formatBytesShort(cap)}.` }, { status: 400 });
      }
      return NextResponse.json({ ok: true, size: head.size }, { headers: { "Cache-Control": "no-store" } });
    }

    if (action === "abort") {
      await abortMultipart(key, uploadId);
      return NextResponse.json({ ok: true });
    }
  } catch (error) {
    return r2Failure(error);
  }

  return NextResponse.json({ error: "Unknown action." }, { status: 400 });
}
