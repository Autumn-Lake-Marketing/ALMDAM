import "server-only";
import { createHmac, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { scheduleAiTagging, type AiTagJob } from "@/lib/ai-tags";
import type { CreatorDraft } from "@/lib/creator-rules";
import {
  addAssetVersion,
  facilitySlug,
  firstFacilityName,
  insertAsset,
  isUuid,
} from "@/lib/assets";
import { intakeBuffer, intakeState } from "@/lib/original-intake";
import type { IntakeState } from "@/lib/original-intake-rules";
import { db } from "@/lib/db";
import { asDropboxContentHash } from "@/lib/dropbox-content-hash";
import { DROPBOX_INLINE_CONCURRENCY, DROPBOX_METADATA_CONCURRENCY } from "@/lib/dropbox-import-rules";
import { cookieHeaderValue } from "@/lib/link-access";
import {
  DROPBOX_MAX_FILE_BYTES,
  DROPBOX_MAX_FILES,
  DROPBOX_UPLOADED_BY,
  dropboxFolderPath,
  isAllowedDropboxDirectLink,
  joinDropboxPath,
  mimeFromDropboxName,
  normalizeDropboxPath,
  parseChooserFiles,
  type DropboxFileRef,
} from "@/lib/dropbox";
import { buildPathRootHeader, type DropboxRootInfo } from "@/lib/dropbox-path-root";

export const DROPBOX_SESSION_COOKIE = "almdam_dropbox";
export const DROPBOX_OAUTH_COOKIE = "almdam_dropbox_oauth";

const DROPBOX_AUTH = "https://www.dropbox.com/oauth2/authorize";
const DROPBOX_TOKEN = "https://api.dropboxapi.com/oauth2/token";
const DROPBOX_ACCOUNT = "https://api.dropboxapi.com/2/users/get_current_account";
const DROPBOX_DOWNLOAD = "https://content.dropboxapi.com/2/files/download";
const DROPBOX_PATH_ROOT = "Dropbox-API-Path-Root";
const DROPBOX_SCOPES = "files.content.read files.metadata.read account_info.read";
/** One account lookup per token per import batch, not one per file. */
const PATH_ROOT_TTL_MS = 5 * 60 * 1000;

export type DropboxHashedFile = DropboxFileRef & {
  content_sha256: string;
  mime: string;
  bytes: number;
};

/** A picked file after the metadata-only check (nothing downloaded). */
export type DropboxCheckedFile = DropboxFileRef & {
  mime: string;
  /** Dropbox's own `content_hash` (4 MiB block SHA-256), when a token could read the metadata. */
  dropbox_content_hash: string | null;
};

export type DropboxSession = {
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
};

function hmacSecret(): string {
  return process.env.DROPBOX_APP_SECRET || process.env.DATABASE_URL || "";
}

function hmac(payload: string): string {
  const secret = hmacSecret();
  if (!secret) throw new Error("Dropbox is not configured.");
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function signaturesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function signPayload(value: unknown): string {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${hmac(payload)}`;
}

function parseSigned<T>(value: string | undefined, check: (raw: unknown) => T | null): T | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!payload || !sig) return null;
  try {
    if (!signaturesMatch(sig, hmac(payload))) return null;
    return check(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

export function dropboxAppKey(): string {
  return (process.env.NEXT_PUBLIC_DROPBOX_APP_KEY ?? process.env.DROPBOX_APP_KEY ?? "").trim();
}

export function dropboxAppSecret(): string {
  return (process.env.DROPBOX_APP_SECRET ?? "").trim();
}

export function dropboxEnvAccessToken(): string {
  return (process.env.DROPBOX_ACCESS_TOKEN ?? "").trim();
}

export function chooserConfigured(): boolean {
  return Boolean(dropboxAppKey());
}

export function oauthConfigured(): boolean {
  return Boolean(dropboxAppKey() && dropboxAppSecret()) || Boolean(dropboxEnvAccessToken());
}

export function cookieOpts(maxAge: number): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge,
  };
}

export function signDropboxSession(session: DropboxSession): string {
  return signPayload(session);
}

export function parseDropboxSession(value: string | undefined): DropboxSession | null {
  return parseSigned(value, (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.access_token !== "string" || !rec.access_token) return null;
    return {
      access_token: rec.access_token,
      refresh_token: typeof rec.refresh_token === "string" && rec.refresh_token ? rec.refresh_token : null,
      expires_at: typeof rec.expires_at === "number" ? rec.expires_at : 0,
    };
  });
}

export function signOauthState(nonce: string, returnTo: string): string {
  return signPayload({ n: nonce, r: returnTo });
}

export function parseOauthState(value: string | undefined): { n: string; r: string } | null {
  return parseSigned(value, (raw) => {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    if (typeof rec.n !== "string" || !rec.n || typeof rec.r !== "string") return null;
    return { n: rec.n, r: rec.r };
  });
}

export function newOauthNonce(): string {
  return randomBytes(16).toString("base64url");
}

export function oauthRedirectUri(request: Request): string {
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "") ?? "https";
  return `${proto}://${host}/api/dropbox/oauth/callback`;
}

export function authorizeUrl(input: {
  redirectUri: string;
  state: string;
  requireRole?: string | null;
}): string {
  const params = new URLSearchParams({
    client_id: dropboxAppKey(),
    response_type: "code",
    token_access_type: "offline",
    redirect_uri: input.redirectUri,
    state: input.state,
    scope: DROPBOX_SCOPES,
  });
  if (input.requireRole === "work" || input.requireRole === "personal") {
    params.set("require_role", input.requireRole);
  }
  return `${DROPBOX_AUTH}?${params.toString()}`;
}

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

async function tokenRequest(body: URLSearchParams): Promise<DropboxSession> {
  const res = await fetch(DROPBOX_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await res.json()) as TokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || "Dropbox authorization failed.");
  }
  const expiresIn = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 14400;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? null,
    expires_at: Date.now() + (expiresIn - 60) * 1000,
  };
}

