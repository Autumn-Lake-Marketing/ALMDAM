import "server-only";
import { buildAuditSummary, insertAuditRows, logAudit } from "./audit";
import { db } from "./db";
import { getFeatureFlag } from "./feature-flags";
import { removeStoredOriginal } from "./original-storage";
import { isMissingRelation } from "./pg-errors";
import { deleteDerivedPrefix, deleteObject, deleteTintPrefix, R2Error, r2Configured } from "./r2";
import { tintPrefix } from "./r2-plan";
import { createHash } from "node:crypto";
import { bytesSourceId, derivedPrefix } from "./image-ops";
import {
  REJECTED_PURGE_AFTER_DAYS,
  REJECTED_PURGE_BATCH,
  collectPurgeTargets,
  type PurgeFileRef,
  type PurgeTarget,
} from "./rejected-purge";

const ACTOR = "system:rejected-cleanup";
const BUDGET_MS = 45_000;
const MAX_ASSETS = 100;

export type RejectedCleanupReport = {
  enabled: boolean;
  purged: number;
  failed: number;
  skipped: number;
  remaining: number;
};

type CandidateRow = {
  id: string;
  cloudinary_public_id: string;
  mime_type: string;
  original_storage: string | null;
  original_storage_path: string | null;
};

type VersionRow = CandidateRow & { asset_id: string };

function fileRef(row: {
  cloudinary_public_id: string | null;
  mime_type: string | null;
  original_storage: string | null;
  original_storage_path: string | null;
}): PurgeFileRef {
  return {
    cloudinaryPublicId: row.cloudinary_public_id,
    mimeType: row.mime_type,
    originalStorage: row.original_storage,
    originalPath: row.original_storage_path,
  };
}

async function columnsReady(): Promise<boolean> {
  const { rows } = await db().query<{ ok: boolean }>(
    `select exists (
       select 1
         from information_schema.columns
        where table_schema = 'asset_library'
          and table_name = 'assets'
          and column_name = 'purged_at'
     ) as ok`,
  );
  return rows[0]?.ok === true;
}

async function loadBatch(skip: readonly string[]): Promise<Map<string, PurgeFileRef[]>> {
  const params: unknown[] = [REJECTED_PURGE_AFTER_DAYS, REJECTED_PURGE_BATCH];
  let skipSql = "";
  if (skip.length > 0) {
    params.push(skip);
    skipSql = `and not (a.id = any($${params.length}::uuid[]))`;
  }
  const { rows } = await db().query<CandidateRow>(
    `select a.id::text as id,
            a.cloudinary_public_id,
            a.mime_type,
            (to_jsonb(a)->>'original_storage') as original_storage,
            (to_jsonb(a)->>'original_storage_path') as original_storage_path
       from asset_library.assets a
      where a.status = 'rejected'
        and a.keep_rejected = false
        and a.purged_at is null
        and a.rejected_at is not null
        and a.rejected_at <= now() - ($1::int * interval '1 day')
        ${skipSql}
      order by a.rejected_at, a.id
      limit $2`,
    params,
  );
  const byId = new Map<string, PurgeFileRef[]>();
  for (const row of rows) byId.set(row.id, [fileRef(row)]);
  if (byId.size === 0) return byId;
  const { rows: versions } = await db().query<VersionRow>(
    `select v.asset_id::text as asset_id,
            v.cloudinary_public_id,
            v.mime_type,
            (to_jsonb(v)->>'original_storage') as original_storage,
            (to_jsonb(v)->>'original_storage_path') as original_storage_path
       from asset_library.asset_versions v
      where v.asset_id = any($1::uuid[])`,
    [[...byId.keys()]],
  );
  for (const version of versions) {
    const list = byId.get(version.asset_id);
    if (list) list.push(fileRef(version));
  }
  return byId;
}

