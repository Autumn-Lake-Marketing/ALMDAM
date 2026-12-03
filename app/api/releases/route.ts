import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { parseReleaseInput, utcToday } from "@/lib/photo-release-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { createRelease, linkReleaseToAsset, listReleases, listReleasesPage, ReleaseError } from "@/lib/photo-releases";
import { screenWindowFrom } from "@/lib/screen-batches-rules";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? undefined;
  // The Releases page loads a screen at a time (`offset` / `limit`); without them, every release.
  if (url.searchParams.has("offset") || url.searchParams.has("limit")) {
    const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
    const page = await listReleasesPage({ q, ...window });
    return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
  }
  const releases = await listReleases({ q });
  return NextResponse.json({ releases }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseReleaseInput(body, utcToday());
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const id = await createRelease(parsed.value, auth.email);
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "release.create",
    entityType: "release",
    entityId: id,
    after: {
      signed_on: parsed.value.signed_on,
      expires_on: parsed.value.expires_on,
      scopes: parsed.value.scopes,
      subject_count: parsed.value.subjects.length,
    },
    summary: buildAuditSummary({
      action: "release.create",
      actorEmail: auth.email,
      count: parsed.value.subjects.length,
    }),
  });
  const linkAssetId = (body as { link_asset_id?: unknown }).link_asset_id;
  if (typeof linkAssetId === "string" && isUuid(linkAssetId)) {
    try {
      await linkReleaseToAsset(id, linkAssetId, auth.email);
      logAudit({
        actorUserId: auth.id,
        actorEmail: auth.email,
        action: "release.link",
        entityType: "release",
        entityId: id,
        assetId: linkAssetId,
        summary: buildAuditSummary({ action: "release.link", actorEmail: auth.email }),
      });
    } catch (err) {
      if (!(err instanceof ReleaseError)) throw err;
      return NextResponse.json({ ok: true, id, link_error: err.message });
    }
  }
  return NextResponse.json({ ok: true, id });
}
