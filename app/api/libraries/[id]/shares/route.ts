import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { collectionAccessFor } from "@/lib/collection-guard";
import { isUuid } from "@/lib/assets";
import { listCollectionAssetIds } from "@/lib/collections";
import { parseLibraryShareBody } from "@/lib/library-share";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import {
  ShareAccessSchemaError,
  createLibraryShareLink,
  getLibraryShareLink,
  revokeLibraryShareLink,
  updateLibraryShareAccess,
} from "@/lib/library-shares";
import { getFeatureFlags } from "@/lib/feature-flags";
import { hashPassword } from "@/lib/link-access";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { generateSharePassword } from "@/lib/share-access";
import { parseShareAccessBody, sharePasswordError } from "@/lib/share-access-rules";

export const runtime = "nodejs";

function turnedOff(error: string): boolean {
  return error.endsWith("turned off.");
}

function isAccessEdit(body: Record<string, unknown>): boolean {
  return (
    body.password_action === "set" ||
    body.password_action === "reset" ||
    typeof body.viewer_access === "string" ||
    "allowed_emails" in body ||
    "allowed_min_role" in body
  );
}

/** Share links on a collection: lib/collection-access-rules.ts (`share`). */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!flags.share_links_enabled) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  const { id } = await context.params;
  // Links: Full access to this collection, View Collections on one open to everyone, or an admin.
  const allowed = await collectionAccessFor(auth, id, "share");
  if (allowed instanceof NextResponse) return allowed;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseLibraryShareBody(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const access = parseShareAccessBody(body, {
    passwordEnabled: flags.share_link_password_enabled,
    loginEnabled: flags.share_link_login_enabled,
    requirePassword: true,
    defaultGate: "link",
  });
  if ("error" in access) {
    return NextResponse.json({ error: access.error }, { status: turnedOff(access.error) ? 403 : 400 });
  }
  await Promise.all([
    enforceAssetExpiry({ collectionId: id }),
    enforceReleaseRestrictions({ collectionId: id }),
  ]);
  let link;
  try {
    link = await createLibraryShareLink(id, parsed.input, auth.email, {
      gate: access.input.gate,
      password: access.input.password,
      allowedEmails: access.input.allowedEmails,
      allowedMinRole: access.input.allowedMinRole,
    });
  } catch (error) {
    if (error instanceof ShareAccessSchemaError) {
      return NextResponse.json({ error: "Share link access is not available yet." }, { status: 503 });
    }
    throw error;
  }
  const assetIds = await listCollectionAssetIds(id);
  const targets = assetIds.length > 0 ? assetIds : [null];
  logAudit(
    targets.map((assetId) => ({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "share_link.create" as const,
      entityType: "share_link" as const,
      entityId: link.id,
      assetId,
      summary: buildAuditSummary({ action: "share_link.create", actorEmail: auth.email }),
    })),
  );
  return NextResponse.json({ ok: true, link });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!flags.share_links_enabled) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "share");
  if (allowed instanceof NextResponse) return allowed;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  const linkId = typeof record.id === "string" ? record.id : "";
  if (!isUuid(linkId)) return NextResponse.json({ error: "id is required." }, { status: 400 });

  if (!isAccessEdit(record)) {
    const link = await revokeLibraryShareLink(id, linkId);
    if (!link) return NextResponse.json({ error: "Unknown share link." }, { status: 404 });
    const assetIds = await listCollectionAssetIds(id);
    const targets = assetIds.length > 0 ? assetIds : [null];
    logAudit(
      targets.map((assetId) => ({
        actorUserId: auth.id,
        actorEmail: auth.email,
        action: "share_link.revoke" as const,
        entityType: "share_link" as const,
        entityId: linkId,
        assetId,
        summary: buildAuditSummary({ action: "share_link.revoke", actorEmail: auth.email }),
      })),
    );
    return NextResponse.json({ ok: true, link });
  }

  const current = await getLibraryShareLink(id, linkId);
  if (!current) return NextResponse.json({ error: "Unknown share link." }, { status: 404 });

  if (record.password_action === "set" || record.password_action === "reset") {
    if (!flags.share_link_password_enabled) {
      return NextResponse.json({ error: "Password access is turned off." }, { status: 403 });
    }
    if (current.viewer_access !== "password") {
      return NextResponse.json({ error: "This link does not use a password." }, { status: 400 });
    }
    const plaintext = record.password_action === "reset" ? generateSharePassword() : String(record.password ?? "");
    const problem = sharePasswordError(plaintext);
    if (!plaintext || problem) {
      return NextResponse.json({ error: problem ?? "Password is required." }, { status: 400 });
    }
    const link = await updateLibraryShareAccess(id, linkId, {
      gate: "password",
      passwordHash: hashPassword(plaintext),
      bumpPassword: true,
      allowedEmails: current.allowed_emails,
      allowedMinRole: current.allowed_min_role,
    });
    if (!link) return NextResponse.json({ error: "Unknown share link." }, { status: 404 });
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "share_link.password_changed",
      entityType: "share_link",
      entityId: linkId,
      summary: buildAuditSummary({ action: "share_link.password_changed", actorEmail: auth.email }),
      after: { password_version: link.password_version },
    });
    return NextResponse.json({
      ok: true,
      link,
      ...(record.password_action === "reset" ? { password: plaintext } : {}),
    });
  }

  const access = parseShareAccessBody(body, {
    passwordEnabled: flags.share_link_password_enabled,
    loginEnabled: flags.share_link_login_enabled,
    requirePassword: false,
    defaultGate: current.viewer_access,
  });
  if ("error" in access) {
    return NextResponse.json({ error: access.error }, { status: turnedOff(access.error) ? 403 : 400 });
  }
  if (access.input.gate === "password" && !access.input.password && !current.has_password) {
    return NextResponse.json({ error: "Password is required for password-protected links." }, { status: 400 });
  }
  const link = await updateLibraryShareAccess(id, linkId, {
    gate: access.input.gate,
    passwordHash: access.input.password ? hashPassword(access.input.password) : null,
    bumpPassword: Boolean(access.input.password),
    allowedEmails: access.input.allowedEmails,
    allowedMinRole: access.input.allowedMinRole,
  });
  if (!link) return NextResponse.json({ error: "Unknown share link." }, { status: 404 });
  if (access.input.password) {
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "share_link.password_changed",
      entityType: "share_link",
      entityId: linkId,
      summary: buildAuditSummary({ action: "share_link.password_changed", actorEmail: auth.email }),
      after: { password_version: link.password_version },
    });
  }
  return NextResponse.json({ ok: true, link });
}
