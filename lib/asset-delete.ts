import "server-only";

import type { PoolClient } from "pg";
import { buildAuditSummary, insertAuditRows } from "./audit";
import { coreMembershipsForAssets } from "./core-kits";
import { db } from "./db";
import { isUuid } from "./assets";
import { planAssetDelete, type DeleteCandidate, type DeletePlan } from "./mcp-admin-rules";
import { isMissingRelation } from "./pg-errors";
import { deleteTarget, sweepDeletedFileCopies } from "./rejected-purge-db";
import type { PurgeFileRef, PurgeTarget } from "./rejected-purge";
import { backfillKeyFor } from "./r2-originals-rules";
import { r2Configured } from "./r2";

/**
 * Admin delete of a file's stored copies (the AI connector's delete_assets). It removes exactly
 * what the rejected-file cleanup removes, with the same delete calls (lib/rejected-purge-db.ts):
 * every stored original (Cloudflare R2 or Supabase Storage) for every version, every copy the
 * image engine made of it in R2, and its Core tint sources. Cloudinary is never called (Cloudinary
 * removal, Nov 2026), whether or not CLOUDINARY_* is set or Cloudinary answers. The library row, its content hash, links to photo releases, and Activity stay, so a
 * later upload of the same bytes is still flagged as a duplicate.
 *
 * Steps for one file: (1) in a transaction, lock the row, re-check it (not kept, not in a Core
 * kit, not already deleted) and take it out of the library (Archived, approval and restriction
 * cleared, as Archive does; a rejected file stays Rejected); (2) delete each stored copy;
 * (3) only when every copy is gone, set purged_at and write asset.delete in one transaction.
 * A copy that fails leaves the file archived and not marked deleted, so it can be tried again.
 *
 * Step 3 re-reads the R2 keys under the row lock: any key recorded after step 1 (a writer that
 * records an original under the same lock) is deleted before the file is marked deleted. After
 * that, each version's key from the retired Cloudinary → R2 copy (backfillKeyFor in
 * lib/r2-originals-rules.ts; a missing object counts as gone) is deleted once more, so an
 * original that tool copied does not live on in R2.
 */

export type DeleteInfo = DeleteCandidate & { id: string; filename: string; versions: number };

type Row = {
  id: string;
  filename: string;
  status: string;
  uploaded_by: string | null;
  cloudinary_public_id: string | null;
  mime_type: string | null;
  original_storage: string | null;
  original_storage_path: string | null;
  keep_rejected: string | null;
  purged_at: string | null;
};

type VersionRow = {
  asset_id: string;
  cloudinary_public_id: string | null;
  mime_type: string | null;
  original_storage: string | null;
  original_storage_path: string | null;
};

function ref(row: Pick<Row, "cloudinary_public_id" | "mime_type" | "original_storage" | "original_storage_path">): PurgeFileRef {
  return {
    cloudinaryPublicId: row.cloudinary_public_id,
    mimeType: row.mime_type,
    originalStorage: row.original_storage,
    originalPath: row.original_storage_path,
  };
}

const ASSET_COLUMNS = `a.id::text as id, a.filename, a.status::text as status, a.uploaded_by,
            a.cloudinary_public_id, a.mime_type,
            (to_jsonb(a)->>'original_storage') as original_storage,
            (to_jsonb(a)->>'original_storage_path') as original_storage_path,
            (to_jsonb(a)->>'keep_rejected') as keep_rejected,
            (to_jsonb(a)->>'purged_at') as purged_at`;

