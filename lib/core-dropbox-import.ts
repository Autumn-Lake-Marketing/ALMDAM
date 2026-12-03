import "server-only";

import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { logAudit } from "@/lib/audit";
import { findAssetsByContentSha256, insertAsset, listFacilities } from "@/lib/assets";
import { intakeBuffer, intakeState } from "@/lib/original-intake";
import { R2_NOT_CONFIGURED } from "@/lib/r2";
import { isSvgMime } from "@/lib/core-download";
import { mimeFromFilename, type PlannedFile } from "@/lib/core-import";
import {
  attachVariant,
  createCoreKit,
  getAssetCoreMembership,
  getCoreKitByName,
  kitFromUploadBatch,
} from "@/lib/core-kits";
import { joinDropboxPath } from "@/lib/dropbox";
import { downloadDropboxByPath } from "@/lib/dropbox-server";

export const CORE_IMPORT_CHUNK = 10;

export type CoreImportFileResult = {
  relPath: string;
  status: "uploaded" | "attached" | "duplicate" | "failed";
  detail: string;
};

function matchFacility(
  hint: string | null,
  facilities: { id: string; name: string }[],
): { id: string; name: string } | null {
  if (!hint) return null;
  const exact = facilities.find((facility) => facility.name.toLowerCase() === hint.toLowerCase());
  if (exact) return exact;
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const key = norm(hint);
  return facilities.find((facility) => norm(facility.name) === key) ?? null;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Import or check up to {@link CORE_IMPORT_CHUNK} planned Core files.
 * Idempotent by kit name and SHA-256, same as the folder script.
 * The Dropbox token stays in memory for this request.
 */
export async function importCoreChunk(input: {
  token: string;
  root: string;
  files: PlannedFile[];
  uploadBatchId: string;
  dryRun: boolean;
  actor: { id: string; email: string };
}): Promise<CoreImportFileResult[]> {
  const files = input.files.slice(0, CORE_IMPORT_CHUNK);
  // Originals go to R2 only; the image engine makes every picture (lib/original-intake-rules.ts).
  const intake = await intakeState();
  if (!input.dryRun && !intake.r2Originals) throw new Error(R2_NOT_CONFIGURED);
  const facilities = await listFacilities();
  const kitIds = new Map<string, string>();
  const results: CoreImportFileResult[] = [];

  for (const file of files) {
    const fullPath = joinDropboxPath(input.root, file.relPath);
    if (!fullPath) {
      results.push({ relPath: file.relPath, status: "failed", detail: "That file path is not valid." });
      continue;
    }
    try {
      const downloaded = await downloadDropboxByPath(fullPath, input.token, file.filename);
      const hash = sha256(downloaded.buffer);
      const hits = await findAssetsByContentSha256([hash]);
      const hit = hits[hash];
      if (hit) {
        const membership = await getAssetCoreMembership(hit.id);
        if (membership) {
          results.push({ relPath: file.relPath, status: "duplicate", detail: "Already in a Branding kit." });
          continue;
        }
        if (input.dryRun) {
          results.push({ relPath: file.relPath, status: "attached", detail: "Already in the library. Import will add it to the kit." });
          continue;
        }
        await ensureKitAndAttach(kitIds, file, {
          id: hit.id,
          filename: hit.filename,
          mime_type: hit.mime_type,
        });
        results.push({ relPath: file.relPath, status: "attached", detail: "Already in the library. Added to the kit." });
        continue;
      }

      if (input.dryRun) {
        results.push({ relPath: file.relPath, status: "uploaded", detail: "New file." });
        continue;
      }

      const facility = matchFacility(file.facilityHint, facilities);
      const id = randomUUID();
      const mime = mimeFromFilename(file.filename);
      const stored = await intakeBuffer(intake, { slotId: id, bytes: downloaded.buffer, mime, filename: file.filename });
      await insertAsset({
        id,
        cloudinaryPublicId: stored.cloudinaryPublicId,
        cloudinaryUrl: stored.cloudinaryUrl,
        filename: file.filename,
        mimeType: mime,
        fileSizeBytes: downloaded.buffer.length,
        facilityIds: facility ? [facility.id] : [],
        uploadedBy: "core-folder-import",
        tags: [],
        source: "manual",
        status: "approved",
        contentSha256: hash,
        width: stored.width,
        height: stored.height,
        hasAlpha: stored.hasAlpha,
        uploadBatchId: input.uploadBatchId,
        original: stored.original,
      });
      await ensureKitAndAttach(kitIds, file, { id, filename: file.filename, mime_type: mime });
      results.push({ relPath: file.relPath, status: "uploaded", detail: "Added." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not import that file.";
      console.error("[core-import]", file.filename, message);
      results.push({ relPath: file.relPath, status: "failed", detail: message });
    }
  }

  if (!input.dryRun) {
    const uploaded = results.filter((row) => row.status === "uploaded").length;
    const attached = results.filter((row) => row.status === "attached").length;
    const duplicate = results.filter((row) => row.status === "duplicate").length;
    const failed = results.filter((row) => row.status === "failed").length;
    if (uploaded + attached + duplicate + failed > 0) {
      logAudit({
        actorUserId: input.actor.id,
        actorEmail: input.actor.email,
        action: "core_kit.import",
        entityType: "core_kit",
        batchId: input.uploadBatchId,
        summary: `Imported branding logos: ${uploaded} new, ${attached} added to a kit, ${duplicate} already in a kit, ${failed} failed.`,
        after: { uploaded, attached, duplicate, failed },
      });
    }
  }

  return results;
}

async function ensureKitAndAttach(
  kitIds: Map<string, string>,
  file: PlannedFile,
  asset: { id: string; filename: string; mime_type: string },
): Promise<void> {
  let kitId = kitIds.get(file.kitName) ?? null;
  if (!kitId) {
    const existing = await getCoreKitByName(file.kitName);
    kitId = existing?.id ?? null;
  }
  if (!kitId) {
    const created = await createCoreKit(
      kitFromUploadBatch({
        name: file.kitName,
        assets: [{ ...asset, label: file.label }],
        tintable: isSvgMime(asset.mime_type, asset.filename),
      }),
    );
    kitIds.set(file.kitName, created.id);
    return;
  }
  kitIds.set(file.kitName, kitId);
  await attachVariant(kitId, asset.id, file.label);
}
