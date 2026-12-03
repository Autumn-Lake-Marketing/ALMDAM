import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { backfillOriginalsBatch, countSupabaseOriginals } from "@/lib/originals-backfill";
import { r2Configured, R2_NOT_CONFIGURED } from "@/lib/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** How many originals are still in Supabase Storage. Admin only. */
export async function GET() {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json({ remaining: await countSupabaseOriginals(), r2: r2Configured() });
}

/**
 * Copies the next batch of Supabase originals into R2 (about four minutes of work), then flips
 * their rows. Admin only. Run it again until `remaining` is 0, or use
 * `npm run backfill:originals` from a machine with the env vars.
 */
export async function POST() {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  if (!r2Configured()) return NextResponse.json({ error: R2_NOT_CONFIGURED }, { status: 503 });
  const result = await backfillOriginalsBatch({ budgetMs: 240_000, limit: 200 });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "originals.backfill_batch",
    entityType: "setting",
    entityId: "r2_originals",
    summary: `Copied ${result.copied} originals to R2 (${result.failed.length} failed, ${result.remaining} left)`,
    count: result.copied,
  });
  return NextResponse.json(result);
}