async function loadRows(client: Pick<PoolClient, "query">, ids: readonly string[], lock: boolean): Promise<Map<string, DeleteInfo>> {
  const { rows } = await client.query<Row>(
    `select ${ASSET_COLUMNS} from asset_library.assets a where a.id = any($1::uuid[])${lock ? " for update" : ""}`,
    [ids],
  );
  const out = new Map<string, DeleteInfo>();
  if (rows.length === 0) return out;
  const [{ rows: versions }, kits] = await Promise.all([
    client.query<VersionRow>(
      `select v.asset_id::text as asset_id, v.cloudinary_public_id, v.mime_type,
              (to_jsonb(v)->>'original_storage') as original_storage,
              (to_jsonb(v)->>'original_storage_path') as original_storage_path
         from asset_library.asset_versions v
        where v.asset_id = any($1::uuid[])`,
      [rows.map((row) => row.id)],
    ),
    coreMembershipsForAssets(rows.map((row) => row.id)),
  ]);
  for (const row of rows) {
    const mine = versions.filter((version) => version.asset_id === row.id);
    out.set(row.id, {
      id: row.id,
      filename: row.filename,
      status: row.status,
      keepRejected: row.keep_rejected === "true",
      purgedAt: row.purged_at,
      uploadedBy: row.uploaded_by,
      coreKitName: kits[row.id]?.kit_name ?? null,
      files: [ref(row), ...mine.map(ref)],
      versions: mine.length,
    });
  }
  return out;
}

/** What delete would do to each file, without changing anything. */
export async function loadDeleteCandidates(ids: readonly string[]): Promise<Map<string, DeleteInfo>> {
  const valid = [...new Set(ids.filter((id) => isUuid(id)))];
  if (valid.length === 0) return new Map();
  return loadRows(db(), valid, false);
}

export type DeleteOutcome = { ok: true; status: "rejected" | "archived" } | { ok: false; reason: string };

/** The last sweep of a file being deleted failed: roll back, the file is not marked deleted. */
class SweepFailed extends Error {}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const out = await work(client);
    await client.query("commit");
    return out;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Deletes one file's stored copies. Re-checks the file inside a lock first. `onlyStatus` refuses
 * a file whose status changed since it was listed (the review-queue cleanup passes "pending").
 */
