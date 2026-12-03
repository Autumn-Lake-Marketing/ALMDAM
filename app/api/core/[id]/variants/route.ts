import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { coreTurnedOff } from "@/lib/core-api";
import { attachVariant, CoreKitError, getCoreKit, removeVariant, sanitizeLabel } from "@/lib/core-kits";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  if (!isUuid(id) || !(await getCoreKit(id))) {
    return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const b = body as { asset_id?: unknown; label?: unknown };
  const assetId = typeof b.asset_id === "string" ? b.asset_id.trim() : "";
  const label = sanitizeLabel(b.label);
  if (!isUuid(assetId) || !label) {
    return NextResponse.json({ error: "asset_id and label are required." }, { status: 400 });
  }
  try {
    await attachVariant(id, assetId, label);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof CoreKitError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("contributor");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  const url = new URL(request.url);
  const assetId = url.searchParams.get("asset_id") ?? "";
  if (!isUuid(assetId)) return NextResponse.json({ error: "asset_id is required." }, { status: 400 });
  try {
    await removeVariant(id, assetId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof CoreKitError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
