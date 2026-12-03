/** Dropbox Chooser + Extension file refs. Client-safe parsers (no secrets). */

import { sanitizeNextPath } from "./safe-next";

export const DROPBOX_MAX_FILE_BYTES = 50 * 1024 * 1024;
/**
 * Files per Dropbox pick. Every file imports in the background a few at a time, so this only
 * bounds one request's metadata lookups; above DROPBOX_SOFT_LIMIT (lib/dropbox-import-rules.ts)
 * the Upload page asks first.
 */
export const DROPBOX_MAX_FILES = 1000;

/** Default `uploaded_by` when staff leave the field empty — labels intake without a schema change. */
export const DROPBOX_UPLOADED_BY = "Dropbox";

export type DropboxFileRef = {
  key: string;
  id: string | null;
  name: string;
  link: string | null;
  bytes: number | null;
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  gif: "image/gif",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  webm: "video/webm",
  avi: "video/x-msvideo",
  pdf: "application/pdf",
  ai: "application/postscript",
  eps: "application/postscript",
  ps: "application/postscript",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

export function mimeFromDropboxName(filename: string, fallback?: string | null): string {
  const trimmed = (fallback ?? "").split(";")[0].trim().toLowerCase();
  if (trimmed && trimmed !== "application/octet-stream" && trimmed !== "binary/octet-stream") {
    return trimmed;
  }
  const i = filename.lastIndexOf(".");
  const ext = i >= 0 ? filename.slice(i + 1).toLowerCase() : "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/** Dropbox API v2 ids are `id:…`; paths start with `/`. */
export function normalizeDropboxPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("id:") || trimmed.startsWith("/")) return trimmed;
  return `id:${trimmed}`;
}

export function dropboxFileKey(file: { id?: string | null; link?: string | null; name: string }, index: number): string {
  if (file.id) return file.id;
  if (file.link) return file.link;
  return `name:${index}:${file.name}`;
}

export function parseChooserFiles(raw: unknown): DropboxFileRef[] {
  if (!Array.isArray(raw)) return [];
  const out: DropboxFileRef[] = [];
  for (let i = 0; i < raw.length; i++) {
    const row = raw[i];
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    if (rec.isDir === true) continue;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) continue;
    const id = normalizeDropboxPath(rec.id);
    const link = typeof rec.link === "string" && rec.link.trim() ? rec.link.trim() : null;
    const size = Number(rec.bytes);
    const bytes = Number.isFinite(size) && size >= 0 ? size : null;
    out.push({
      key: dropboxFileKey({ id, link, name }, i),
      id,
      name,
      link,
      bytes,
    });
  }
  return out;
}

function firstParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function allParams(value: string | string[] | undefined): string[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Extension URI query: `file_id`, optional `file_ids`, optional JSON `files`. */
export function parseExtensionFileIds(
  input: URLSearchParams | { [key: string]: string | string[] | undefined },
): string[] {
  const read = (key: string): string[] => {
    if (input instanceof URLSearchParams) return input.getAll(key);
    return allParams(input[key]);
  };
  const seen = new Set<string>();
  const out: string[] = [];
  function add(raw: string) {
    for (const part of raw.split(",")) {
      const id = normalizeDropboxPath(part);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  for (const value of read("file_id")) add(value);
  for (const value of read("file_ids")) add(value);
  for (const value of read("files")) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        for (const row of rows) {
          if (typeof row === "string") add(row);
          else if (row && typeof row === "object" && "id" in row) add(String((row as { id: unknown }).id));
        }
        continue;
      } catch {
        add(trimmed);
        continue;
      }
    }
    add(trimmed);
  }
  return out;
}

export function extensionFileRefs(ids: string[]): DropboxFileRef[] {
  return ids.map((id) => ({
    key: id,
    id,
    name: id,
    link: null,
    bytes: null,
  }));
}

export function firstSearchParam(
  input: { [key: string]: string | string[] | undefined },
  key: string,
): string {
  return firstParam(input[key]).trim();
}

/** Dropbox root is an empty path. Other folders start with one slash and have no trailing slash. */
export function dropboxFolderPath(value: string): string {
  const trimmed = value.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}

/** Path of a file or folder relative to a listing root. Null when it is not inside that folder. */
export function dropboxRelPath(root: string, full: string): string | null {
  const base = dropboxFolderPath(root);
  const file = dropboxFolderPath(full);
  if (!file) return null;
  if (!base) return file.replace(/^\//, "");
  if (file.toLowerCase() === base.toLowerCase()) return null;
  const prefix = `${base.toLowerCase()}/`;
  if (!file.toLowerCase().startsWith(prefix)) return null;
  return file.slice(base.length + 1);
}

/** Join a Dropbox folder and a relative path into one absolute Dropbox path. */
export function joinDropboxPath(root: string, rel: string): string {
  const rest = rel.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (rest.includes("..")) return "";
  const base = dropboxFolderPath(root);
  if (!base) return `/${rest}`;
  return rest ? `${base}/${rest}` : base;
}

/**
 * Chooser direct links we are willing to fetch with a plain GET (no token).
 * Exact hosts only: `dl.dropboxusercontent.com`, any `*.dl.dropboxusercontent.com`,
 * and `dl.dropbox.com`, over https. Anything else (including look-alikes such as
 * `evildropboxusercontent.com`) is refused.
 */
export function isAllowedDropboxDirectLink(link: string | null | undefined): boolean {
  if (typeof link !== "string" || !link.trim()) return false;
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return (
    host === "dl.dropboxusercontent.com" ||
    host.endsWith(".dl.dropboxusercontent.com") ||
    host === "dl.dropbox.com"
  );
}

/** Only in-app relative paths (open-redirect guard). */
export function safeReturnTo(value: unknown, fallback = "/upload"): string {
  return sanitizeNextPath(typeof value === "string" ? value : null) ?? fallback;
}
