import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { CORE_IMPORT_CHUNK, importCoreChunk } from "@/lib/core-dropbox-import";
import { type PlannedFile } from "@/lib/core-import";
import { cookieOpts, DROPBOX_SESSION_COOKIE, resolveAccessToken } from "@/lib/dropbox-server";
import { getFeatureFlag } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const maxDuration = 60;

function withSession(res: NextResponse, setCookie: string | null): NextResponse {
  if (setCookie) res.cookies.set(DROPBOX_SESSION_COOKIE, setCookie, cookieOpts(60 * 60 * 24 * 30));
  return res;
}

function parseFile(raw: unknown): PlannedFile | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const relPath = typeof row.relPath === "string" ? row.relPath.trim() : "";
  const kitName = typeof row.kitName === "string" ? row.kitName.trim() : "";
  const label = typeof row.label === "string" ? row.label.trim() : "";
  const layout = typeof row.layout === "string" ? row.layout.trim() : "";
  const filename = typeof row.filename === "string" ? row.filename.trim() : "";
  const facilityHint = typeof row.facilityHint === "string" ? row.facilityHint.trim() : null;
  if (!relPath || relPath.includes("..") || relPath.startsWith("/") || relPath.length > 1024) return null;
  if (!kitName || !label || !filename || kitName.length > 200 || filename.length > 300) return null;
  return {
    relPath,
    kitName,
    label: label.slice(0, 64),
    layout: layout || "Other",
    filename,
    facilityHint,
    print: row.print === true,
  };
}

export async function POST(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;

  let root = "";
  let uploadBatchId = "";
  let dryRun = false;
  let files: PlannedFile[] = [];
  try {
    const body = (await request.json()) as { root?: unknown; uploadBatchId?: unknown; dryRun?: unknown; files?: unknown };
    root = typeof body.root === "string" ? body.root : "";
    uploadBatchId = typeof body.uploadBatchId === "string" ? body.uploadBatchId : "";
    dryRun = body.dryRun === true;
    files = Array.isArray(body.files) ? body.files.map(parseFile).filter((file): file is PlannedFile => file != null) : [];
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!isUuid(uploadBatchId)) return NextResponse.json({ error: "Missing upload batch." }, { status: 400 });
  if (root.length > 1024) return NextResponse.json({ error: "That folder path is too long." }, { status: 400 });
  if (files.length === 0) return NextResponse.json({ error: "No files in this batch." }, { status: 400 });
  if (files.length > CORE_IMPORT_CHUNK) {
    return NextResponse.json({ error: `Send at most ${CORE_IMPORT_CHUNK} files at a time.` }, { status: 400 });
  }

  const { token, setCookie } = await resolveAccessToken(request);
  if (!token) {
    return withSession(NextResponse.json({ error: "Connect Dropbox to import from a folder." }, { status: 401 }), setCookie);
  }

  try {
    const results = await importCoreChunk({
      token,
      root,
      files,
      uploadBatchId,
      dryRun,
      actor: { id: auth.id, email: auth.email },
    });
    return withSession(NextResponse.json({ results }), setCookie);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not import those files.";
    console.error("[core-import]", message);
    return withSession(NextResponse.json({ error: message }, { status: 502 }), setCookie);
  }
}