export async function exchangeOauthCode(code: string, redirectUri: string): Promise<DropboxSession> {
  const body = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    client_id: dropboxAppKey(),
    client_secret: dropboxAppSecret(),
    redirect_uri: redirectUri,
  });
  return tokenRequest(body);
}

async function refreshSession(session: DropboxSession): Promise<DropboxSession> {
  if (!session.refresh_token || !dropboxAppSecret()) return session;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: session.refresh_token,
    client_id: dropboxAppKey(),
    client_secret: dropboxAppSecret(),
  });
  const next = await tokenRequest(body);
  return {
    ...next,
    refresh_token: next.refresh_token ?? session.refresh_token,
  };
}

export async function resolveAccessToken(
  request: Request,
): Promise<{ token: string | null; session: DropboxSession | null; setCookie: string | null }> {
  const envToken = dropboxEnvAccessToken();
  const parsed = parseDropboxSession(cookieHeaderValue(request, DROPBOX_SESSION_COOKIE));
  if (parsed?.access_token) {
    if (parsed.expires_at > Date.now()) {
      return { token: parsed.access_token, session: parsed, setCookie: null };
    }
    try {
      const refreshed = await refreshSession(parsed);
      return {
        token: refreshed.access_token,
        session: refreshed,
        setCookie: signDropboxSession(refreshed),
      };
    } catch {
      return { token: envToken || null, session: null, setCookie: null };
    }
  }
  return { token: envToken || null, session: null, setCookie: null };
}

function isDirectLink(link: string): boolean {
  return isAllowedDropboxDirectLink(link);
}

async function readLimited(res: Response, filename: string): Promise<Buffer> {
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > DROPBOX_MAX_FILE_BYTES) {
    throw new Error(`File "${filename}" is too large (max 50 MB).`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > DROPBOX_MAX_FILE_BYTES) {
    throw new Error(`File "${filename}" is too large (max 50 MB).`);
  }
  return buf;
}

async function fetchFromLink(file: DropboxFileRef): Promise<{ buffer: Buffer; name: string; mime: string }> {
  if (!file.link) throw new Error(`File "${file.name}" has no Dropbox link.`);
  if (!isDirectLink(file.link)) {
    throw new Error(`File "${file.name}" has a link that is not a Dropbox download link.`);
  }
  const res = await fetch(file.link, {
    headers: { "User-Agent": "ALMDAM/dropbox-import" },
    redirect: "follow",
  });
  if (!res.ok) {
    throw new Error(`Could not download "${file.name}" from Dropbox (${res.status}).`);
  }
  const buffer = await readLimited(res, file.name);
  return {
    buffer,
    name: file.name,
    mime: mimeFromDropboxName(file.name, res.headers.get("content-type")),
  };
}

/** Why a background download of a Dropbox link stopped: retry later, or the link is gone. */
export class DropboxLinkError extends Error {
  readonly kind: "expired" | "transient" | "too_large";
  constructor(message: string, kind: "expired" | "transient" | "too_large") {
    super(message);
    this.kind = kind;
  }
}

/**
 * One GET of a Dropbox download link (a Chooser direct link or a `files/get_temporary_link`
 * link), capped at the in-request limit. Background `direct` jobs read each file this way exactly
 * once. Only Dropbox download hosts are fetched.
 */
