/**
 * Text analysis and embedding backfill. Cloudinary add-on tagging is not called.
 * Stored AI tags are left as they are.
 *
 *   npm run backfill:ai-tags -- --ai-only
 *   npm run backfill:ai-tags -- --ai-only --limit 10
 */
import { loadEnvConfig } from "@next/env";

const USAGE = `Usage: npm run backfill:ai-tags -- --ai-only [--limit N]

Cloudinary add-on tagging is no longer used. Existing tags stay.
--ai-only runs one text-analysis and embedding batch.
--limit caps analyses in that batch.`;

function flagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function parseNonNegativeInt(flag: string, raw: string | undefined, fallback: number): number {
  if (raw == null || raw.startsWith("--")) {
    console.error(`${flag} needs a number.\n\n${USAGE}`);
    process.exitCode = 1;
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    console.error(`${flag} must be a non-negative integer.\n\n${USAGE}`);
    process.exitCode = 1;
    return fallback;
  }
  return Number(raw);
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }

  const limitSpecified = process.argv.includes("--limit");
  const limit = limitSpecified ? parseNonNegativeInt("--limit", flagValue("--limit"), 0) : null;
  if (process.exitCode) return;

  loadEnvConfig(process.cwd());
  if (!process.argv.includes("--ai-only")) {
    console.log("Cloudinary add-on tagging is no longer used. Existing tags stay. Pass --ai-only to run text analysis and embeddings.");
    return;
  }

  const { runAiBackfill } = await import("../lib/ai-backfill");
  const { db } = await import("../lib/db");
  try {
    const result = await runAiBackfill({
      trigger: "admin",
      kind: "backfill",
      ...(limit != null ? { analysisLimit: limit } : {}),
    });
    console.log(
      `analyzed ${result.analyzed}, embedded ${result.embedded}, skipped ${result.skipped}, failed ${result.failed}, code ${result.errorCode ?? "none"}`,
    );
  } finally {
    if (process.env.DATABASE_URL) await db().end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
