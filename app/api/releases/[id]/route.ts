import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { parseReleaseInput, utcToday } from "@/lib/photo-release-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import {
  deleteUnlinkedRelease,
  getRelease,
  listReleaseAssets,
  ReleaseError,
  updateRelease,
} from "@/lib/photo-releases";
import { removeReleaseForm } from "@/lib/release-storage";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { pictureRole } from "@/lib/access-grant-rules";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const release = await getRelease(id);
  if (!release) return NextResponse.json({ error: "Release not found." }, { status: 404 });
  const listed = await listReleaseAssets(id);
  const media = await mediaDelivery({ assetIds: mediaIdsOf(listed) });
  const assets = listed.map((asset) => presentForClient(pictureRole(auth), asset, media));
  return NextResponse.json({ release, assets }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseReleaseInput(body, utcToday());
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const existing = await getRelease(id);
  try {
    await updateRelease(id, parsed.value);
  } catch (err) {
    if (err instanceof ReleaseError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "release.edit",
    entityType: "release",
    entityId: id,
    before: existing
      ? {
          signed_on: existing.signed_on,
          expires_on: existing.expires_on,
          scopes: existing.scopes,
          subject_count: existing.subjects.length,
        }
      : null,
    after: {
      signed_on: parsed.value.signed_on,
      expires_on: parsed.value.expires_on,
      scopes: parsed.value.scopes,
      subject_count: parsed.value.subjects.length,
    },
    summary: buildAuditSummary({
      action: "release.edit",
      actorEmail: auth.email,
      count: parsed.value.subjects.length,
    }),
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, context: Context) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const result = await deleteUnlinkedRelease(id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  if (result.formPath) await removeReleaseForm(result.formPath);
  return NextResponse.json({ ok: true });
}
