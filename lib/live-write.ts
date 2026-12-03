import "server-only";
import { db } from "./db";

/**
 * The guard every copy made from a file passes before it is written to R2 (engine sizes, Branding
 * tints and the sizes made from them, warmed sizes): the write runs in a short transaction that
 * holds FOR KEY SHARE on the file's row and is refused once the file is deleted. Both deletes
 * (lib/asset-delete.ts, the rejected-file cleanup in lib/rejected-purge-db.ts) take FOR UPDATE,
 * set purged_at, and sweep the file's copies in that same transaction, so a write either lands
 * before that sweep (and is swept) or sees purged_at and is refused: no copy of a deleted file is
 * left in R2. KEY SHARE does not block ordinary updates of the row (approvals, restrictions).
 */

export class FileDeletedError extends Error {
  constructor() {
    super("This file was deleted.");
    this.name = "FileDeletedError";
  }
}

/** Waiting for a delete that holds the row: give up after this and let the write fail. */
const LOCK_WAIT = "3s";
/**
 * Longer than any function may run (`maxDuration` 300 s), so the function ends first and its lock
 * goes with its connection; the session is never cut while a write it guards is still running.
 */
const IDLE_CAP = "330s";

export async function writeWhileLive<T>(assetIds: readonly string[], write: () => Promise<T>): Promise<T> {
  const ids = [...new Set(assetIds.filter(Boolean))];
  if (ids.length === 0) return write();
  const client = await db().connect();
  // A session the server ends (a restart, a cut connection) must fail this write, never crash
  // the process: a checked-out client has no pool listener for its "error" event.
  let broken = false;
  const onError = () => {
    broken = true;
  };
  client.on("error", onError);
  try {
    // One round trip: the transaction and its two limits.
    await client.query(`begin; set local lock_timeout = '${LOCK_WAIT}'; set local idle_in_transaction_session_timeout = '${IDLE_CAP}'`);
    const { rows } = await client.query<{ purged: boolean }>(
      `select (to_jsonb(a)->>'purged_at') is not null as purged
         from asset_library.assets a where a.id = any($1::uuid[]) for key share`,
      [ids],
    );
    if (rows.length < ids.length || rows.some((row) => row.purged)) {
      await client.query("rollback");
      throw new FileDeletedError();
    }
    const value = await write();
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.off("error", onError);
    client.release(broken || undefined);
  }
}
