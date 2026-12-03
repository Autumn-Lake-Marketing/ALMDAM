import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { exportAnalyticsCsv } from "@/lib/analytics";
import { analyticsEnabled, getFeatureFlags } from "@/lib/feature-flags";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!analyticsEnabled(flags)) {
    return NextResponse.json({ error: "Analytics is turned off." }, { status: 403 });
  }
  const url = new URL(request.url);
  const result = await exportAnalyticsCsv({
    report: url.searchParams.get("report"),
    range: url.searchParams.get("range"),
    inactive: url.searchParams.get("inactive"),
    stale: url.searchParams.get("stale"),
  });
  if ("unavailable" in result) {
    return NextResponse.json({ error: "Analytics is not in the database yet." }, { status: 503 });
  }
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return new NextResponse(result.body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
