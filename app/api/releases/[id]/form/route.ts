import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { RELEASE_FORM_MAX_BYTES, sniffReleaseForm } from "@/lib/photo-release-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { getRelease, getReleaseFormObject, ReleaseError, setReleaseForm } from "@/lib/photo-releases";
import {
  ReleaseStorageError,
  STORAGE_NOT_CONFIGURED,
  releaseObjectPath,
  releaseStorageConfigured,
  removeReleaseForm,
  signedReleaseFormUrl,
  uploadReleaseForm,
} from "@/lib/release-storage";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

const NO_STORE = { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" };

/** Approver/admin only: redirect to a 60-second signed URL. The object path never reaches the page. */
export async function GET(_request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Release not found." }, { status: 404 });
  if (!releaseStorageConfigured()) {
    return NextResponse.json({ error: STORAGE_NOT_CONFIGURED }, { status: 503 });
  }
  const form = await getReleaseFormObject(id);
  if (!form) return NextResponse.json({ error: "No signed form on file." }, { status: 404 });
  const ext = form.path.slice(form.path.lastIndexOf(".") + 1) || "pdf";
  try {
    const url = await signedReleaseFormUrl(form.path, `photo-release-${id.slice(0, 8)}.${ext}`);
    // PHI access trail: who opened which release's form. Never the storage path or URL.
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "release.form_view",
      entityType: "release",
      entityId: id,
      summary: `Signed form opened by ${auth.email?.trim() || "unknown"}`,
    });
    return NextResponse.redirect(url, { status: 303, headers: NO_STORE });
  } catch (err) {
    if (err instanceof ReleaseStorageError) {
      return NextResponse.json({ error: err.message }, { status: 502, headers: NO_STORE });
    }
    throw err;
  }
}

export async function POST(request: Request, context: Context) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const release = await getRelease(id);
  if (!release) return NextResponse.json({ error: "Release not found." }, { status: 404 });
  if (release.status === "revoked") {
    return NextResponse.json({ error: "A revoked release cannot be changed." }, { status: 409 });
  }
  if (!releaseStorageConfigured()) {
    return NextResponse.json({ error: STORAGE_NOT_CONFIGURED }, { status: 503 });
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const value = form.get("file");
    file = value instanceof File ? value : null;
  } catch {
    return NextResponse.json({ error: "Upload the signed form as multipart form data." }, { status: 400 });
  }
  if (!file || file.size === 0) return NextResponse.json({ error: "Choose a file." }, { status: 400 });
  if (file.size > RELEASE_FORM_MAX_BYTES) {
    return NextResponse.json(
      { error: "Signed forms must be 4 MB or smaller. Scan to PDF or reduce the photo size." },
      { status: 413 },
    );
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffReleaseForm(bytes);
  if (!kind) {
    return NextResponse.json({ error: "Upload a PDF, JPEG, PNG, or WebP file." }, { status: 415 });
  }

  const path = releaseObjectPath(release.id, kind.ext);
  const filename = (file.name || `signed-form.${kind.ext}`).slice(0, 200);
  try {
    await uploadReleaseForm(path, bytes, kind.mime);
    const { previousPath } = await setReleaseForm(
      release.id,
      { path, filename, mime: kind.mime, size: bytes.byteLength },
      auth.email,
    );
    if (previousPath && previousPath !== path) await removeReleaseForm(previousPath);
  } catch (err) {
    if (err instanceof ReleaseStorageError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    if (err instanceof ReleaseError) {
      await removeReleaseForm(path);
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "release.form_upload",
    entityType: "release",
    entityId: release.id,
    after: { mime: kind.mime, bytes: bytes.byteLength },
    summary: buildAuditSummary({ action: "release.form_upload", actorEmail: auth.email }),
  });
  return NextResponse.json({ ok: true });
}
