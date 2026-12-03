import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { parsePersonalSize } from "@/lib/download-sizes";
import { insertPersonalDownloadSize } from "@/lib/user-download-sizes";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const raw = body as {
    name?: unknown;
    shape?: unknown;
    width?: unknown;
    height?: unknown;
    format?: unknown;
    fit?: unknown;
  };
  const parsed = parsePersonalSize(raw);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const saved = await insertPersonalDownloadSize({
    email: auth.email,
    name: parsed.value.name,
    format: parsed.value.format,
    maxWidth: parsed.value.width,
    maxHeight: parsed.value.height,
    cropAspect: parsed.value.crop_aspect,
    transform: parsed.value.transform,
    fit: parsed.value.fit,
  });
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: saved.status });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "preset.personal_save",
    entityType: "preset",
    summary: "Saved a download size",
  });
  return NextResponse.json({ size: saved.size }, { headers: { "Cache-Control": "no-store" } });
}
