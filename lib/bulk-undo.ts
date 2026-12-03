/**
 * Pure undo rules, plus the database reversal for one bulk batch.
 * Undo inserts a new bulk.undo row. It does not update audit_log.
 */

import { hasRole } from "./auth-rules";
import { can, type Access } from "./access-grant-rules";
import type { PoolClient } from "pg";
import { buildAuditSummary, insertAuditRows, logAudit } from "./audit";
import type { BulkResult } from "./bulk";
import { emptyBulkResult } from "./bulk";

export const UNDO_WINDOW_MS = 15 * 60 * 1000;

export const UNDOABLE_ACTIONS = [
  "bulk.add_tags",
  "bulk.remove_tags",
  "bulk.archive",
  "bulk.add_to_collection",
] as const;

export type UndoableAction = (typeof UNDOABLE_ACTIONS)[number];

export function isUndoableAction(value: string): value is UndoableAction {
  return (UNDOABLE_ACTIONS as readonly string[]).includes(value);
}

/** Undoing a tag change is a tag change: Approvers and Admins only by default, like making it. */
export function minRoleForUndo(action: UndoableAction): "contributor" | "approver" {
  return action === "bulk.add_to_collection" ? "contributor" : "approver";
}

/**
 * Who may undo a batch: whoever may make that change. Tag batches need Edit tags (Approvers and
 * Admins by default, or an access grant); archive needs Approver; collection adds Contributor.
 */
export function canUndoBatch(action: UndoableAction, access: Access): boolean {
  if (action === "bulk.add_tags" || action === "bulk.remove_tags") return can(access, "edit_tags");
  return hasRole(access.role, minRoleForUndo(action));
}

export function sameInstant(left: unknown, right: unknown): boolean {
  const a = toMillis(left);
  const b = toMillis(right);
  return a != null && b != null && a === b;
}

