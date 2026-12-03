import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { canDownloadFile, GUEST_DOWNLOAD_ERROR } from "@/lib/guest-share-rules";
import { VIEW_ONLY_ERROR, viewOnlyForPerson } from "@/lib/view-only-rules";
import { can } from "@/lib/access-grant-rules";
import { getAssetForDownload, isUuid } from "@/lib/assets";
import { parsePurgedAt, purgedLabel } from "@/lib/rejected-purge";
import { parseBundleItems, type BundleItem } from "@/lib/download-bundle";
import {
  buildDownloadUrl,
  extensionForMime,
  parseCloudinaryDelivery,
  sanitizeDownloadName,
  slugFromName,
  titleFromFilename,
  type DownloadPresetSpec,
} from "@/lib/download-presets";
import { getActivePresetBySlug, logDownloadEvent } from "@/lib/download-presets-db";
import { parseOneOffDownload } from "@/lib/download-sizes";
import { prepareDownloadCrop } from "@/lib/cloudinary-dimensions";
import { getPersonalDownloadSize } from "@/lib/user-download-sizes";
import { enforceAssetExpiry, getExpiryBypassRole } from "@/lib/asset-expiry";
import { staffDownloadAllowed } from "@/lib/asset-expiry-rules";
import { assetExpiryEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { textEntryBody, zipStoreStream } from "@/lib/zip";
import { mediaDelivery, type MediaDelivery } from "@/lib/media-delivery";
import { fetchMedia } from "@/lib/media-fetch";
import { originalReadUrl, originalRefFromRow } from "@/lib/originals";
import { formatBytesShort, ZIP_ORIGINAL_MAX_BYTES } from "@/lib/originals-config";
import { splitZipBySize, zipReadmeText } from "@/lib/r2-plan";

export const runtime = "nodejs";
// Streams files of up to 200 MB each; originals bigger than that are listed, not zipped.
export const maxDuration = 300;

type ResolvedFile = {
  presetId: string | null;
  note: string | null;
  filename: string;
  url: string;
};

/** Sizes come from Cloudinary or the image engine (lib/media-delivery.ts); stored originals from R2/Supabase. */
function lazyBody(url: string, asset: { id: string; mime_type: string }, media: MediaDelivery): ReadableStream<Uint8Array> {
  const assetId = asset.id;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream({
    async pull(controller) {
      try {
        if (!reader) {
          // Storage links are not Cloudinary URLs; they are fetched as they are.
          const res = await fetchMedia(media, url, { assetId, mime: asset.mime_type });
          if (!res.ok || !res.body) {
            console.error("[download]", assetId, "bundle fetch failed", res.status);
            controller.error(new Error("One size could not be downloaded."));
            return;
          }
          reader = res.body.getReader();
        }
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (error) {
        console.error("[download]", assetId, error instanceof Error ? error.message : "bundle fetch failed");
        controller.error(error);
      }
    },
    async cancel() {
      await reader?.cancel();
    },
  });
}

/** The single-download URL for one bundle pick (preset or personal size). */
function singleDownloadPath(assetId: string, item: BundleItem): string {
  const base = `/api/assets/${assetId}/download`;
  if (item.kind === "preset") return `${base}?preset=${encodeURIComponent(item.slug)}`;
  if (item.kind === "personal") return `${base}?size=${encodeURIComponent(item.id)}`;
  return `${base}?preset=original`;
}

async function resolveItem(
  item: BundleItem,
  email: string,
  mime: string,
): Promise<{ ok: true; preset: DownloadPresetSpec; presetId: string | null; note: string | null } | { ok: false; error: string; status: number }> {
  if (mime.split(";")[0]?.trim() === "application/pdf" && item.kind !== "preset") {
    return { ok: false, error: "PDF files can only be downloaded as Original.", status: 400 };
  }
  if (item.kind === "custom") {
    const custom = parseOneOffDownload({ w: item.w, h: item.h, fit: item.fit, fmt: item.fmt });
    if (!custom.ok) return { ok: false, error: custom.error, status: 400 };
    return {
      ok: true,
      presetId: null,
      note: custom.value.note,
      preset: {
        name: "Custom size",
        slug: "custom",
        format: custom.value.format,
        max_width: custom.value.width,
        max_height: custom.value.height,
        quality: null,
        crop_aspect: null,
        transform: custom.value.transform,
      },
    };
  }
  if (item.kind === "personal") {
    if (!isUuid(item.id)) return { ok: false, error: "Unknown download size.", status: 404 };
    const personal = await getPersonalDownloadSize(item.id, email);
    if (!personal) return { ok: false, error: "Unknown download size.", status: 404 };
    return {
      ok: true,
      presetId: null,
      note: personal.name,
      preset: {
        name: personal.name,
        slug: slugFromName(personal.name) || "custom",
        format: personal.format,
        max_width: personal.max_width,
        max_height: personal.max_height,
        quality: null,
        crop_aspect: personal.crop_aspect,
        transform: personal.transform,
      },
    };
  }
  const shared = await getActivePresetBySlug(item.slug);
  if (!shared) return { ok: false, error: "Unknown download size.", status: 404 };
  if (mime.split(";")[0]?.trim() === "application/pdf" && shared.format !== "original") {
    return { ok: false, error: "PDF files can only be downloaded as Original.", status: 400 };
  }
  return { ok: true, preset: shared, presetId: shared.id, note: shared.slug };
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Guests download only a file shared with them with Full access (lib/guest-share-rules.ts).
  if (!canDownloadFile(auth, id)) return NextResponse.json({ error: GUEST_DOWNLOAD_ERROR }, { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseBundleItems(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const flagsPromise = getFeatureFlags();
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const [asset, flags, bypassRole] = await Promise.all([getAssetForDownload(id), flagsPromise, getExpiryBypassRole()]);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (parsePurgedAt(asset.purged_at)) {
    return NextResponse.json({ error: `${purgedLabel(asset.status)}.` }, { status: 404 });
  }
  if (
    asset.status === "restricted" &&
    !staffDownloadAllowed({
      status: asset.status,
      restrictionReason: asset.restriction_reason,
      role: auth.role,
      bypassRole,
      expiryEnabled: assetExpiryEnabled(flags),
    })
  ) {
    return NextResponse.json({ error: "Downloads are off for restricted assets." }, { status: 403 });
  }
  if (asset.status === "archived") {
    return NextResponse.json({ error: "Downloads are off for archived assets." }, { status: 403 });
  }
  if ((asset.status === "pending" || asset.status === "rejected") && !can(auth, "review_queue")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // Watermarked means view only (Oct 29, 2026, item 1).
  if (viewOnlyForPerson(asset, auth, id)) return NextResponse.json({ error: VIEW_ONLY_ERROR }, { status: 403 });

  const delivery = parseCloudinaryDelivery(asset.cloudinary_url);
  const cloudName = delivery?.cloudName || process.env.CLOUDINARY_CLOUD_NAME || "";
  const resourceType = delivery?.resourceType || (asset.mime_type.startsWith("video/") ? "video" : "image");
  const files: ResolvedFile[] = [];
  const separate: { filename: string; bytes: number | null; url: string }[] = [];
  const stored = originalRefFromRow(asset);
  const media = await mediaDelivery({ rows: [asset] });
  const storageOnly = media.originalOnly(asset);
  for (const item of parsed.items) {
    const resolved = await resolveItem(item, auth.email, asset.mime_type);
    if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
    const prepared = await prepareDownloadCrop(
      {
        id: asset.id,
        publicId: asset.cloudinary_public_id,
        width: asset.width,
        height: asset.height,
        mime: asset.mime_type,
      },
      resolved.preset,
      item.crop,
    );
    if (!prepared.ok) return NextResponse.json({ error: prepared.error }, { status: prepared.status });
    if (storageOnly && resolved.preset.format !== "original") {
      return NextResponse.json({ error: "This file can only be downloaded as Original." }, { status: 400 });
    }
    if (stored && resolved.preset.format === "original") {
      // Too big to stream through a ZIP: listed for a download of its own (same checks again).
      const { separate: tooBig } = splitZipBySize([{ id: asset.id, bytes: stored.bytes, fromStorage: true }], ZIP_ORIGINAL_MAX_BYTES);
      if (tooBig.length > 0) {
        separate.push({ filename: asset.filename, bytes: stored.bytes, url: singleDownloadPath(asset.id, item) });
        continue;
      }
      // The stored original (file over the Cloudinary limit), read through a short-lived link.
      let storageUrl: string;
      try {
        storageUrl = await originalReadUrl(stored);
      } catch {
        return NextResponse.json({ error: "Could not open the original. Try again." }, { status: 503 });
      }
      const ext = /\.([a-z0-9]{1,10})$/i.exec(asset.filename)?.[1]?.toLowerCase() ?? extensionForMime(asset.mime_type) ?? "bin";
      files.push({
        presetId: resolved.presetId,
        note: resolved.note,
        url: storageUrl,
        filename: `${sanitizeDownloadName(titleFromFilename(asset.filename), resolved.preset.slug)}.${ext}`,
      });
      continue;
    }
    if (prepared.width && prepared.height) {
      asset.width = prepared.width;
      asset.height = prepared.height;
    }
    const url = buildDownloadUrl({
      publicId: asset.cloudinary_public_id,
      resourceType,
      mime: asset.mime_type,
      title: titleFromFilename(asset.filename),
      filename: asset.filename,
      tags: [...asset.tags, ...asset.ai_tag_names],
      width: prepared.width ?? asset.width,
      height: prepared.height ?? asset.height,
      crop: prepared.crop,
      transparent: asset.has_alpha,
      preset: resolved.preset,
      cloudName,
      sourceExtension: delivery?.extension ?? null,
      attachment: false,
    });
    if (!url) {
      console.error("[download]", asset.id, "could not build a bundle file", resolved.note);
      return NextResponse.json({ error: "Could not build a download for this file." }, { status: 400 });
    }
    const ext =
      resolved.preset.format === "original"
        ? (delivery?.extension ?? extensionForMime(asset.mime_type) ?? "bin")
        : url.match(/\.([a-z0-9]+)$/i)?.[1] ?? resolved.preset.format;
    files.push({
      presetId: resolved.presetId,
      note: resolved.note,
      url,
      filename: `${sanitizeDownloadName(titleFromFilename(asset.filename), resolved.preset.slug)}.${ext}`,
    });
  }

  const separateHeader = separate.length
    ? Buffer.from(JSON.stringify(separate.map(({ filename, url }) => ({ filename, url }))), "utf8").toString("base64url")
    : null;
  if (files.length === 0) {
    // Only big originals were picked: nothing to zip.
    return NextResponse.json(
      { separate: separate.map(({ filename, url }) => ({ filename, url })) },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const assetId = asset.id;
  const userEmail = auth.email;
  const origin = new URL(request.url).origin;
  const entries = files.map((file, index) => ({
    id: String(index),
    filename: file.filename,
    body: lazyBody(file.url, asset, media),
  }));
  if (separate.length > 0) {
    entries.push({
      id: "readme",
      filename: "README.txt",
      body: textEntryBody(
        zipReadmeText(
          separate.map((file) => ({ ...file, url: `${origin}${file.url}` })),
          formatBytesShort(ZIP_ORIGINAL_MAX_BYTES),
        ),
      ),
    });
  }
  const stream = zipStoreStream(
    entries,
    (index) => {
      const file = files[Number(index)];
      if (!file) return;
      void logDownloadEvent({
        assetId,
        presetId: file.presetId,
        userEmail,
        note: file.note,
      }).catch((error) => {
        console.error("[download]", assetId, error instanceof Error ? error.message : "could not log download");
      });
    },
  );

  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="almdam-download-${day}.zip"`,
      "Cache-Control": "no-store",
      ...(separateHeader ? { "X-Zip-Separate": separateHeader } : {}),
    },
  });
}
