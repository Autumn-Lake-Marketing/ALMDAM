import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { incrementAssetView, isUuid } from "@/lib/assets";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await incrementAssetView(id);
  return NextResponse.json({ ok: true });
}
