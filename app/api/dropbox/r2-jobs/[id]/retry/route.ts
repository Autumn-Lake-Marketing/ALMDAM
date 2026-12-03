import { after, NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { isUuid } from "@/lib/assets";
import { getFeatureFlag } from "@/lib/feature-flags";
import { cookieOpts, DROPBOX_SESSION_COOKIE, resolveAccessToken } from "@/lib/dropbox-server";
import { retryDropboxR2Job, selfOrigin, triggerJobRun } from "@/lib/dropbox-r2-jobs";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Retry a failed Dropbox import (any size) with a fresh Dropbox link. Owner or admin. Body
 * `{ "allow_duplicate": true }` imports a file that was skipped as already in ALMDAM.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let allowDuplicate = false;
  try {
    const body = (await request.json()) as { allow_duplicate?: unknown };
    allowDuplicate = body?.allow_duplicate === true;
  } catch {
    allowDuplicate = false;
  }
  const { token, setCookie } = await resolveAccessToken(request);
  let result: Awaited<ReturnType<typeof retryDropboxR2Job>>;
  try {
    result = await retryDropboxR2Job({
      jobId: id,
      token,
      actor: { email: auth.email, isAdmin: hasRole(auth.role, "admin") },
      allowDuplicate,
    });
  } catch (error) {
    const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
    if (code === "dropbox_auth") {
      return NextResponse.json({ error: "Connect Dropbox again, then select Retry.", code }, { status: 401 });
    }
    const message = error instanceof Error ? error.message : "Could not retry.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  const origin = selfOrigin(request);
  after(() => triggerJobRun(origin, id));
  const res = NextResponse.json({ ok: true });
  if (setCookie) res.cookies.set(DROPBOX_SESSION_COOKIE, setCookie, cookieOpts(60 * 60 * 24 * 30));
  return res;
}
