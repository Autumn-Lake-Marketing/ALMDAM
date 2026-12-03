/**
 * One-time review-queue cleanup. Every file waiting for review (pending) except the 2 most
 * recently uploaded is marked deleted: archived, every stored copy removed from Cloudinary,
 * Cloudflare R2, and Supabase Storage for every version, then purged_at set and `asset.delete`
 * written to Activity (actor system:review-queue-cleanup). Same steps as an admin delete
 * (lib/asset-delete.ts), so a later upload of the same bytes is still flagged as a duplicate.
 *
 *   npm run cleanup:review-queue                       # dry run (default): prints the list, changes nothing
 *   npm run cleanup:review-queue -- --out preview.md   # dry run, also writes the list as Markdown
 *   npm run cleanup:review-queue -- --apply --expect N # deletes; N must equal the dry-run count
 *
 * The dry run reads inside a READ ONLY transaction. --apply re-lists the queue, refuses when the
 * count differs from --expect, and re-checks each file under a row lock (still pending, not in a
 * Core kit, not already deleted) before deleting anything. Re-running after a partial failure
 * picks up only what is left.
 *
 * Needs DATABASE_URL. --apply also needs the Cloudinary, R2, and Supabase service-role vars.
 * Prints ids, file names, uploaders, and which stores hold copies; never keys or storage paths.
 */
import { writeFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import type { PoolClient } from "pg";

const USAGE = `Usage: npm run cleanup:review-queue -- [--out FILE] [--apply --expect N]

(no flags)   dry run: list what would be deleted and what is kept; nothing changes
--out FILE   also write the dry-run list as Markdown to FILE
--apply      delete for real (needs --expect)
--expect N   the count the dry run printed; --apply refuses if the queue changed`;

function flagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

type Row = {
  id: string;
  filename: string;
  status: string;
  uploaded_by: string | null;
  created_at: string;
  cloudinary_public_id: string | null;
  mime_type: string | null;
  original_storage: string | null;
  original_storage_path: string | null;
  keep_rejected: string | null;
  purged_at: string | null;
};

type VersionRow = Omit<Row, "id" | "filename" | "status" | "uploaded_by" | "created_at" | "keep_rejected" | "purged_at"> & {
  asset_id: string;
};

async function listQueue(client: Pick<PoolClient, "query">) {
  const { rows } = await client.query<Row>(
    `select a.id::text as id, a.filename, a.status::text as status, a.uploaded_by,
            to_char(a.created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as created_at,
            a.cloudinary_public_id, a.mime_type,
            (to_jsonb(a)->>'original_storage') as original_storage,
            (to_jsonb(a)->>'original_storage_path') as original_storage_path,
            (to_jsonb(a)->>'keep_rejected') as keep_rejected,
            (to_jsonb(a)->>'purged_at') as purged_at
       from asset_library.assets a
      where a.status = 'pending'
      order by a.created_at desc, a.id desc`,
  );
  const ids = rows.map((row) => row.id);
  const [{ rows: versions }, { rows: kits }] = await Promise.all([
    client.query<VersionRow>(
      `select v.asset_id::text as asset_id, v.cloudinary_public_id, v.mime_type,
              (to_jsonb(v)->>'original_storage') as original_storage,
              (to_jsonb(v)->>'original_storage_path') as original_storage_path
         from asset_library.asset_versions v
        where v.asset_id = any($1::uuid[])`,
      [ids],
    ),
    client.query<{ asset_id: string; kit_name: string }>(
      `select v.asset_id::text as asset_id, k.name as kit_name
         from asset_library.core_kit_variants v
         join asset_library.core_kits k on k.id = v.kit_id
        where v.asset_id = any($1::uuid[])`,
      [ids],
    ),
  ]);
  const ref = (row: Pick<Row, "cloudinary_public_id" | "mime_type" | "original_storage" | "original_storage_path">) => ({
    cloudinaryPublicId: row.cloudinary_public_id,
    mimeType: row.mime_type,
    originalStorage: row.original_storage,
    originalPath: row.original_storage_path,
  });
  const kitByAsset = new Map(kits.map((kit) => [kit.asset_id, kit.kit_name]));
  return rows.map((row) => {
    const mine = versions.filter((version) => version.asset_id === row.id);
    return {
      id: row.id,
      filename: row.filename,
      status: row.status,
      createdAt: row.created_at,
      uploadedBy: row.uploaded_by,
      keepRejected: row.keep_rejected === "true",
      purgedAt: row.purged_at,
      coreKitName: kitByAsset.get(row.id) ?? null,
      files: [ref(row), ...mine.map(ref)],
      versions: mine.length,
    };
  });
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const apply = process.argv.includes("--apply");
  const rawExpect = flagValue("--expect");
  if (process.argv.includes("--expect") && !/^\d+$/.test(rawExpect ?? "")) {
    console.error(`--expect must be a non-negative integer.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const out = flagValue("--out");
  loadEnvConfig(process.cwd());

  const { db } = await import("../lib/db");
  const { applyGuard, planReviewQueueCleanup, previewTable, REVIEW_CLEANUP_ACTOR, REVIEW_CLEANUP_KEEP } = await import(
    "../lib/review-queue-cleanup"
  );
  try {
    const client = await db().connect();
    let files: Awaited<ReturnType<typeof listQueue>>;
    try {
      await client.query("begin transaction read only");
      files = await listQueue(client);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    const plan = planReviewQueueCleanup(files, REVIEW_CLEANUP_KEEP);
    const blocked = plan.remove.filter((item) => item.refusal).length;

    console.log(`CLEANUP COUNT: ${plan.remove.length}`);
    console.log(`Pending files: ${plan.keep.length + plan.remove.length}. Kept (newest ${REVIEW_CLEANUP_KEEP}): ${plan.keep.length}.`);
    if (blocked > 0) console.log(`Of the ${plan.remove.length}, ${blocked} would be skipped (reason in the list).`);
    const markdown = [
      `## Kept (${plan.keep.length})`,
      "",
      previewTable(plan.keep),
      "",
      `## Marked deleted (${plan.remove.length})`,
      "",
      previewTable(plan.remove),
      "",
    ].join("\n");
    console.log("");
    console.log(markdown);
    if (out) {
      writeFileSync(out, markdown);
      console.log(`Wrote ${out}`);
    }

    if (!apply) {
      console.log("Dry run: nothing was changed. To delete, run again with --apply --expect " + plan.remove.length);
      return;
    }
    const refused = applyGuard(plan, rawExpect ? Number(rawExpect) : null);
    if (refused) {
      console.error(refused);
      process.exitCode = 1;
      return;
    }

    const { deleteAssetStoredCopies } = await import("../lib/asset-delete");
    let done = 0;
    const failed: { id: string; reason: string }[] = [];
    for (const item of plan.remove) {
      if (item.refusal) {
        failed.push({ id: item.file.id, reason: item.refusal });
        continue;
      }
      const outcome = await deleteAssetStoredCopies(item.file.id, { id: null, email: REVIEW_CLEANUP_ACTOR }, { onlyStatus: "pending" });
      if (outcome.ok) {
        done += 1;
        console.log(`deleted ${item.file.id}`);
      } else {
        failed.push({ id: item.file.id, reason: outcome.reason });
        console.log(`failed  ${item.file.id}: ${outcome.reason}`);
      }
    }
    console.log(`Deleted ${done} of ${plan.remove.length}. Failed or skipped ${failed.length}.`);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await db().end().catch(() => undefined);
  }
}

void main();
