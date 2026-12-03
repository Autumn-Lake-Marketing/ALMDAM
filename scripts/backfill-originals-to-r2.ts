/**
 * Copies originals still in the Supabase `asset-originals` bucket into Cloudflare R2 and flips
 * their rows to original_storage = 'r2'. Safe to stop and run again: rows already in R2 are
 * skipped, and a copy that finished before a crash is reused (same key, same size). Supabase
 * objects are kept; deleting them is a later cleanup.
 *
 *   npm run backfill:originals -- --dry-run
 *   npm run backfill:originals
 *   npm run backfill:originals -- --limit 20
 *
 * Needs DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and the R2_* vars.
 * Prints counts and short slot hints only (no paths, names, or keys).
 */
import { loadEnvConfig } from "@next/env";

const USAGE = `Usage: npm run backfill:originals -- [--dry-run] [--limit N]

--dry-run   only count the originals still in Supabase
--limit N   stop after N files (default: all)`;

function flagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const rawLimit = flagValue("--limit");
  if (process.argv.includes("--limit") && !/^\d+$/.test(rawLimit ?? "")) {
    console.error(`--limit must be a non-negative integer.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const limit = rawLimit ? Number(rawLimit) : Number.MAX_SAFE_INTEGER;
  loadEnvConfig(process.cwd());

  const { backfillOriginalsBatch, countSupabaseOriginals } = await import("../lib/originals-backfill");
  const { db } = await import("../lib/db");
  try {
    if (process.argv.includes("--dry-run")) {
      console.log(`Originals still in Supabase: ${await countSupabaseOriginals()}`);
      return;
    }
    const result = await backfillOriginalsBatch({
      budgetMs: Number.MAX_SAFE_INTEGER,
      limit,
      log: (line) => console.log(line),
    });
    console.log(
      `Copied ${result.copied}, already in R2 ${result.alreadyInR2}, failed ${result.failed.length}, still in Supabase ${result.remaining}.`,
    );
    if (result.failed.length > 0) process.exitCode = 1;
  } finally {
    await db().end().catch(() => undefined);
  }
}

void main();
