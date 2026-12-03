import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { listActivity, parseActivityFilter } from "@/lib/activity";
import { getFeatureFlag } from "@/lib/feature-flags";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("activity_log_enabled"))) {
    return NextResponse.json({ error: "Activity log is turned off." }, { status: 403 });
  }
  const filter = parseActivityFilter(new URL(request.url).searchParams, { limit: 100 });
  try {
    const page = await listActivity(filter, { countTotal: true });
    return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42P01") {
      return NextResponse.json({ error: "Activity log is not in the database yet." }, { status: 503 });
    }
    throw error;
  }
}
