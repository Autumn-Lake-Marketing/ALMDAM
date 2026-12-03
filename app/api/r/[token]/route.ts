import { NextResponse } from "next/server";
import {
  parsePublicRequestBody,
  publicSubmitResponse,
  REQUEST_LINK_GONE,
  REQUEST_LINKS_OFF,
  REQUEST_RATE_LIMIT,
  REQUESTS_OFF,
} from "@/lib/asset-request-rules";
import {
  createPublicRequest,
  getRequestLinkByToken,
  publicSubmitAllowed,
  requestLinkIsOpen,
} from "@/lib/asset-requests";
import { prepareRequestExample, saveRequestExample } from "@/lib/request-example";
import { readRequestPayload } from "@/lib/request-submit";
import { assetRequestsEnabled, getFeatureFlags, publicRequestLinksEnabled } from "@/lib/feature-flags";
import {
  accessCookieName,
  cookieHeaderValue,
  readAccessSession,
} from "@/lib/link-access";
import { isMissingRelation } from "@/lib/pg-errors";
import { clientAddress, hashShareIp } from "@/lib/share-access";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) {
    return NextResponse.json({ error: REQUESTS_OFF }, { status: 403, headers: NO_STORE });
  }
  if (!publicRequestLinksEnabled(flags)) {
    return NextResponse.json({ error: REQUEST_LINKS_OFF }, { status: 403, headers: NO_STORE });
  }
  const { token } = await context.params;
  const payload = await readRequestPayload(request);
  if ("error" in payload) {
    return NextResponse.json({ error: payload.error }, { status: 400, headers: NO_STORE });
  }
  const prepared = payload.example ? await prepareRequestExample(payload.example) : null;
  if (prepared && "error" in prepared) {
    return NextResponse.json({ error: prepared.error }, { status: prepared.status, headers: NO_STORE });
  }
  const parsed = parsePublicRequestBody(payload.record);
  if ("honeypot" in parsed) {
    return NextResponse.json({ error: "Could not submit this request." }, { status: 400, headers: NO_STORE });
  }
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE });

  try {
    const link = await getRequestLinkByToken(token);
    if (!link || !requestLinkIsOpen(link)) {
      return NextResponse.json({ error: REQUEST_LINK_GONE }, { status: 410, headers: NO_STORE });
    }
    if (link.access_mode === "password") {
      const session = readAccessSession(
        { token: link.token, access_mode: "password", invite_emails: [], password_version: link.password_version },
        cookieHeaderValue(request, accessCookieName(link.token)),
      );
      if (!session.granted) {
        return NextResponse.json({ error: "This link requires a password." }, { status: 401, headers: NO_STORE });
      }
    }
    const ipHash = hashShareIp(clientAddress(request.headers)) ?? "unknown";
    if (!(await publicSubmitAllowed(link.id, ipHash))) {
      return NextResponse.json({ error: REQUEST_RATE_LIMIT }, { status: 429, headers: NO_STORE });
    }
    const created = await createPublicRequest(link.id, link.facility_id, parsed.input, ipHash);
    if (prepared && !("error" in prepared)) {
      const saved = await saveRequestExample(created.id, prepared);
      if ("error" in saved) {
        return NextResponse.json({ error: saved.error }, { status: saved.status, headers: NO_STORE });
      }
    }
    const response = publicSubmitResponse(created.statusToken);
    if ("error" in response) {
      return NextResponse.json(response, { status: 500, headers: NO_STORE });
    }
    return NextResponse.json(response, { headers: NO_STORE });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: REQUESTS_OFF }, { status: 503, headers: NO_STORE });
    }
    throw error;
  }
}
