import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { planCoreImport, summarizeImportPlan } from "@/lib/core-import";

export const runtime = "nodejs";

const PATH_CAP = 4000;

export async function POST(request: Request) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;

  let paths: string[] = [];
  try {
    const body = (await request.json()) as { paths?: unknown };
    if (!Array.isArray(body.paths)) return NextResponse.json({ error: "Send a list of file paths." }, { status: 400 });
    paths = body.paths.filter((path): path is string => typeof path === "string" && path.length > 0 && path.length < 1024 && !path.includes(".."));
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (paths.length > PATH_CAP) {
    return NextResponse.json({ error: `Too many files (max ${PATH_CAP}).` }, { status: 400 });
  }

  const plan = planCoreImport(paths);
  return NextResponse.json({
    ...summarizeImportPlan(plan),
    files: plan.kits.flatMap((kit) => kit.files),
  });
}
