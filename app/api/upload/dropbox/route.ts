import { after, NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { actorLabel } from "@/lib/auth-rules";
import { findAssetsByContentSha256, findAssetsByFilename, isUuid } from "@/lib/assets";
import {
  DROPBOX_MAX_FILE_BYTES,
  DROPBOX_MAX_FILES,
  mimeFromDropboxName,
  type DropboxFileRef,
} from "@/lib/dropbox";
import {
  checkDropboxFiles,
  cookieOpts,
  DROPBOX_SESSION_COOKIE,
  dropboxFileMetadata,
  importDropboxFiles,
  oauthConfigured,
  parseDropboxFileList,
  resolveAccessToken,
} from "@/lib/dropbox-server";
import {
  createDropboxImportJobs,
  createDropboxR2Jobs,
  importJobsReady,
  JOBS_NOT_CONFIGURED,
  jobsConfigured,
  knownContentSha256,
  kickOffDropboxImport,
  selfOrigin,
  triggerJobRun,
} from "@/lib/dropbox-r2-jobs";
import { tooManyFilesMessage } from "@/lib/dropbox-import-rules";
import { needsOriginalStorage } from "@/lib/large-upload";
import { MAX_ORIGINAL_BYTES } from "@/lib/originals-config";
import { r2OriginalsActive } from "@/lib/originals";
import { R2Error } from "@/lib/r2";
import { parseTagList } from "@/lib/upload-links";
import { staffExpiry } from "@/lib/upload-defaults";
import { creatorsForUpload, uploaderCreator, withUploaderName, type CreatorDraft } from "@/lib/creator-rules";
import { CreatorError, resolveCreators } from "@/lib/creators";
import { pictureRole } from "@/lib/access-grant-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { presentForClient } from "@/lib/media-server";
import type { DuplicateMatch } from "@/lib/content-sha256";

export const runtime = "nodejs";
// Background imports answer in seconds; the in-request path (before the migration) and big
// selections' metadata lookups get the same room as a regular upload.
export const maxDuration = 300;

/**
 * Big files (over the Cloudinary limit, or over the 50 MB in-request cap) are copied
 * server-to-server from Dropbox into R2 by background jobs; their bytes never pass through
 * this request or the browser. Sizes come from the Chooser, or from Dropbox metadata for
 * Extension ids. Without R2 they keep the old path (and its 50 MB limit).
 */
function isLarge(file: DropboxFileRef): boolean {
  if (file.bytes == null) return false;
  return file.bytes > DROPBOX_MAX_FILE_BYTES || needsOriginalStorage(file.bytes, mimeFromDropboxName(file.name));
}

async function withSizes(files: DropboxFileRef[], token: string | null): Promise<DropboxFileRef[]> {
  if (!token) return files;
  return Promise.all(
    files.map(async (file) => {
      if (file.bytes != null || !file.id) return file;
      const meta = await dropboxFileMetadata(file.id, token, file.name);
      return meta ? { ...file, name: file.name.startsWith("id:") ? meta.name : file.name, bytes: meta.size } : file;
    }),
  );
}

function applySessionCookie(res: NextResponse, setCookie: string | null) {
  if (setCookie) {
    res.cookies.set(DROPBOX_SESSION_COOKIE, setCookie, cookieOpts(60 * 60 * 24 * 30));
  }
  return res;
}

function authError(err: unknown): NextResponse | null {
  if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "dropbox_auth") {
    const message = err instanceof Error ? err.message : "Dropbox authorization required.";
    return NextResponse.json({ error: message, code: "dropbox_auth" }, { status: 401 });
  }
  return null;
}

function keyList(value: unknown): Set<string> {
  return new Set(Array.isArray(value) ? value.filter((k): k is string => typeof k === "string" && k.length > 0) : []);
}

/**
 * POST /api/upload/dropbox
 *
 * `mode: "check"` (also the old name `"hash"`): metadata only, nothing is downloaded. Each file
 * comes back with its name, size, and type, plus the file already in ALMDAM it looks like: the
 * same bytes (known from an earlier Dropbox import of the same Dropbox content hash) or the same
 * file name. The page decides from that (lib/dropbox-import-rules.ts `duplicateDecision`).
 *
 * `mode: "import"`: with the background import ready (CRON_SECRET and
 * 20261109120000_dropbox_import_jobs.sql), every file becomes one job and the answer comes back at
 * once; a few runs download each file once and store it with this form's facilities, tags,
 * Creators, Uploaded by, and expiry, skipping files whose bytes are already in ALMDAM (unless
 * listed in `allow_duplicate`). Otherwise small files are imported in this request (a few at a
 * time, each downloaded once) and big ones still become R2 jobs.
 */
