import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { getFeatureFlag } from "@/lib/feature-flags";
import { setRejectedKeep } from "@/lib/rejected-purge-db";

export const runtime = "nodejs";

/** Approvers can keep a rejected file, or undo that, while auto-delete is on. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCapability("review_queue");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("rejected_auto_delete_enabled"))) {
    return NextResponse.json({ error: "Auto-delete of rejected files is turned off." }, { status: 403 });
  }

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const keep = (body as { keep?: unknown }).keep;
  if (typeof keep !== "boolean") {
    return NextResponse.json({ error: "Say whether to keep this file." }, { status: 400 });
  }

  const result = await setRejectedKeep(id, keep, { id: auth.id, email: auth.email });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true });
}