export async function downloadDropboxLink(
  link: string,
  filename: string,
): Promise<{ buffer: Buffer; name: string; mime: string }> {
  if (!isDirectLink(link)) throw new DropboxLinkError(`"${filename}" has a link that is not a Dropbox download link.`, "expired");
  let res: Response;
  try {
    res = await fetch(link, {
      headers: { "User-Agent": "ALMDAM/dropbox-import" },
      redirect: "follow",
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    throw new DropboxLinkError("Dropbox did not answer.", "transient");
  }
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
    await res.body?.cancel().catch(() => undefined);
    throw new DropboxLinkError("The Dropbox link expired.", "expired");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new DropboxLinkError("Dropbox is busy.", "transient");
  }
  let buffer: Buffer;
  try {
    buffer = await readLimited(res, filename);
  } catch (error) {
    if (error instanceof Error && error.message.includes("too large")) throw new DropboxLinkError(error.message, "too_large");
    throw new DropboxLinkError("The Dropbox connection dropped.", "transient");
  }
  return { buffer, name: filename, mime: mimeFromDropboxName(filename, res.headers.get("content-type")) };
}

type PathRootCacheEntry = { header: string | null; expiresAt: number };

const pathRootCache = new Map<string, PathRootCacheEntry>();
const pathRootInflight = new Map<string, Promise<string | null>>();

function tokenCacheKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Account lookup only. Not routed through dropboxApiFetch (that would recurse). */
async function loadPathRootHeader(token: string): Promise<{ header: string | null; cache: boolean }> {
  try {
    const res = await fetch(DROPBOX_ACCOUNT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "null",
    });
    if (!res.ok) return { header: null, cache: false };
    const data = (await res.json()) as { root_info?: DropboxRootInfo | null };
    return { header: buildPathRootHeader(data.root_info), cache: true };
  } catch {
    return { header: null, cache: false };
  }
}

async function resolvePathRootHeader(token: string): Promise<string | null> {
  const key = tokenCacheKey(token);
  const cached = pathRootCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.header;

  const pending = pathRootInflight.get(key);
  if (pending) return pending;

  const job = loadPathRootHeader(token)
    .then((result) => {
      if (result.cache) {
        pathRootCache.set(key, { header: result.header, expiresAt: Date.now() + PATH_ROOT_TTL_MS });
      }
      return result.header;
    })
    .finally(() => {
      pathRootInflight.delete(key);
    });
  pathRootInflight.set(key, job);
  return job;
}

/**
 * Dropbox file RPC. Adds Dropbox-API-Path-Root when the member's root
 * namespace differs from their home namespace. `omitPathRoot` is the
 * home-namespace retry. oauth2/token and users/get_current_account stay
 * outside this helper.
 */
async function dropboxApiFetch(
  url: string,
  token: string,
  headers: Record<string, string>,
  omitPathRoot = false,
  body?: string,
): Promise<{ response: Response; pathRoot: string | null }> {
  const pathRoot = omitPathRoot ? null : await resolvePathRootHeader(token);
  const next: Record<string, string> = { ...headers };
  if (pathRoot) next[DROPBOX_PATH_ROOT] = pathRoot;
  next.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { method: "POST", headers: next, body });
  return { response, pathRoot };
}

type DropboxApiFailure = {
  status: number;
  errorSummary: string | null;
  pathNotFound: boolean;
  auth: boolean;
};

async function readDropboxApiFailure(res: Response): Promise<DropboxApiFailure> {
  let errorSummary: string | null = null;
  let pathNotFound = false;
  try {
    const body = (await res.json()) as {
      error_summary?: unknown;
      error?: { ".tag"?: unknown; path?: { ".tag"?: unknown } };
    };
    if (typeof body.error_summary === "string" && body.error_summary.trim()) {
      errorSummary = body.error_summary.trim();
    }
    const pathTag =
      body.error?.path && typeof body.error.path === "object" ? body.error.path[".tag"] : undefined;
    pathNotFound =
      (errorSummary ?? "").includes("path/not_found") ||
      (body.error?.[".tag"] === "path" && pathTag === "not_found");
  } catch {
    errorSummary = null;
  }
  return {
    status: res.status,
    errorSummary,
    pathNotFound,
    auth: res.status === 401 || res.status === 403,
  };
}

function dropboxAuthError(): Error {
  const err = new Error("Dropbox authorization expired. Connect Dropbox and try again.");
  (err as Error & { code?: string }).code = "dropbox_auth";
  return err;
}

function dropboxDownloadError(name: string, errorSummary: string | null, status: number): Error {
  const detail = errorSummary || `HTTP ${status}`;
  return new Error(`Could not download "${name}" from Dropbox: ${detail}`);
}