export async function POST(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const rec = body as {
    mode?: unknown;
    files?: unknown;
    facility_ids?: unknown;
    uploaded_by?: unknown;
    tags?: unknown;
    skip?: unknown;
    versions?: unknown;
    allow_duplicate?: unknown;
    expires_on?: unknown;
    expiry_action?: unknown;
    /** "Who made this?" from the Upload form. Missing means the signed-in person. */
    creators?: unknown;
  };

  const parsed = parseDropboxFileList(rec.files);
  if (parsed.length === 0) {
    return NextResponse.json({ error: "No Dropbox files provided." }, { status: 400 });
  }
  if (parsed.length > DROPBOX_MAX_FILES) {
    return NextResponse.json({ error: tooManyFilesMessage(DROPBOX_MAX_FILES) }, { status: 400 });
  }

  const mode = rec.mode === "import" ? "import" : "check";
  const { token, setCookie } = await resolveAccessToken(request);

  if (mode === "check") {
    try {
      const r2 = await r2OriginalsActive();
      const checked = await checkDropboxFiles(parsed, token);
      const known = await knownContentSha256(checked.map((f) => f.dropbox_content_hash ?? ""));
      const shaOf = (f: (typeof checked)[number]) => (f.dropbox_content_hash ? (known.get(f.dropbox_content_hash) ?? "") : "");
      const byHash = await findAssetsByContentSha256(checked.map(shaOf).filter(Boolean));
      const byName = await findAssetsByFilename(checked.filter((f) => !byHash[shaOf(f)]).map((f) => f.name));
      const raw = new Map<string, DuplicateMatch>();
      for (const file of checked) {
        const hit = byHash[shaOf(file)] ?? byName[file.name.trim().toLowerCase()];
        if (hit) raw.set(file.key, hit);
      }
      const role = pictureRole(auth);
      const media = raw.size > 0 ? await mediaDelivery({ assetIds: mediaIdsOf([...raw.values()]) }) : null;
      return applySessionCookie(
        NextResponse.json({
          files: checked.map((f) => {
            const hit = raw.get(f.key);
            return {
              key: f.key,
              id: f.id,
              name: f.name,
              link: f.link,
              bytes: f.bytes,
              mime: f.mime,
              // Old pages read these two; the hash is known only for bytes an earlier import read.
              content_sha256: shaOf(f),
              large: r2 && isLarge(f),
              ...(hit && media ? { match: presentForClient(role, hit, media) } : {}),
            };
          }),
        }),
        setCookie,
      );
    } catch (err) {
      const auth = authError(err);
      if (auth) return applySessionCookie(auth, setCookie);
      const message = err instanceof Error ? err.message : "Could not read Dropbox files.";
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  if (!oauthConfigured() && parsed.some((f) => !f.link)) {
    return NextResponse.json(
      { error: "Dropbox OAuth is not configured (DROPBOX_APP_SECRET).", code: "dropbox_auth" },
      { status: 401 },
    );
  }

  const skip = keyList(rec.skip);
  const allowDuplicate = keyList(rec.allow_duplicate);
  const versions = new Map<string, string>();
  if (Array.isArray(rec.versions)) {
    for (const row of rec.versions) {
      if (!row || typeof row !== "object") continue;
      const key = typeof (row as { key?: unknown }).key === "string" ? (row as { key: string }).key : "";
      const assetId =
        typeof (row as { asset_id?: unknown }).asset_id === "string" ? (row as { asset_id: string }).asset_id : "";
      if (key && isUuid(assetId)) versions.set(key, assetId);
    }
  } else if (rec.versions && typeof rec.versions === "object") {
    for (const [key, assetId] of Object.entries(rec.versions as Record<string, unknown>)) {
      if (typeof assetId === "string" && isUuid(assetId)) versions.set(key, assetId);
    }
  }

  const facilityIds = Array.isArray(rec.facility_ids)
    ? rec.facility_ids.map((id) => String(id).trim()).filter((id) => isUuid(id))
    : [];
  const uploadedBy = actorLabel(typeof rec.uploaded_by === "string" ? rec.uploaded_by : "", auth.email);
  // "Who made this?" from the Upload form, as for /api/upload; missing means the signed-in person.
  // Never blank: an empty list is refused. Background jobs keep it on the job until the file lands.
  const uploader = uploaderCreator(auth, typeof rec.uploaded_by === "string" ? rec.uploaded_by : null, auth.displayName);
  const parsedCreators = creatorsForUpload(rec.creators, uploader);
  if (!parsedCreators.ok) return NextResponse.json({ error: parsedCreators.error }, { status: 400 });
  let creators: CreatorDraft[];
  try {
    creators = withUploaderName(await resolveCreators(parsedCreators.creators), uploader);
  } catch (error) {
    if (error instanceof CreatorError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
  // The form sends a comma list; an array (several tags) is accepted too.
  const tags = parseTagList(Array.isArray(rec.tags) ? rec.tags : typeof rec.tags === "string" ? rec.tags : "");
  const expiry = staffExpiry({
    enabled: await getFeatureFlag("asset_expiry_enabled"),
    expiresOn: rec.expires_on,
    expiryAction: rec.expiry_action,
  });
  if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });
  const { expiresAt, expiryAction } = expiry;

  const importFiles: DropboxFileRef[] = parsed.filter((f) => !skip.has(f.key));
  if (importFiles.length === 0) {
    return applySessionCookie(
      NextResponse.json({ ok: true, background: false, redirect: "/upload", uploaded: 0, versioned: 0, skipped: skip.size, jobs: 0 }),
      setCookie,
    );
  }
  const r2Active = await r2OriginalsActive();
  const origin = selfOrigin(request);

  // Every size in the background: the answer comes back before anything is downloaded.
  if (await importJobsReady()) {
    try {
      const started = await createDropboxImportJobs({
        files: importFiles,
        token,
        actor: { email: auth.email, id: auth.id },
        facilityIds,
        tags,
        uploadedBy,
        expiresAt,
        expiryAction,
        versions,
        allowDuplicate,
        r2Active,
        maxBytes: MAX_ORIGINAL_BYTES,
        creators,
      });
      if (started.jobs.length > 0) {
        after(async () => {
          await kickOffDropboxImport(origin);
        });
      }
      return applySessionCookie(
        NextResponse.json({
          ok: true,
          background: true,
          redirect: "/upload",
          batch_id: started.batchId,
          jobs: started.jobs.length,
          skipped: skip.size,
          failed: started.failed.map((f) => ({ name: f.filename, error: f.error })),
          uploaded: 0,
          versioned: 0,
        }),
        setCookie,
      );
    } catch (err) {
      const authErr = authError(err);
      if (authErr) return applySessionCookie(authErr, setCookie);
      const message = err instanceof Error ? err.message : "Could not start the Dropbox import.";
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  // Before the migration (or without CRON_SECRET): big files as R2 jobs, small ones here.
  const useJobs = r2Active;
  let files: DropboxFileRef[];
  try {
    files = useJobs ? await withSizes(importFiles, token) : importFiles;
  } catch (err) {
    const auth = authError(err);
    if (auth) return applySessionCookie(auth, setCookie);
    files = importFiles;
  }
  const jobFiles = useJobs ? files.filter(isLarge) : [];
  const directFiles = files.filter((f) => !jobFiles.includes(f));
  if (jobFiles.length > 0 && !jobsConfigured()) {
    return NextResponse.json({ error: JOBS_NOT_CONFIGURED }, { status: 503 });
  }
  let jobs: Awaited<ReturnType<typeof createDropboxR2Jobs>> = [];
  if (jobFiles.length > 0) {
    try {
      jobs = await createDropboxR2Jobs({
        files: jobFiles,
        token,
        actor: { email: auth.email, id: auth.id },
        facilityIds,
        tags,
        uploadedBy,
        expiresAt,
        expiryAction,
        versions,
        maxBytes: MAX_ORIGINAL_BYTES,
        creators,
      });
    } catch (err) {
      const authErr = authError(err);
      if (authErr) return applySessionCookie(authErr, setCookie);
      const message =
        err instanceof R2Error || err instanceof Error ? err.message : "Could not start the Dropbox copy.";
      return NextResponse.json({ error: message }, { status: err instanceof R2Error ? err.status : 400 });
    }
    const ids = jobs.map((job) => job.id);
    after(async () => {
      for (const id of ids) await triggerJobRun(origin, id);
    });
  }
  if (directFiles.length === 0) {
    return applySessionCookie(
      NextResponse.json({ ok: true, background: false, redirect: "/upload", uploaded: 0, versioned: 0, skipped: skip.size, jobs: jobs.length }),
      setCookie,
    );
  }
  try {
    const result = await importDropboxFiles({
      files: directFiles,
      token,
      facilityIds,
      uploadedBy,
      tags,
      skip: new Set(),
      versions,
      expiresAt,
      expiryAction,
      creators,
      skipStoredCopies: { allowDuplicate },
    });
    if (result.assets.length === 0 && result.duplicates.length === 0 && result.failed.length > 0 && jobs.length === 0) {
      return applySessionCookie(NextResponse.json({ error: result.failed[0].error }, { status: 400 }), setCookie);
    }
    // Big files still copying: land on Upload, where their progress shows.
    const redirect =
      jobs.length > 0
        ? "/upload"
        : result.uploaded > 0
          ? "/review"
          : result.versioned === 1
            ? `/assets/${[...versions.values()][0]}`
            : "/";
    return applySessionCookie(
      NextResponse.json({
        ok: true,
        background: false,
        redirect,
        uploaded: result.uploaded,
        versioned: result.versioned,
        skipped: skip.size,
        duplicates: result.duplicates.length,
        failed: result.failed.map((f) => ({ name: f.filename, error: f.error })),
        jobs: jobs.length,
      }),
      setCookie,
    );
  } catch (err) {
    const auth = authError(err);
    if (auth) return applySessionCookie(auth, setCookie);
    const message = err instanceof Error ? err.message : "Dropbox import failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
