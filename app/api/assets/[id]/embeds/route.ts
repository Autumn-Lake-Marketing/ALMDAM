import { NextResponse } from "next/server";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { requireRole } from "@/lib/auth";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { isUuid } from "@/lib/assets";
import { getActivePresetBySlug } from "@/lib/download-presets-db";
import {
  embedDecision,
  embedDeliveryExtension,
  embedPauseCopy,
  embedPresetAllowed,
  embedPublicUrl,
  embedSnippet,
  normalizeEmbedAlt,
} from "@/lib/embed-rules";
import {
  assetHasBlockedRelease,
  isMissingRelation,
  listEmbedsForAsset,
  loadEmbedAsset,
  insertEmbedLink,
  publicEmbedFields,
} from "@/lib/embeds";
import { embedLinksEnabled, getFeatureFlags, photoReleasesEnabled } from "@/lib/feature-flags";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { utcToday } from "@/lib/photo-release-rules";

export const runtime = "nodejs";

async function gate() {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!embedLinksEnabled(flags)) {
    return NextResponse.json({ error: "Embed links are turned off." }, { status: 403 });
  }
  return { auth, flags };
}

function originOf(request: Request): string {
  return new URL(request.url).origin;
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const gated = await gate();
  if (gated instanceof NextResponse) return gated;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const embeds = await listEmbedsForAsset(id, originOf(request));
    return NextResponse.json({ embeds: embeds.map(publicEmbedFields) });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Embed links are not in the database yet." }, { status: 503 });
    }
    throw error;
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const gated = await gate();
  if (gated instanceof NextResponse) return gated;
  const { auth, flags } = gated;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const slug = String(record.preset_slug ?? record.preset ?? "web-large").trim().toLowerCase();
  const alt = normalizeEmbedAlt(record.alt_text);
  if (!alt.ok) return NextResponse.json({ error: alt.error }, { status: 400 });

  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const asset = await loadEmbedAsset(id);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!asset.cloudinary_url) {
    return NextResponse.json({ error: "This file has no picture to embed." }, { status: 400 });
  }

  const releasesOn = photoReleasesEnabled(flags);
  const blocked = releasesOn ? await assetHasBlockedRelease(id, utcToday()) : false;
  const decision = embedDecision(
    { ...asset, blocked_release: blocked },
    { revoked_at: null },
    { embed_links_enabled: true, photo_releases_enabled: releasesOn },
  );
  if (!decision.serve) {
    return NextResponse.json(
      { error: embedPauseCopy(decision) ?? "This asset cannot be embedded." },
      { status: 409 },
    );
  }

  const preset = await getActivePresetBySlug(slug);
  if (!preset) return NextResponse.json({ error: "That preset is not available." }, { status: 400 });
  const allowed = embedPresetAllowed(asset.mime_type, preset);
  if (!allowed.ok) return NextResponse.json({ error: allowed.error }, { status: 400 });

  let created;
  try {
    created = await insertEmbedLink({
      assetId: id,
      presetSlug: preset.slug,
      altText: alt.value,
      createdByEmail: auth.email,
    });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Embed links are not in the database yet." }, { status: 503 });
    }
    throw error;
  }

  const extension = embedDeliveryExtension(preset.format, asset.mime_type);
  const url = embedPublicUrl(originOf(request), created.token, extension);
  const snippet = embedSnippet(url, created.alt_text ?? "");
  if (url.includes("res.cloudinary.com") || snippet.includes("res.cloudinary.com")) {
    return NextResponse.json({ error: "Could not build an embed for this file." }, { status: 500 });
  }

  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "embed.create",
    entityType: "embed_link",
    entityId: created.id,
    assetId: id,
    summary: buildAuditSummary({ action: "embed.create", actorEmail: auth.email, detail: preset.slug }),
    after: { preset_slug: preset.slug },
  });

  return NextResponse.json({
    token: created.token,
    url,
    snippet,
    embed: {
      ...publicEmbedFields({
        ...created,
        hits_7d: 0,
        top_referrers: [],
        url,
        snippet,
      }),
    },
  });
}
