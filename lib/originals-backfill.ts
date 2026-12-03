import "server-only";
import { createHash } from "node:crypto";
import { db } from "./db";
import { originalPathSlot } from "./large-upload";
import { signedOriginalReadUrl } from "./original-storage";
import { DROPBOX_JOB_PART_SIZE } from "./originals-config";
import { pgErrorCode } from "./pg-errors";
import { headObject, putStreamMultipart, r2Configured, R2_NOT_CONFIGURED } from "./r2";
import { r2ObjectKey, uuidFromHex } from "./r2-plan";

/**
 * Supabase → R2 backfill for originals stored before R2 (PR #76). For each Supabase path:
 * stream the object from a short-lived signed URL into an R2 multipart upload, check the size,
 * then flip every asset and version row that points at that path to original_storage = 'r2'
 * with the new key, in one transaction.
 *
 * Idempotent and resumable: only rows still marked 'supabase' are picked; the R2 key is derived
 * from the old path, so a rerun after a crash finds the finished copy (same size) and only flips
 * the rows. The Supabase object is kept; deleting it is a later cleanup.
 */

export type BackfillResult = {
  copied: number;
  alreadyInR2: number;
  failed: { path_hint: string; reason: string }[];
  remaining: number;
};

/** R2 key for an old Supabase path: same upload slot, a UUID derived from the path. */
export function backfillKeyFor(supabasePath: string): string | null {
  const slot = originalPathSlot(supabasePath);
  if (!slot) return null;
  const hex = createHash("sha256").update(`almdam:originals-backfill:v1:${supabasePath}`).digest("hex");
  return r2ObjectKey(slot, uuidFromHex(hex));
}

/** How many distinct Supabase originals are still to copy. */
export async function countSupabaseOriginals(): Promise<number> {
  try {
    const { rows } = await db().query<{ n: string }>(
      `select count(*)::text as n from (
         select original_storage_path from asset_library.assets where original_storage = 'supabase'
         union
         select original_storage_path from asset_library.asset_versions where original_storage = 'supabase'
       ) p`,
    );
    return Number(rows[0]?.n ?? 0);
  } catch (error) {
    if (pgErrorCode(error) === "42703") return 0;
    throw error;
  }
}

/**
 * Files (not deleted) whose current original is in R2, out of all files. Settings shows it so
 * admins can see how many originals are in Cloudflare R2. Null before the R2 migration.
 */
export async function countCloudflareOriginals(): Promise<{ inR2: number; total: number } | null> {
  try {
    const { rows } = await db().query<{ in_r2: string; total: string }>(
      `select count(*) filter (where original_storage = 'r2')::text as in_r2, count(*)::text as total
         from asset_library.assets
        where purged_at is null`,
    );
    return { inR2: Number(rows[0]?.in_r2 ?? 0), total: Number(rows[0]?.total ?? 0) };
  } catch (error) {
    if (pgErrorCode(error) === "42703") return null;
    throw error;
  }
}

async function nextPaths(limit: number, skip: readonly string[]): Promise<{ path: string; bytes: number | null; mime: string }[]> {
  const { rows } = await db().query<{ path: string; bytes: string | null; mime: string | null }>(
    `select path, max(bytes)::text as bytes, max(mime) as mime from (
       select original_storage_path as path, original_bytes as bytes, mime_type as mime
         from asset_library.assets where original_storage = 'supabase'
       union all
       select original_storage_path, original_bytes, mime_type
         from asset_library.asset_versions where original_storage = 'supabase'
     ) p
     where not (path = any($2::text[]))
     group by path
     order by path
     limit $1`,
    [limit, skip],
  );
  return rows.map((row) => ({ path: row.path, bytes: row.bytes == null ? null : Number(row.bytes), mime: row.mime ?? "application/octet-stream" }));
}

async function flipRows(oldPath: string, newKey: string): Promise<void> {
  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query(
      `update asset_library.assets
          set original_storage = 'r2', original_storage_path = $2
        where original_storage = 'supabase' and original_storage_path = $1`,
      [oldPath, newKey],
    );
    await client.query(
      `update asset_library.asset_versions
          set original_storage = 'r2', original_storage_path = $2
        where original_storage = 'supabase' and original_storage_path = $1`,
      [oldPath, newKey],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Short, non-identifying hint for logs and the result (the slot id, never a name). */
function hint(path: string): string {
  return originalPathSlot(path)?.slice(0, 8) ?? "invalid";
}

/**
 * Copies Supabase originals until `budgetMs` runs out or `limit` paths are done.
 * `dryRun` only counts.
 */
export async function backfillOriginalsBatch(input: {
  budgetMs: number;
  limit: number;
  dryRun?: boolean;
  log?: (line: string) => void;
}): Promise<BackfillResult> {
  if (!r2Configured()) throw new Error(R2_NOT_CONFIGURED);
  const started = Date.now();
  const result: BackfillResult = { copied: 0, alreadyInR2: 0, failed: [], remaining: 0 };
  const skip: string[] = [];
  if (input.dryRun) {
    result.remaining = await countSupabaseOriginals();
    return result;
  }
  while (result.copied + result.alreadyInR2 + result.failed.length < input.limit) {
    if (Date.now() - started > input.budgetMs) break;
    const [next] = await nextPaths(1, skip);
    if (!next) break;
    const key = backfillKeyFor(next.path);
    if (!key) {
      skip.push(next.path);
      result.failed.push({ path_hint: hint(next.path), reason: "Not an originals path." });
      continue;
    }
    try {
      const existing = await headObject(key);
      if (existing && (next.bytes == null || existing.size === next.bytes)) {
        await flipRows(next.path, key);
        result.alreadyInR2 += 1;
        input.log?.(`already in R2: ${hint(next.path)}`);
        continue;
      }
      const response = await fetch(await signedOriginalReadUrl(next.path), { cache: "no-store" });
      if (!response.ok || !response.body) throw new Error(`Supabase answered ${response.status}.`);
      const size = await putStreamMultipart({
        key,
        contentType: next.mime,
        body: response.body,
        partSize: DROPBOX_JOB_PART_SIZE,
      });
      const head = await headObject(key);
      if (!head || head.size !== size || (next.bytes != null && size !== next.bytes)) {
        throw new Error("The copy's size did not match.");
      }
      await flipRows(next.path, key);
      result.copied += 1;
      input.log?.(`copied: ${hint(next.path)} (${Math.round(size / (1024 * 1024))} MB)`);
    } catch (error) {
      skip.push(next.path);
      const reason = error instanceof Error ? error.message : "Copy failed.";
      result.failed.push({ path_hint: hint(next.path), reason });
      input.log?.(`failed: ${hint(next.path)}: ${reason}`);
    }
  }
  result.remaining = await countSupabaseOriginals();
  return result;
}
