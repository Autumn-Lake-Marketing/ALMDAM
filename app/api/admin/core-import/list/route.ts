import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { dropboxRelPath } from "@/lib/dropbox";
import { cookieOpts, DROPBOX_SESSION_COOKIE, listDropboxFolder, resolveAccessToken } from "@/lib/dropbox-server";
import { getFeatureFlag } from "@/lib/feature-flags";

export const runtime = "nodejs";
export const maxDuration = 60;

function withSession(res: NextResponse, setCookie: string | null): NextResponse {
  if (setCookie) res.cookies.set(DROPBOX_SESSION_COOKIE, setCookie, cookieOpts(60 * 60 * 24 * 30));
  return res;
}

export async function POST(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;

  let path = "";
  let recursive = false;
  try {
    const body = (await request.json()) as { path?: unknown; recursive?: unknown };
    path = typeof body.path === "string" ? body.path : "";
    recursive = body.recursive === true;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (path.length > 1024) return NextResponse.json({ error: "That folder path is too long." }, { status: 400 });

  const { token, setCookie } = await resolveAccessToken(request);
  if (!token) {
    return withSession(NextResponse.json({ error: "Connect Dropbox to import from a folder.", connected: false }, { status: 401 }), setCookie);
  }

  try {
    const listed = await listDropboxFolder(token, path, recursive);
    const files = listed.entries
      .filter((entry) => entry.tag === "file")
      .map((entry) => ({
        name: entry.name,
        path: entry.path,
        relPath: dropboxRelPath(path, entry.path),
        size: entry.size,
        contentHash: entry.contentHash,
      }))
      .filter((entry) => entry.relPath);
    const folders = listed.entries
      .filter((entry) => entry.tag === "folder")
      .map((entry) => ({ name: entry.name, path: entry.path }));
    return withSession(
      NextResponse.json({
        connected: true,
        files,
        folders,
        truncated: listed.truncated,
      }),
      setCookie,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not list that Dropbox folder.";
    const code = (error as { code?: string }).code;
    console.error("[core-import]", message);
    const status = code === "dropbox_auth" ? 401 : 502;
    return withSession(NextResponse.json({ error: message, connected: code !== "dropbox_auth" }, { status }), setCookie);
  }
}
