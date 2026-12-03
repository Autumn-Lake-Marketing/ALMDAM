import { NextResponse } from "next/server";
import { parseRequestLinkBody, REQUEST_LINKS_OFF, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { createRequestLink, revokeRequestLink } from "@/lib/asset-requests";
import { isUuid } from "@/lib/assets";
import { requireCapability } from "@/lib/auth";
import {
  assetRequestsEnabled,
  getFeatureFlags,
  publicRequestLinksEnabled,
  type FeatureFlags,
} from "@/lib/feature-flags";
import { isMissingRelation, pgErrorCode } from "@/lib/pg-errors";

export const runtime = "nodejs";

function off(flags: FeatureFlags) {
  if (!assetRequestsEnabled(flags)) return REQUESTS_OFF;
  if (!publicRequestLinksEnabled(flags)) return REQUEST_LINKS_OFF;
  return null;
}

export async function POST(request: Request) {
  const auth = await requireCapability("requests");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  const message = off(flags);
  if (message) return NextResponse.json({ error: message }, { status: 403 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseRequestLinkBody(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const link = await createRequestLink(parsed.input, auth);
    return NextResponse.json({
      ok: true,
      link: {
        id: link.id,
        token: link.token,
        name: link.name,
        access_mode: link.access_mode,
        expires_at: link.expires_at,
        active: link.active,
      },
    });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Asset requests are not available yet." }, { status: 503 });
    }
    if (pgErrorCode(error) === "23503") {
      return NextResponse.json({ error: "Facility is not valid." }, { status: 400 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const auth = await requireCapability("requests");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  const message = off(flags);
  if (message) return NextResponse.json({ error: message }, { status: 403 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as { id?: unknown; revoke?: unknown }) : {};
  const id = typeof record.id === "string" ? record.id : "";
  if (!isUuid(id)) return NextResponse.json({ error: "id is required." }, { status: 400 });
  if (record.revoke !== true) return NextResponse.json({ error: "revoke is required." }, { status: 400 });
  try {
    const link = await revokeRequestLink(id, auth);
    if (!link) return NextResponse.json({ error: "Unknown request link." }, { status: 404 });
    return NextResponse.json({ ok: true, active: link.active });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Asset requests are not available yet." }, { status: 503 });
    }
    throw error;
  }
}