function apiResultName(res: Response, fallback: string): string {
  const raw = res.headers.get("dropbox-api-result");
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { name?: unknown };
    return typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : fallback;
  } catch {
    return fallback;
  }
}

function downloadArgHeaders(path: string): Record<string, string> {
  return {
    "Dropbox-API-Arg": JSON.stringify({ path }),
    "User-Agent": "ALMDAM/dropbox-import",
  };
}

async function readDownloadedFile(
  res: Response,
  fallbackName: string,
): Promise<{ buffer: Buffer; name: string; mime: string }> {
  const name = apiResultName(res, fallbackName);
  const buffer = await readLimited(res, name);
  return {
    buffer,
    name,
    mime: mimeFromDropboxName(name, res.headers.get("content-type")),
  };
}

export async function downloadDropboxByPath(
  path: string,
  token: string,
  fallbackName: string,
): Promise<{ buffer: Buffer; name: string; mime: string }> {
  return downloadViaApi(path, token, fallbackName);
}

async function downloadViaApi(
  path: string,
  token: string,
  fallbackName: string,
): Promise<{ buffer: Buffer; name: string; mime: string }> {
  const first = await dropboxApiFetch(DROPBOX_DOWNLOAD, token, downloadArgHeaders(path));
  if (first.response.ok) return readDownloadedFile(first.response, fallbackName);
  const firstName = apiResultName(first.response, fallbackName);
  const firstErr = await readDropboxApiFailure(first.response);
  if (firstErr.auth) throw dropboxAuthError();
  // Team root can 404 a file that lives in the member home namespace. One retry, no header.
  if (first.pathRoot && firstErr.pathNotFound) {
    const second = await dropboxApiFetch(DROPBOX_DOWNLOAD, token, downloadArgHeaders(path), true);
    if (second.response.ok) return readDownloadedFile(second.response, firstName);
    const secondName = apiResultName(second.response, firstName);
    const secondErr = await readDropboxApiFailure(second.response);
    if (secondErr.auth) throw dropboxAuthError();
    throw dropboxDownloadError(
      secondName,
      secondErr.errorSummary ?? firstErr.errorSummary,
      secondErr.status,
    );
  }
  throw dropboxDownloadError(firstName, firstErr.errorSummary, firstErr.status);
}

export async function fetchDropboxBytes(
  file: DropboxFileRef,
  token: string | null,
): Promise<{ buffer: Buffer; name: string; mime: string }> {
  if (file.bytes != null && file.bytes > DROPBOX_MAX_FILE_BYTES) {
    throw new Error(`File "${file.name}" is too large (max 50 MB).`);
  }
  if (file.link && isDirectLink(file.link)) {
    try {
      return await fetchFromLink(file);
    } catch (err) {
      if (!file.id || !token) throw err;
    }
  }
  const path = file.id;
  if (path && token) {
    const name = file.name.startsWith("id:") ? path : file.name;
    return downloadViaApi(path, token, name);
  }
  if (file.link) {
    // Only Dropbox download hosts are fetched without a token (no open fetch).
    throw new Error(`File "${file.name}" has a link that is not a Dropbox download link.`);
  }
  const err = new Error("Dropbox is not connected. Connect Dropbox on /upload, then retry.");
  (err as Error & { code?: string }).code = "dropbox_auth";
  throw err;
}

async function sha256Buffer(buffer: Buffer): Promise<string> {
  return createHash("sha256").update(buffer).digest("hex");
}

