/**
 * AI tags from finished image readings, for files that have none (Review page fixes, item 3).
 *
 * Since Oct 11, 2026 nothing wrote AI tags; the image reading kept storing keywords in
 * asset_ai_analysis. New readings now write their keywords as AI tags (lib/ai-tag-sync.ts). This
 * script does the same for files read before that, once. Files that already have AI tags are left
 * alone. Dry run by default: it only counts.
 *
 *   npm run backfill:ai-tags-from-reading                  # dry run: how many files would get tags
 *   npm run backfill:ai-tags-from-reading -- --apply       # write them (500 files per run)
 *   npm run backfill:ai-tags-from-reading -- --apply --limit 2000
 *
 * Safe to run again: each run picks files that still have no AI tags. Uses DATABASE_URL.
 */
import { loadEnvConfig } from "@next/env";

const USAGE = `Usage: npm run backfill:ai-tags-from-reading -- [--apply] [--limit N]

Gives files whose image reading finished (with keywords) and that have no AI tags those keywords as
AI tags. Without --apply it only counts. --limit caps the files per run (default 500, at most 5000).`;

function flagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const rawLimit = flagValue("--limit");
  if (process.argv.includes("--limit") && (!rawLimit || !/^\d+$/.test(rawLimit))) {
    console.error(`--limit needs a whole number.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const limit = rawLimit ? Number(rawLimit) : 500;
  const apply = process.argv.includes("--apply");

  loadEnvConfig(process.cwd());
  const { backfillAiTagsFromReadings } = await import("../lib/ai-tag-sync");
  const { db } = await import("../lib/db");
  try {
    const result = await backfillAiTagsFromReadings({ apply, limit });
    if (!apply) {
      console.log(`Dry run: ${result.candidates} file(s) with a finished reading and no AI tags. Pass --apply to write them.`);
      return;
    }
    console.log(`Gave ${result.tagged} of ${result.candidates} file(s) ${result.tags} AI tag(s) from their image reading.`);
    if (result.candidates >= limit) console.log("There may be more: run it again.");
  } finally {
    await db().end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
