import { NextResponse } from "next/server";
import { exampleDownloadName } from "@/lib/asset-request-rules";
import { getRequestExampleObject } from "@/lib/asset-requests";
import { requireCapability } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { isMissingRelation } from "@/lib/pg-errors";
import {
  EXAMPLE_STORAGE_NOT_CONFIGURED,
  RequestExampleStorageError,
  requestExampleStorageConfigured,
  signedRequestExampleUrl,
} from "@/lib/request-example-storage";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" };

/** Approver or admin. Redirects to a short-lived signed URL. The object path stays on the server. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCapability("requests");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown request." }, { status: 404, headers: NO_STORE });
  if (!requestExampleStorageConfigured()) {
    return NextResponse.json({ error: EXAMPLE_STORAGE_NOT_CONFIGURED }, { status: 503, headers: NO_STORE });
  }
  try {
    const file = await getRequestExampleObject(id);
    if (!file) return NextResponse.json({ error: "No example file." }, { status: 404, headers: NO_STORE });
    const ext = file.path.slice(file.path.lastIndexOf(".") + 1) || "bin";
    const url = await signedRequestExampleUrl(file.path, exampleDownloadName(file.filename, ext));
    return NextResponse.redirect(url, { status: 303, headers: NO_STORE });
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Example files are not available yet." }, { status: 503, headers: NO_STORE });
    }
    if (error instanceof RequestExampleStorageError) {
      return NextResponse.json({ error: error.message }, { status: 502, headers: NO_STORE });
    }
    throw error;
  }
}