export function parseDropboxFileList(raw: unknown): DropboxFileRef[] {
  if (!Array.isArray(raw)) return [];
  const fromChooser = parseChooserFiles(raw);
  if (fromChooser.length > 0) return fromChooser;
  const out: DropboxFileRef[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (typeof row === "string") {
      const id = normalizeDropboxPath(row);
      if (!id) continue;
      out.push({ key: id, id, name: id, link: null, bytes: null });
      continue;
    }
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const id = normalizeDropboxPath(rec.id ?? rec.file_id);
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id ?? "";
    const link = typeof rec.link === "string" && rec.link.trim() ? rec.link.trim() : null;
    if (!id && !link) continue;
    if (!name) continue;
    const size = Number(rec.bytes);
    out.push({
      key: typeof rec.key === "string" && rec.key ? rec.key : id || link || `name:${i}:${name}`,
      id,
      name,
      link,
      bytes: Number.isFinite(size) && size >= 0 ? size : null,
    });
  }
  return out;
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

export async function hashDropboxFiles(
  files: DropboxFileRef[],
  token: string | null,
): Promise<DropboxHashedFile[]> {
  if (files.length === 0) return [];
  if (files.length > DROPBOX_MAX_FILES) {
    throw new Error(`Too many files (max ${DROPBOX_MAX_FILES}).`);
  }
  return mapPool(files, 2, async (file) => {
    const fetched = await fetchDropboxBytes(file, token);
    const content_sha256 = await sha256Buffer(fetched.buffer);
    return {
      ...file,
      name: fetched.name,
      content_sha256,
      mime: fetched.mime,
      bytes: fetched.buffer.length,
    };
  });
}

/**
 * Metadata only, no download: name, size, type, and Dropbox's `content_hash` for each picked
 * file (one `files/get_metadata` per file when there is a token and an id, a few at a time).
 * Chooser files without a token keep what the Chooser sent. Used for the duplicate check before
 * an import, so every file is downloaded once, by the import itself.
 */
export async function checkDropboxFiles(
  files: DropboxFileRef[],
  token: string | null,
): Promise<DropboxCheckedFile[]> {
  return mapPool(files, DROPBOX_METADATA_CONCURRENCY, async (file) => {
    const meta = token && file.id ? await dropboxFileMetadata(file.id, token, file.name) : null;
    const name = meta && (file.name.startsWith("id:") || !file.name) ? meta.name : file.name;
    return {
      ...file,
      name,
      bytes: meta?.size ?? file.bytes,
      mime: mimeFromDropboxName(name),
      dropbox_content_hash: meta?.contentHash ?? null,
    };
  });
}

/**
 * Checks the facilities and names their folder ("unassigned" without one). The name is no longer
 * a storage location (originals are keyed by slot in R2); it is kept for job rows and logs.
 */
export async function dropboxFolderFor(facilityIds: string[]): Promise<string> {
  const ids = facilityIds.filter((id) => isUuid(id));
  if (ids.length === 0) return "asset-library/unassigned";
  const name = await firstFacilityName(ids);
  if (!name) throw new Error("Unknown facility.");
  return `asset-library/${facilitySlug(name)}`;
}

/**
 * A file already in ALMDAM with exactly these bytes (current file or an earlier version of a file
 * that is not deleted), or null. Background imports skip such a file unless the person chose
 * "Upload anyway".
 */
export async function findStoredCopy(contentSha256: string): Promise<{ id: string; filename: string } | null> {
  const { rows } = await db().query<{ id: string; filename: string }>(
    `select a.id::text as id, a.filename
       from asset_library.assets a
      where (to_jsonb(a)->>'purged_at') is null
        and (a.content_sha256 = $1
             or exists (select 1 from asset_library.asset_versions v where v.asset_id = a.id and v.content_sha256 = $1))
      order by a.created_at
      limit 1`,
    [contentSha256],
  );
  return rows[0] ?? null;
}

export type DropboxFileSettings = {
  facilityIds: string[];
  uploadedBy: string | null;
  tags: string[];
  expiresAt?: string | null;
  expiryAction?: "restrict" | "archive";
  uploadBatchId?: string | null;
  /** Who made the new file (resolved). Left out, the database credits the uploader. */
  creators?: readonly CreatorDraft[];
  /** Activity attribution when an AI app imports for a person. */
  actor?: { userId: string; aiConnectionId: string } | null;
};

/**
 * Stores one downloaded Dropbox file exactly like a staff upload: the original in R2 (the image
 * engine makes every picture; nothing goes to Cloudinary), then a Pending
 * asset with the form's facilities, tags, Creators, Uploaded by, and expiry (or a new version of
 * `versionOf`). Shared by the in-request import and the background `direct` jobs, so both write
 * the same rows.
 */
export async function storeDropboxFile(input: {
  slotId: string;
  fetched: { buffer: Buffer; name: string; mime: string };
  contentSha256: string;
  folder: string;
  intake: IntakeState;
  versionOf: string | null;
  settings: DropboxFileSettings;
}): Promise<{ assetId: string; version: boolean; aiJob: AiTagJob }> {
  const { fetched, settings } = input;
  const stored = await intakeBuffer(input.intake, {
    slotId: input.slotId,
    bytes: fetched.buffer,
    mime: fetched.mime,
    filename: fetched.name,
  });
  const uploadedBy = settings.uploadedBy?.trim() || DROPBOX_UPLOADED_BY;
  const attribution = settings.actor ? { actorUserId: settings.actor.userId, aiConnectionId: settings.actor.aiConnectionId } : {};
  if (input.versionOf) {
    if (!isUuid(input.versionOf)) throw new Error("Invalid version asset id.");
    await addAssetVersion(input.versionOf, {
      cloudinaryPublicId: stored.cloudinaryPublicId,
      cloudinaryUrl: stored.cloudinaryUrl,
      filename: fetched.name,
      mimeType: fetched.mime,
      fileSizeBytes: fetched.buffer.length,
      uploadedBy,
      contentSha256: input.contentSha256,
      width: stored.width,
      height: stored.height,
      hasAlpha: stored.hasAlpha,
      original: stored.original,
      ...attribution,
    });
    return {
      assetId: input.versionOf,
      version: true,
      aiJob: { assetId: input.versionOf, cloudinaryPublicId: stored.cloudinaryPublicId, mimeType: fetched.mime },
    };
  }
  await insertAsset({
    id: input.slotId,
    cloudinaryPublicId: stored.cloudinaryPublicId,
    cloudinaryUrl: stored.cloudinaryUrl,
    filename: fetched.name,
    mimeType: fetched.mime,
    fileSizeBytes: fetched.buffer.length,
    facilityIds: settings.facilityIds.filter((id) => isUuid(id)),
    uploadedBy,
    tags: settings.tags,
    source: "dropbox",
    status: "pending",
    contentSha256: input.contentSha256,
    width: stored.width,
    height: stored.height,
    hasAlpha: stored.hasAlpha,
    uploadBatchId: settings.uploadBatchId ?? null,
    expiresAt: settings.expiresAt ?? null,
    expiryAction: settings.expiryAction ?? "restrict",
    original: stored.original,
    creators: settings.creators,
    ...attribution,
  });
  return {
    assetId: input.slotId,
    version: false,
    aiJob: { assetId: input.slotId, cloudinaryPublicId: stored.cloudinaryPublicId, mimeType: fetched.mime },
  };
}

function isDropboxAuthError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "dropbox_auth");
}