async function remainingCount(): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.assets a
      where a.status = 'rejected'
        and a.keep_rejected = false
        and a.purged_at is null
        and a.rejected_at is not null
        and a.rejected_at <= now() - ($1::int * interval '1 day')`,
    [REJECTED_PURGE_AFTER_DAYS],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Deletes one stored copy. "gone" also when it was already missing, so a retry after a partial
 * failure finishes the job. Shared with admin deletes (lib/asset-delete.ts). Never calls
 * Cloudinary (Cloudinary removal, Nov 2026): an R2 original goes with every copy the image engine
 * made of it (`derived/<source hash>/`: previews, download sizes, watermarked and restricted
 * copies, Branding palette copies, video previews and posters), then the original itself.
 */
export async function deleteTarget(target: PurgeTarget): Promise<"gone" | "failed"> {
  if (target.kind === "r2") {
    if (!r2Configured()) return "failed";
    try {
      await deleteDerivedPrefix(derivedPrefix(target.key));
    } catch {
      return "failed";
    }
    try {
      await deleteObject(target.key);
      return "gone";
    } catch (error) {
      // Only the original's own delete may say "already missing".
      if (error instanceof R2Error && error.status === 404) return "gone";
      return "failed";
    }
  }
  const outcome = await removeStoredOriginal(target.path);
  return outcome === "gone" ? "gone" : "failed";
}

/** Prefix of the engine copies made from one Core tint source's bytes (`derivedFromBytes`). */
export function tintDerivedPrefix(key: string, bytes: Buffer): string {
  const mime = key.endsWith(".svg") ? "image/svg+xml" : "image/png";
  return derivedPrefix(bytesSourceId(mime, createHash("sha256").update(bytes).digest("hex")));
}

/**
 * Core tint sources made from this file (`tints/<asset id>/`, lib/core-generate.ts) and the
 * swatch sizes the engine made from them. Nothing to do when R2 is not set up (no tint was ever
 * kept there).
 */
export async function deleteAssetTints(assetId: string): Promise<"gone" | "failed"> {
  if (!r2Configured()) return "gone";
  try {
    await deleteTintPrefix(tintPrefix(assetId), tintDerivedPrefix);
    return "gone";
  } catch {
    return "failed";
  }
}

/**
 * The last sweep of a file being deleted, run inside the transaction that sets purged_at, while it
 * holds FOR UPDATE on the row: the engine's copies of its R2 originals and its tints, once more. A
 * size made after the first sweep is removed here: every engine write (page views, downloads, the
 * warm-up, Branding tints) holds FOR KEY SHARE on the row while it writes and is refused once
 * purged_at is set (lib/live-write.ts), so it either lands before this sweep or not at all. A failure answers
 * "failed" and the caller rolls back, so the file is not marked deleted and the next run (or the
 * admin's next try) sweeps again; no copy of a deleted file can be left behind for good.
 */
export async function sweepDeletedFileCopies(targets: readonly PurgeTarget[], assetId: string): Promise<"gone" | "failed"> {
  if (!r2Configured()) return "gone";
  for (const target of targets) {
    if (target.kind !== "r2") continue;
    try {
      await deleteDerivedPrefix(derivedPrefix(target.key));
    } catch {
      return "failed";
    }
  }
  return deleteAssetTints(assetId);
}

/**
 * Sets purged_at only while the row is still a rejected file that is not kept, after the last
 * sweep of its copies in the same transaction (a failed sweep rolls back: "failed").
 */
async function markPurged(id: string, targets: readonly PurgeTarget[]): Promise<"marked" | "skipped" | "failed"> {
  const client = await db().connect();
  try {
    await client.query("begin");
    // Waits for any engine write in flight (it holds FOR KEY SHARE on the row while it writes,
    // lib/live-write.ts).
    await client.query(`select 1 from asset_library.assets where id = $1::uuid for update`, [id]);
    const { rows } = await client.query<{ id: string }>(
      `update asset_library.assets
          set purged_at = now()
        where id = $1::uuid
          and status = 'rejected'
          and keep_rejected = false
          and purged_at is null
          and rejected_at is not null
          and rejected_at <= now() - ($2::int * interval '1 day')
        returning id::text as id`,
      [id, REJECTED_PURGE_AFTER_DAYS],
    );
    if (!rows[0]) {
      await client.query("commit");
      return "skipped";
    }
    if ((await sweepDeletedFileCopies(targets, id)) === "failed") {
      await client.query("rollback");
      return "failed";
    }
    await insertAuditRows(client, {
      actorEmail: ACTOR,
      action: "asset.rejected_purged",
      entityType: "asset",
      entityId: id,
      assetId: id,
      summary: buildAuditSummary({ action: "asset.rejected_purged", actorEmail: ACTOR }),
      after: { days: REJECTED_PURGE_AFTER_DAYS },
    });
    await client.query("commit");
    return "marked";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function stillDue(id: string): Promise<boolean> {
  const { rows } = await db().query<{ ok: boolean }>(
    `select true as ok
       from asset_library.assets
      where id = $1::uuid
        and status = 'rejected'
        and keep_rejected = false
        and purged_at is null
        and rejected_at is not null
        and rejected_at <= now() - ($2::int * interval '1 day')`,
    [id, REJECTED_PURGE_AFTER_DAYS],
  );
  return rows[0]?.ok === true;
}

async function purgeOne(id: string, files: readonly PurgeFileRef[]): Promise<"purged" | "failed" | "skipped"> {
  if (!(await stillDue(id))) return "skipped";
  const collected = collectPurgeTargets(files);
  if (!collected.ok) return "failed";
  for (const target of collected.targets) {
    if ((await deleteTarget(target)) === "failed") return "failed";
  }
  // Tint sources go in the last sweep only (`sweepDeletedFileCopies`, under the row lock): each
  // swatch size is found by hashing its source, so a size written meanwhile is still found.
  const marked = await markPurged(id, collected.targets);
  return marked === "marked" ? "purged" : marked;
}

/**
 * Deletes stored files for rejected assets that have been waiting at least 30 days.
 * One asset at a time, so a failure is retried next run and a success is not repeated.
 * Does nothing when the setting is off. Never updates a row that is not rejected.
 */
export async function runRejectedFileCleanup(): Promise<RejectedCleanupReport> {
  const empty = { enabled: false, purged: 0, failed: 0, skipped: 0, remaining: 0 };
  if (!(await getFeatureFlag("rejected_auto_delete_enabled"))) return empty;
  if (!(await columnsReady())) return { ...empty, enabled: true };

  const started = Date.now();
  const tried: string[] = [];
  let purged = 0;
  let failed = 0;
  let skipped = 0;
  while (tried.length < MAX_ASSETS && Date.now() - started < BUDGET_MS) {
    let batch: Map<string, PurgeFileRef[]>;
    try {
      batch = await loadBatch(tried);
    } catch (error) {
      if (isMissingRelation(error)) return { enabled: true, purged, failed, skipped, remaining: 0 };
      throw error;
    }
    if (batch.size === 0) break;
    for (const [id, files] of batch) {
      if (tried.length >= MAX_ASSETS || Date.now() - started >= BUDGET_MS) break;
      tried.push(id);
      try {
        const outcome = await purgeOne(id, files);
        if (outcome === "purged") purged += 1;
        else if (outcome === "failed") failed += 1;
        else skipped += 1;
      } catch (error) {
        if (isMissingRelation(error)) return { enabled: true, purged, failed, skipped, remaining: 0 };
        console.error("[rejected-cleanup] asset failed");
        failed += 1;
      }
    }
    if (batch.size < REJECTED_PURGE_BATCH) break;
  }
  const remaining = await remainingCount();
  return { enabled: true, purged, failed, skipped, remaining };
}

export async function setRejectedKeep(
  id: string,
  keep: boolean,
  actor: { id: string; email: string },
): Promise<{ ok: true } | { error: string; status: number }> {
  try {
    const { rows } = await db().query<{ id: string }>(
      `update asset_library.assets
          set keep_rejected = $2
        where id = $1::uuid
          and status = 'rejected'
          and purged_at is null
        returning id::text as id`,
      [id, keep],
    );
    if (!rows[0]) {
      const found = await db().query<{ status: string; purged_at: string | null }>(
        `select status::text as status, purged_at::text as purged_at
           from asset_library.assets
          where id = $1::uuid`,
        [id],
      );
      const row = found.rows[0];
      if (!row) return { error: "Not found", status: 404 };
      if (row.purged_at) return { error: "File deleted (rejected).", status: 409 };
      if (row.status !== "rejected") return { error: "Only a rejected file can be kept.", status: 409 };
      return { error: "Could not update this file.", status: 409 };
    }
  } catch (error) {
    if (isMissingRelation(error)) {
      return {
        error: "That setting is not in the database yet. Apply the latest migration, then try again.",
        status: 503,
      };
    }
    throw error;
  }
  const action = keep ? "asset.rejected_kept" : "asset.rejected_keep_cleared";
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action,
    entityType: "asset",
    entityId: id,
    assetId: id,
    summary: buildAuditSummary({ action, actorEmail: actor.email }),
  });
  return { ok: true };
}