export async function deleteAssetStoredCopies(
  id: string,
  actor: { id: string | null; email: string },
  opts: { onlyStatus?: string } = {},
): Promise<DeleteOutcome> {
  let plan: DeletePlan;
  let before: DeleteInfo | undefined;
  let versionIds: string[] = [];
  try {
    const taken = await inTransaction(async (client) => {
      const info = (await loadRows(client, [id], true)).get(id);
      if (!info) return { plan: { ok: false, reason: "No file has that id." } as DeletePlan, info, versionIds: [] as string[] };
      if (opts.onlyStatus && info.status !== opts.onlyStatus) {
        return { plan: { ok: false, reason: `It is no longer ${opts.onlyStatus}.` } as DeletePlan, info, versionIds: [] as string[] };
      }
      const next = planAssetDelete(info);
      if (next.ok && info.status !== next.nextStatus) {
        await client.query(
          `update asset_library.assets
              set status = 'archived',
                  approved_at = null, approved_by = null,
                  rejection_reason = null, rejected_at = null, rejected_by = null,
                  restriction_reason = null, restricted_at = null, restricted_by = null
            where id = $1::uuid`,
          [id],
        );
      }
      const { rows: versions } = await client.query<{ id: string }>(
        `select id::text as id from asset_library.asset_versions where asset_id = $1::uuid`,
        [id],
      );
      return { plan: next, info, versionIds: versions.map((row) => row.id) };
    });
    plan = taken.plan;
    before = taken.info;
    versionIds = taken.versionIds;
  } catch (error) {
    if (isMissingRelation(error)) return { ok: false, reason: "Deleting files needs the rejected-file migration (purged_at). Ask the Director to apply it." };
    throw error;
  }
  if (!plan.ok || !before) return { ok: false, reason: plan.ok ? "No file has that id." : plan.reason };

  const failedReason =
    plan.nextStatus === "archived"
      ? "Some stored copies could not be deleted. The file is archived and out of the library; try again later."
      : "Some stored copies could not be deleted. Try again later.";
  // R2 originals recorded at step 1 and deleted here. A key recorded later (by the copy) is not
  // in this set, so step 3 finds it.
  const handled = new Set<string>();
  // The Core tint sources kept in R2 for this file are deleted only by the last sweep, under the
  // row lock: a swatch size is found by hashing its tint source, so the source must still be
  // there for any size written before then.
  for (const target of plan.targets) {
    if ((await deleteTarget(target)) === "failed") return { ok: false, reason: failedReason };
    if (target.kind === "r2") handled.add(target.key);
  }

  let marked = false;
  for (let round = 0; ; round++) {
    let step: { added: string[] } | { marked: boolean };
    try {
      step = await inTransaction(async (client): Promise<{ added: string[] } | { marked: boolean }> => {
        // Lock the row (the copy's record step takes the same lock) and look for an R2 original
        // recorded after step 1. If there is one, delete it first, then come back.
        await client.query(`select 1 from asset_library.assets where id = $1::uuid for update`, [id]);
        const { rows: keys } = await client.query<{ key: string }>(
          `select (to_jsonb(a)->>'original_storage_path') as key from asset_library.assets a
            where a.id = $1::uuid and (to_jsonb(a)->>'original_storage') = 'r2'
           union
           select (to_jsonb(v)->>'original_storage_path') from asset_library.asset_versions v
            where v.asset_id = $1::uuid and (to_jsonb(v)->>'original_storage') = 'r2'`,
          [id],
        );
        const added = keys.map((row) => row.key).filter((key) => key && !handled.has(key));
        if (added.length > 0) return { added };
        const { rows } = await client.query<{ id: string }>(
          `update asset_library.assets set purged_at = now()
            where id = $1::uuid and purged_at is null
            returning id::text as id`,
          [id],
        );
        if (!rows[0]) return { marked: false };
        // The last sweep, while this transaction holds the row: sizes made since step 2 go too
        // (every engine write is guarded, lib/live-write.ts). A failure rolls back, so the file is not marked deleted.
        const sweep = await sweepDeletedFileCopies([...handled].map((key) => ({ kind: "r2" as const, key })), id);
        if (sweep === "failed") throw new SweepFailed();
        await insertAuditRows(client, {
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: "asset.delete",
          entityType: "asset",
          entityId: id,
          assetId: id,
          before: { status: before?.status ?? null },
          after: { status: plan.ok ? plan.nextStatus : null, copies: plan.ok ? plan.targets.length : 0 },
          summary: buildAuditSummary({ action: "asset.delete", actorEmail: actor.email }),
        });
        return { marked: true };
      });
    } catch (error) {
      if (error instanceof SweepFailed) return { ok: false, reason: failedReason };
      throw error;
    }
    if ("marked" in step) {
      marked = step.marked;
      break;
    }
    if (round >= 2) return { ok: false, reason: failedReason };
    for (const key of step.added) {
      if ((await deleteTarget({ kind: "r2", key })) === "failed") return { ok: false, reason: failedReason };
      handled.add(key);
    }
  }
  if (!marked) return { ok: false, reason: "Its stored copies were already deleted." };
  // The copy cannot write or record this file any more: remove anything it wrote at its keys
  // without recording it. Only when R2 is set up (without it nothing was copied there).
  // A copy writing this file held its asset row FOR SHARE until its object existed, so step 3
  // only got its lock once any such write had landed.
  if (r2Configured()) {
    const copyKeys: PurgeTarget[] = versionIds.map((versionId) => ({ kind: "r2", key: backfillKeyFor(id, versionId) }));
    for (const target of copyKeys) {
      let outcome = await deleteTarget(target);
      for (let retry = 0; outcome === "failed" && retry < 2; retry++) outcome = await deleteTarget(target);
      if (outcome === "failed") console.warn("[asset-delete] could not check a version's Cloudinary-copy key in R2 after a delete", id);
    }
  }
  return { ok: true, status: plan.nextStatus };
}
