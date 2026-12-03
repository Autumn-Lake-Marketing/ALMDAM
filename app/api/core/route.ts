import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { coreTurnedOff } from "@/lib/core-api";
import {
  completeCoreKitInput,
  CoreKitError,
  createCoreKit,
  listCoreKitOptions,
  listCoreKitsForRole,
  parseCoreKitBody,
} from "@/lib/core-kits";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() || undefined;
  if (url.searchParams.get("options") === "1") {
    const kits = await listCoreKitOptions();
    return NextResponse.json({ kits });
  }
  const kits = await listCoreKitsForRole(auth.role, { q, approvedOnly: url.searchParams.get("approved") === "1" });
  return NextResponse.json({ kits });
}

export async function POST(request: Request) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseCoreKitBody(body, false);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const kit = await createCoreKit(completeCoreKitInput(parsed.input));
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "core.create",
      entityType: "core_kit",
      entityId: kit.id,
      summary: "Created a Branding kit",
    });
    return NextResponse.json({ ok: true, id: kit.id, kit });
  } catch (err) {
    if (err instanceof CoreKitError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