/**
 * Imports Dropbox files inside the request: each file is downloaded once, a few at a time
 * (`DROPBOX_INLINE_CONCURRENCY`), and stored with `storeDropboxFile`. Used before the background
 * import migration is applied (or without CRON_SECRET) and by AI apps. One file failing does not
 * stop the others; its reason is in `failed`. A Dropbox sign-in problem still stops the import.
 */
export async function importDropboxFiles(input: {
  files: DropboxFileRef[];
  token: string | null;
  facilityIds: string[];
  uploadedBy: string | null;
  tags: string[];
  skip: Set<string>;
  versions: Map<string, string>;
  expiresAt?: string | null;
  expiryAction?: "restrict" | "archive";
  /** Activity attribution when an AI app imports for a person. */
  actor?: { userId: string; aiConnectionId: string } | null;
  /** Who made the new files (resolved). Dropbox imports credit the signed-in person. */
  creators?: readonly CreatorDraft[];
  /**
   * Skip a file whose bytes are already in ALMDAM (after its one download), except the keys listed
   * in `allowDuplicate` ("Upload anyway") and new versions. Off for AI apps, which check first.
   */
  skipStoredCopies?: { allowDuplicate: Set<string> };
}): Promise<{
  uploaded: number;
  versioned: number;
  skipped: number;
  /** One row per imported file: the new asset, or the asset that got a new version. */
  assets: { key: string; assetId: string; version: boolean; filename: string }[];
  /** Files that were already in ALMDAM (same bytes). */
  duplicates: { key: string; filename: string; assetId: string }[];
  /** Files that could not be imported, with a plain reason. */
  failed: { key: string; filename: string; error: string }[];
}> {
  const remaining = input.files.filter((f) => !input.skip.has(f.key));
  if (remaining.length === 0) {
    return { uploaded: 0, versioned: 0, skipped: input.files.length, assets: [], duplicates: [], failed: [] };
  }

  const folder = await dropboxFolderFor(input.facilityIds);
  // Every file keeps its original in R2 (when R2 originals are on); Cloudinary gets its copy too
  // unless the image engine makes every picture (lib/original-intake-rules.ts).
  const intake = await intakeState();
  const settings: DropboxFileSettings = {
    facilityIds: input.facilityIds,
    uploadedBy: input.uploadedBy,
    tags: input.tags,
    expiresAt: input.expiresAt ?? null,
    expiryAction: input.expiryAction ?? "restrict",
    uploadBatchId: randomUUID(),
    creators: input.creators,
    actor: input.actor ?? null,
  };
  const aiJobs: AiTagJob[] = [];
  const assets: { key: string; assetId: string; version: boolean; filename: string }[] = [];
  const duplicates: { key: string; filename: string; assetId: string }[] = [];
  const failed: { key: string; filename: string; error: string }[] = [];
  let authError: unknown = null;

  await mapPool(remaining, DROPBOX_INLINE_CONCURRENCY, async (file) => {
    if (authError) return;
    try {
      const fetched = await fetchDropboxBytes(file, input.token);
      const contentSha256 = await sha256Buffer(fetched.buffer);
      const versionOf = input.versions.get(file.key) ?? null;
      if (input.skipStoredCopies && !versionOf && !input.skipStoredCopies.allowDuplicate.has(file.key)) {
        const copy = await findStoredCopy(contentSha256);
        if (copy) {
          duplicates.push({ key: file.key, filename: fetched.name, assetId: copy.id });
          return;
        }
      }
      const stored = await storeDropboxFile({
        slotId: randomUUID(),
        fetched,
        contentSha256,
        folder,
        intake,
        versionOf,
        settings,
      });
      aiJobs.push(stored.aiJob);
      assets.push({ key: file.key, assetId: stored.assetId, version: stored.version, filename: fetched.name });
    } catch (error) {
      if (isDropboxAuthError(error)) {
        authError = error;
        return;
      }
      failed.push({ key: file.key, filename: file.name, error: error instanceof Error ? error.message : "Dropbox import failed." });
    }
  });

  scheduleAiTagging(aiJobs);
  // Files stored before Dropbox refused the token stay (a second pick skips them as copies).
  if (authError) throw authError;
  const versioned = assets.filter((row) => row.version).length;
  return {
    uploaded: assets.length - versioned,
    versioned,
    skipped: input.skip.size,
    assets,
    duplicates,
    failed,
  };
}

