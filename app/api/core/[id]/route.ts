import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { coreTurnedOff } from "@/lib/core-api";
import { isUuid } from "@/lib/assets";
import { CoreKitError, getCoreKitDetailForRole, parseCoreKitBody, updateCoreKit } from "@/lib/core-kits";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  const kit = await getCoreKitDetailForRole(id, auth.role);
  if (!kit) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  return NextResponse.json({ kit });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseCoreKitBody(body, true);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const kit = await updateCoreKit(id, parsed.input);
    if (!kit) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "core.edit",
      entityType: "core_kit",
      entityId: id,
      summary: "Edited a Branding kit",
    });
    return NextResponse.json({ ok: true, kit });
  } catch (err) {
    if (err instanceof CoreKitError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