function toMillis(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

export function undoAccess(input: {
  actorEmail: string | null;
  requesterEmail: string;
  requesterIsAdmin: boolean;
  occurredAt: Date;
  now: Date;
  alreadyUndone: boolean;
}): { ok: true } | { ok: false; status: number; error: string } {
  if (input.alreadyUndone) {
    return { ok: false, status: 409, error: "That change was already undone." };
  }
  const age = input.now.getTime() - input.occurredAt.getTime();
  if (age > UNDO_WINDOW_MS) {
    return { ok: false, status: 409, error: "Undo is only available for 15 minutes." };
  }
  const actor = (input.actorEmail ?? "").trim().toLowerCase();
  const requester = input.requesterEmail.trim().toLowerCase();
  if (!input.requesterIsAdmin && (!actor || actor !== requester)) {
    return { ok: false, status: 403, error: "You can only undo your own changes." };
  }
  return { ok: true };
}

export function tagNames(before: unknown): string[] {
  if (!before || typeof before !== "object" || !("tags" in before)) return [];
  const tags = (before as { tags?: unknown }).tags;
  if (!Array.isArray(tags)) return [];
  return tags.map((tag) => String(tag).trim()).filter(Boolean);
}

export function collectionIdFromBefore(before: unknown): string | null {
  if (!before || typeof before !== "object" || !("collection_id" in before)) return null;
  const id = (before as { collection_id?: unknown }).collection_id;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

type ArchiveBefore = {
  status: string;
  approved_at: string | null;
  approved_by: string | null;
  rejection_reason: string | null;
  rejected_at: string | null;
  rejected_by: string | null;
  restriction_reason: string | null;
  restricted_at: string | null;
  restricted_by: string | null;
  updated_at: string;
};

function asText(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  return text || null;
}

export function archiveBefore(value: unknown): ArchiveBefore | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const status = asText(row.status);
  const updated = asText(row.updated_at);
  if (!status || !updated) return null;
  return {
    status,
    approved_at: asText(row.approved_at),
    approved_by: asText(row.approved_by),
    rejection_reason: asText(row.rejection_reason),
    rejected_at: asText(row.rejected_at),
    rejected_by: asText(row.rejected_by),
    restriction_reason: asText(row.restriction_reason),
    restricted_at: asText(row.restricted_at),
    restricted_by: asText(row.restricted_by),
    updated_at: updated,
  };
}

type BatchRow = {
  action: string;
  asset_id: string | null;
  actor_email: string | null;
  occurred_at: Date;
  before: unknown;
};

/** Transaction-scoped advisory lock key for one batch, so two Undo clicks run one after the other. */
export function undoLockKey(batchId: string): string {
  return `bulk_undo:${batchId.trim().toLowerCase()}`;
}

/**
 * Reverses one batch in a single transaction. An advisory lock on the batch serialises concurrent
 * Undo clicks; the second one waits, then sees the bulk.undo marker written by the first and gets
 * "already undone". The marker rows commit with the reversal, never after the response.
 */
export async function undoBulkBatch(input: {
  batchId: string;
  requesterEmail: string;
  requesterId: string;
  requesterIsAdmin: boolean;
  now?: Date;
}): Promise<{ status: number; error?: string; result: BulkResult }> {
  const { db } = await import("./db");
  const { isUuid } = await import("./assets");
  if (!isUuid(input.batchId)) {
    return { status: 404, error: "That bulk change was not found.", result: emptyBulkResult() };
  }
  const client = await db().connect();
  let action: UndoableAction;
  const result = emptyBulkResult();
  try {
    await client.query("begin");
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [undoLockKey(input.batchId)]);
    const { rows } = await client.query<BatchRow>(
      `select action, asset_id::text as asset_id, actor_email, occurred_at, before
         from asset_library.audit_log
        where batch_id = $1::uuid
          and action = any($2::text[])
        order by id`,
      [input.batchId, [...UNDOABLE_ACTIONS]],
    );
    if (rows.length === 0) {
      await client.query("rollback");
      return { status: 404, error: "That bulk change was not found.", result: emptyBulkResult() };
    }
    const actions = [...new Set(rows.map((row) => row.action))];
    if (actions.length !== 1 || !isUndoableAction(actions[0])) {
      await client.query("rollback");
      return { status: 400, error: "That bulk change cannot be undone.", result: emptyBulkResult() };
    }
    action = actions[0];
    const undone = await client.query(
      `select 1 from asset_library.audit_log
        where action = 'bulk.undo' and after->>'undoes_batch' = $1
        limit 1`,
      [input.batchId],
    );
    const occurredAt = rows.reduce(
      (min, row) => (row.occurred_at < min ? row.occurred_at : min),
      rows[0].occurred_at,
    );
    const access = undoAccess({
      actorEmail: rows[0].actor_email,
      requesterEmail: input.requesterEmail,
      requesterIsAdmin: input.requesterIsAdmin,
      occurredAt,
      now: input.now ?? new Date(),
      alreadyUndone: (undone.rowCount ?? 0) > 0,
    });
    if (!access.ok) {
      await client.query("rollback");
      return { status: access.status, error: access.error, result: emptyBulkResult() };
    }

    for (const row of rows) {
      if (!row.asset_id) continue;
      // One savepoint per asset: a failure is listed and does not undo the others.
      await client.query("savepoint undo_one");
      try {
        const reversed = await reverseOne(client, action, row.asset_id, row.before);
        if (reversed.ok) {
          await client.query("release savepoint undo_one");
          result.ok.push(row.asset_id);
        } else {
          await client.query("rollback to savepoint undo_one");
          result.failed.push({ id: row.asset_id, reason: reversed.reason });
        }
      } catch (error) {
        await client.query("rollback to savepoint undo_one");
        const reason = error instanceof Error && error.message ? error.message : "Could not undo this asset.";
        result.failed.push({ id: row.asset_id, reason });
      }
    }

    if (result.ok.length > 0) {
      await insertAuditRows(
        client,
        result.ok.map((assetId) => ({
          actorUserId: input.requesterId,
          actorEmail: input.requesterEmail,
          action: "bulk.undo" as const,
          entityType: "asset" as const,
          entityId: assetId,
          assetId,
          batchId: input.batchId,
          summary: buildAuditSummary({ action: "bulk.undo", actorEmail: input.requesterEmail }),
          after: { undoes_batch: input.batchId },
        })),
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (result.ok.length > 0 && action === "bulk.archive") {
    logAudit(
      result.ok.map((assetId) => ({
        actorUserId: input.requesterId,
        actorEmail: input.requesterEmail,
        action: "asset.restore" as const,
        entityType: "asset" as const,
        entityId: assetId,
        assetId,
        summary: buildAuditSummary({ action: "asset.restore", actorEmail: input.requesterEmail }),
      })),
    );
  }
  return { status: 200, result };
}

type UndoClient = Pick<PoolClient, "query">;

async function reverseOne(
  client: UndoClient,
  action: UndoableAction,
  assetId: string,
  before: unknown,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (action === "bulk.add_tags") {
    await removeTags(client, assetId, tagNames(before));
    return { ok: true };
  }
  if (action === "bulk.remove_tags") {
    await addTags(client, assetId, tagNames(before));
    return { ok: true };
  }
  if (action === "bulk.add_to_collection") {
    const collectionId = collectionIdFromBefore(before);
    if (!collectionId) return { ok: false, reason: "This row did not record a collection." };
    await client.query(
      `delete from asset_library.collection_assets where collection_id = $1::uuid and asset_id = $2::uuid`,
      [collectionId, assetId],
    );
    return { ok: true };
  }
  const prior = archiveBefore(before);
  if (!prior) return { ok: false, reason: "This row did not record the previous status." };
  const { rows } = await client.query<{ updated_at: Date }>(
    `select updated_at from asset_library.assets where id = $1::uuid for update`,
    [assetId],
  );
  const current = rows[0];
  if (!current) return { ok: false, reason: "Not found" };
  if (!sameInstant(current.updated_at, prior.updated_at)) {
    return { ok: false, reason: "The asset changed after it was archived." };
  }
  const { rowCount } = await client.query(
    `update asset_library.assets
        set status = $2::asset_library.asset_status,
            approved_at = $3,
            approved_by = $4,
            rejection_reason = $5,
            rejected_at = $6,
            rejected_by = $7,
            restriction_reason = $8,
            restricted_at = $9,
            restricted_by = $10
      where id = $1::uuid
        and updated_at = $11::timestamptz`,
    [
      assetId,
      prior.status,
      prior.approved_at,
      prior.approved_by,
      prior.rejection_reason,
      prior.rejected_at,
      prior.rejected_by,
      prior.restriction_reason,
      prior.restricted_at,
      prior.restricted_by,
      current.updated_at,
    ],
  );
  if (!rowCount) return { ok: false, reason: "The asset changed after it was archived." };
  return { ok: true };
}

async function addTags(client: UndoClient, assetId: string, tags: string[]): Promise<void> {
  for (const name of tags) {
    const { rows } = await client.query<{ id: string }>(
      `with ins as (
         insert into asset_library.descriptive_tags (name) values ($1)
         on conflict (lower(name)) do nothing
         returning id
       )
       select id from ins
       union all
       select id from asset_library.descriptive_tags where lower(name) = lower($1)
       limit 1`,
      [name],
    );
    await client.query(
      `insert into asset_library.asset_descriptive_tags (asset_id, descriptive_tag_id)
       values ($1, $2) on conflict do nothing`,
      [assetId, rows[0].id],
    );
  }
}

async function removeTags(client: UndoClient, assetId: string, tags: string[]): Promise<void> {
  if (tags.length === 0) return;
  await client.query(
    `delete from asset_library.asset_descriptive_tags adt
      using asset_library.descriptive_tags t
      where adt.descriptive_tag_id = t.id
        and adt.asset_id = $1::uuid
        and lower(t.name) = any($2::text[])`,
    [assetId, tags.map((tag) => tag.toLowerCase())],
  );
}