const DROPBOX_LIST_FOLDER = "https://api.dropboxapi.com/2/files/list_folder";
const DROPBOX_LIST_CONTINUE = "https://api.dropboxapi.com/2/files/list_folder/continue";
const DROPBOX_LIST_CAP = 4000;

export type DropboxFolderEntry = {
  tag: "file" | "folder";
  name: string;
  path: string;
  size: number | null;
  contentHash: string | null;
};

function parseFolderEntry(raw: unknown): DropboxFolderEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { ".tag"?: unknown; name?: unknown; path_display?: unknown; size?: unknown; content_hash?: unknown };
  const tag = row[".tag"] === "folder" ? "folder" : row[".tag"] === "file" ? "file" : null;
  if (!tag || typeof row.name !== "string" || typeof row.path_display !== "string") return null;
  return {
    tag,
    name: row.name,
    path: row.path_display,
    size: typeof row.size === "number" ? row.size : null,
    contentHash: typeof row.content_hash === "string" ? row.content_hash : null,
  };
}

/** List one Dropbox folder. Recursive listings page until Dropbox is done, capped so one request stays bounded. */
export async function listDropboxFolder(
  token: string,
  folderPath: string,
  recursive: boolean,
): Promise<{ entries: DropboxFolderEntry[]; truncated: boolean }> {
  const path = dropboxFolderPath(folderPath);
  if (folderPath.trim().includes("..")) throw new Error("That folder path is not valid.");
  const entries: DropboxFolderEntry[] = [];
  let cursor: string | null = null;
  let first = true;
  let truncated = false;

  while (entries.length < DROPBOX_LIST_CAP) {
    const url = first ? DROPBOX_LIST_FOLDER : DROPBOX_LIST_CONTINUE;
    const payload = first
      ? JSON.stringify({ path, recursive, limit: 200, include_non_downloadable_files: false })
      : JSON.stringify({ cursor });
    const listed = await dropboxApiFetch(url, token, { "Content-Type": "application/json" }, false, payload);
    let response = listed.response;
    const pathRoot = listed.pathRoot;
    if (!response.ok && first && pathRoot) {
      const failure = await readDropboxApiFailure(response);
      if (failure.auth) throw dropboxAuthError();
      if (failure.pathNotFound) {
        const second = await dropboxApiFetch(url, token, { "Content-Type": "application/json" }, true, payload);
        response = second.response;
      } else {
        throw new Error(failure.errorSummary || "Could not list that Dropbox folder.");
      }
    }
    if (!response.ok) {
      const failure = await readDropboxApiFailure(response);
      if (failure.auth) throw dropboxAuthError();
      throw new Error(failure.errorSummary || "Could not list that Dropbox folder.");
    }
    const body = (await response.json()) as { entries?: unknown[]; cursor?: string; has_more?: boolean };
    for (const raw of body.entries ?? []) {
      const entry = parseFolderEntry(raw);
      if (entry) entries.push(entry);
      if (entries.length >= DROPBOX_LIST_CAP) {
        truncated = true;
        break;
      }
    }
    first = false;
    if (truncated || !body.has_more || !body.cursor) break;
    cursor = body.cursor;
  }

  return { entries, truncated };
}

const DROPBOX_TEMPORARY_LINK = "https://api.dropboxapi.com/2/files/get_temporary_link";
const DROPBOX_METADATA = "https://api.dropboxapi.com/2/files/get_metadata";
const DROPBOX_THUMBNAIL = "https://content.dropboxapi.com/2/files/get_thumbnail_v2";

