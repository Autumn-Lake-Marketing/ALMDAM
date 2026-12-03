/**
 * Core Assets folder importer.
 *
 * Walks Corporate Logos / Facility Logos, stores each original in Cloudflare R2, writes
 * asset_library rows (status=approved), and creates or extends Core kits.
 *
 * Env (from .env.local, same as the app):
 *   DATABASE_URL and the R2_* vars (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)
 *
 * Run (from the repo root, after `cp .env.example .env.local` and filling secrets):
 *
 *   # Dry-run — no uploads or DB writes (default)
 *   npm run import:core -- --dry-run "$HOME/Desktop/ALMDAM-Core-Import" --only=corporate
 *
 *   # Apply historical import (approved). Corporate-first, then facility:
 *   npm run import:core -- --apply "$HOME/Desktop/ALMDAM-Core-Import" --only=corporate
 *   npm run import:core -- --apply "$HOME/Desktop/ALMDAM-Core-Import" --only=facility
 *
 *   # Tiny fixture (no Mac folder needed):
 *   npm run import:core -- --dry-run scripts/fixtures/core-import --only=corporate
 *
 * Idempotent: kits are reused by case-insensitive name; a file whose SHA-256
 * already belongs to a Core kit is skipped.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadEnvConfig } from "@next/env";
import {
  formatPlan,
  mimeFromFilename,
  planCoreImport,
  walkImportTree,
  type ImportScope,
  type PlannedFile,
  type PlannedKit,
} from "../lib/core-import";
import { sortByCoverPreference } from "../lib/core-cover";

const USAGE = `Usage: npm run import:core -- [--dry-run|--apply] <root> [--only=corporate|facility]

<root>  Folder that contains Corporate Logos/ and Facility Logos/
        (the owner: $HOME/Desktop/ALMDAM-Core-Import)

--dry-run   Plan only (default). No R2 or database writes.
--apply     Upload + insert approved assets + create/attach kits.
--only=     Limit to corporate or facility trees.`;

function parseArgs(argv: string[]) {
  let apply = false;
  let only: ImportScope = "all";
  const positional: string[] = [];
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true as const };
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    if (arg === "--dry-run") {
      apply = false;
      continue;
    }
    if (arg.startsWith("--only=")) {
      const v = arg.slice("--only=".length).toLowerCase();
      if (v !== "corporate" && v !== "facility" && v !== "all") {
        throw new Error(`Unknown --only=${v} (use corporate, facility, or all)`);
      }
      only = v;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`Unknown flag: ${arg}`);
    positional.push(arg);
  }
  return { help: false as const, apply, only, root: positional[0] };
}

function sha256File(absPath: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(absPath)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

function matchFacility(
  hint: string | null,
  facilities: { id: string; name: string }[],
): { id: string; name: string } | null {
  if (!hint) return null;
  const exact = facilities.find((f) => f.name.toLowerCase() === hint.toLowerCase());
  if (exact) return exact;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  const n = norm(hint);
  return facilities.find((f) => norm(f.name) === n) ?? null;
}

type Recorded = {
  id: string;
  filename: string;
  mime_type: string;
  label: string;
};

async function applyPlan(root: string, kits: PlannedKit[]) {
  loadEnvConfig(process.cwd());
  if (!process.env.DATABASE_URL) {
    throw new Error("Missing DATABASE_URL. Copy .env.example to .env.local.");
  }
  // Originals go to R2 only; the image engine makes every picture (lib/original-intake-rules.ts).
  // Nothing is sent to Cloudinary (Cloudinary removal, Nov 2026).
  const { intakeBuffer, intakeState } = await import("../lib/original-intake");
  const intake = await intakeState();
  if (!intake.r2Originals) throw new Error("Missing R2 env (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).");
  console.log("Originals: R2. Previews and sizes: the image engine.");

  const { findAssetsByContentSha256, insertAsset, listFacilities } = await import(
    "../lib/assets"
  );
  const { attachVariant, createCoreKit, getAssetCoreMembership, getCoreKitByName, kitFromUploadBatch } =
    await import("../lib/core-kits");
  const { isSvgMime } = await import("../lib/core-download");
  const facilities = await listFacilities();

  const uploadBatchId = randomUUID();
  let createdKits = 0;
  let reusedKits = 0;
  let uploaded = 0;
  let attachedExisting = 0;
  let skippedDup = 0;

  for (const kit of kits) {
    const facility = matchFacility(kit.facilityHint, facilities);
    if (kit.facilityHint && !facility) {
      console.warn(`  No facilities row matched "${kit.facilityHint}" — assets go unassigned.`);
    }
    const facilityIds = facility ? [facility.id] : [];

    let existing = await getCoreKitByName(kit.name);
    const recorded: Recorded[] = [];

    await mapPool(kit.files, 3, async (file: PlannedFile) => {
      const abs = join(root, file.relPath);
      const hash = await sha256File(abs);
      const hits = await findAssetsByContentSha256([hash]);
      const hit = hits[hash];
      if (hit) {
        const membership = await getAssetCoreMembership(hit.id);
        if (membership) {
          skippedDup += 1;
          console.log(`  skip hash-in-kit  ${file.relPath}  (${membership.kit_name})`);
          return;
        }
        if (existing) {
          try {
            await attachVariant(existing.id, hit.id, file.label);
            attachedExisting += 1;
            console.log(`  attach existing  ${file.label}  ${file.relPath}`);
          } catch (err) {
            console.warn(`  attach failed  ${file.relPath}: ${err instanceof Error ? err.message : err}`);
          }
          return;
        }
        recorded.push({
          id: hit.id,
          filename: hit.filename,
          mime_type: hit.mime_type,
          label: file.label,
        });
        attachedExisting += 1;
        return;
      }

      const id = randomUUID();
      const mime = mimeFromFilename(file.filename);
      const size = statSync(abs).size;
      try {
        const bytes = readFileSync(abs);
        const stored = await intakeBuffer(intake, { slotId: id, bytes, mime, filename: file.filename });
        await insertAsset({
          id,
          cloudinaryPublicId: stored.cloudinaryPublicId,
          cloudinaryUrl: stored.cloudinaryUrl,
          filename: file.filename,
          mimeType: mime,
          fileSizeBytes: size,
          facilityIds,
          uploadedBy: "core-folder-import",
          tags: [],
          source: "manual",
          status: "approved",
          contentSha256: hash,
          width: stored.width,
          height: stored.height,
          hasAlpha: stored.hasAlpha,
          uploadBatchId,
          original: stored.original,
        });
        recorded.push({
          id,
          filename: file.filename,
          mime_type: mime,
          label: file.label,
        });
        uploaded += 1;
        console.log(`  uploaded  ${file.label}  ${file.relPath}`);
      } catch (err) {
        console.warn(`  upload failed  ${file.relPath}: ${err instanceof Error ? err.message : err}`);
      }
    });

    if (recorded.length === 0) {
      if (existing) reusedKits += 1;
      continue;
    }

    if (!existing) {
      const ordered = sortByCoverPreference(recorded);
      const tintable = ordered.some((a) => isSvgMime(a.mime_type, a.filename));
      const created = await createCoreKit(
        kitFromUploadBatch({
          name: kit.name,
          assets: ordered,
          tintable,
        }),
      );
      existing = created;
      createdKits += 1;
      console.log(`  created kit  ${created.name}  (${created.id})`);
    } else {
      for (const row of recorded) {
        try {
          await attachVariant(existing.id, row.id, row.label);
        } catch (err) {
          console.warn(`  attach failed  ${row.filename}: ${err instanceof Error ? err.message : err}`);
        }
      }
      reusedKits += 1;
      console.log(`  updated kit  ${existing.name}  (${existing.id})`);
    }
  }

  console.log(
    `\nDone. created kits: ${createdKits}  reused kits: ${reusedKits}  uploaded: ${uploaded}  attached existing: ${attachedExisting}  skipped dups: ${skippedDup}`,
  );
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (args.help || !("root" in args) || !args.root) {
    console.log(USAGE);
    if (!args.help && !("root" in args && args.root)) process.exitCode = 1;
    return;
  }

  const root = resolve(args.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    console.error(`Not a directory: ${root}`);
    process.exitCode = 1;
    return;
  }

  const walked = walkImportTree(root);
  const plan = planCoreImport(walked.files, { only: args.only });
  console.log(`Root: ${root}`);
  console.log(`Mode: ${args.apply ? "apply (approved)" : "dry-run"}`);
  if (args.only !== "all") console.log(`Only: ${args.only}`);
  console.log(`Tree: ${basename(root)}`);
  console.log(formatPlan(plan, walked.skippedFolders));

  if (!args.apply) {
    console.log("\nDry-run only. Re-run with --apply to upload and write kits.");
    return;
  }

  if (plan.kits.length === 0) {
    console.log("Nothing to import.");
    return;
  }

  await applyPlan(root, plan.kits);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
