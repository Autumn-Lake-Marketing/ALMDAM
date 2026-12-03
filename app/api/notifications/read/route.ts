import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { getFeatureFlag } from "@/lib/feature-flags";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("notifications_enabled"))) {
    return NextResponse.json({ error: "Notifications are turned off." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const all = record.all === true;
  const ids = Array.isArray(record.ids) ? record.ids.map((id) => String(id)).filter((id) => UUID_RE.test(id)) : [];
  if (!all && ids.length === 0) {
    return NextResponse.json({ error: "Choose notifications to mark read." }, { status: 400 });
  }

  try {
    if (all) {
      await db().query(
        `update asset_library.notifications
            set read_at = now()
          where recipient_user_id = $1::uuid and read_at is null`,
        [auth.id],
      );
    } else {
      await db().query(
        `update asset_library.notifications
            set read_at = now()
          where recipient_user_id = $1::uuid and id = any($2::uuid[]) and read_at is null`,
        [auth.id, ids],
      );
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42P01") return NextResponse.json({ ok: true });
    throw error;
  }
  return NextResponse.json({ ok: true });
}