/**
 * JSON RPC with the same team-space rules as files/download: the path-root header when the
 * account has a team root, and one retry against the home namespace on `path/not_found`.
 */
async function dropboxJsonRpc<T>(url: string, token: string, payload: unknown, name: string): Promise<T> {
  const body = JSON.stringify(payload);
  const first = await dropboxApiFetch(url, token, { "Content-Type": "application/json" }, false, body);
  if (first.response.ok) return (await first.response.json()) as T;
  const firstErr = await readDropboxApiFailure(first.response);
  if (firstErr.auth) throw dropboxAuthError();
  if (first.pathRoot && firstErr.pathNotFound) {
    const second = await dropboxApiFetch(url, token, { "Content-Type": "application/json" }, true, body);
    if (second.response.ok) return (await second.response.json()) as T;
    const secondErr = await readDropboxApiFailure(second.response);
    if (secondErr.auth) throw dropboxAuthError();
    throw dropboxDownloadError(name, secondErr.errorSummary ?? firstErr.errorSummary, secondErr.status);
  }
  throw dropboxDownloadError(name, firstErr.errorSummary, firstErr.status);
}

/**
 * Four-hour download link for one file, plus its real name and size (server-to-server R2
 * copies read it with Range requests). The link is a capability: never log or return it.
 */
export async function dropboxTemporaryLink(
  path: string,
  token: string,
  fallbackName: string,
): Promise<{ link: string; name: string; size: number; contentHash: string | null }> {
  const data = await dropboxJsonRpc<{ link?: unknown; metadata?: { name?: unknown; size?: unknown; content_hash?: unknown } }>(
    DROPBOX_TEMPORARY_LINK,
    token,
    { path },
    fallbackName,
  );
  const size = Number(data.metadata?.size);
  if (typeof data.link !== "string" || !data.link.startsWith("https://") || !Number.isFinite(size) || size < 0) {
    throw new Error(`Could not open "${fallbackName}" in Dropbox.`);
  }
  const name = typeof data.metadata?.name === "string" && data.metadata.name.trim() ? data.metadata.name.trim() : fallbackName;
  return { link: data.link, name, size, contentHash: asDropboxContentHash(data.metadata?.content_hash) };
}

/** Name and size of a Dropbox file (the Extension sends ids without sizes). */
export async function dropboxFileMetadata(
  path: string,
  token: string,
  fallbackName: string,
): Promise<{ name: string; size: number; contentHash: string | null } | null> {
  try {
    const data = await dropboxJsonRpc<{ ".tag"?: unknown; name?: unknown; size?: unknown; content_hash?: unknown }>(
      DROPBOX_METADATA,
      token,
      { path },
      fallbackName,
    );
    const size = Number(data.size);
    if (data[".tag"] !== "file" || !Number.isFinite(size)) return null;
    return {
      name: typeof data.name === "string" ? data.name : fallbackName,
      size,
      contentHash: asDropboxContentHash(data.content_hash),
    };
  } catch (error) {
    if (error && typeof error === "object" && (error as { code?: string }).code === "dropbox_auth") throw error;
    return null;
  }
}

/** Dropbox's own JPEG preview (up to 2048×1536) for an image, or null when it has none. */
export async function dropboxThumbnail(path: string, token: string): Promise<Buffer | null> {
  const arg = JSON.stringify({
    resource: { ".tag": "path", path },
    format: "jpeg",
    size: "w2048h1536",
    mode: "fitone_bestfit",
  });
  for (const omitPathRoot of [false, true]) {
    try {
      const { response, pathRoot } = await dropboxApiFetch(
        DROPBOX_THUMBNAIL,
        token,
        { "Dropbox-API-Arg": arg, "User-Agent": "ALMDAM/dropbox-import" },
        omitPathRoot,
      );
      if (response.ok) {
        const buffer = Buffer.from(await response.arrayBuffer());
        return buffer.length > 0 && buffer.length < 9 * 1024 * 1024 ? buffer : null;
      }
      if (!pathRoot) return null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Total size of a Chooser direct link (one-byte Range read), or null. */
export async function directLinkSize(link: string): Promise<number | null> {
  if (!isDirectLink(link)) return null;
  try {
    const res = await fetch(link, {
      headers: { Range: "bytes=0-0", "User-Agent": "ALMDAM/dropbox-import" },
      redirect: "follow",
    });
    await res.body?.cancel().catch(() => undefined);
    const range = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
    if (res.status === 206 && range) return Number(range[1]);
    const length = Number(res.headers.get("content-length"));
    return res.status === 200 && Number.isFinite(length) ? length : null;
  } catch {
    return null;
  }
}

export { isDirectLink as isDropboxDirectLink };

export { joinDropboxPath };
