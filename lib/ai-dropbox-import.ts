import "server-only";

import { findAssetsByContentSha256, findAssetsByFilename } from "./assets";
import { DROPBOX_MAX_FILE_BYTES, mimeFromDropboxName, type DropboxFileRef } from "./dropbox";
import {
  directLinkSize,
  dropboxEnvAccessToken,
  dropboxFileMetadata,
  hashDropboxFiles,
  importDropboxFiles,
} from "./dropbox-server";
import { uploaderCreator, type CreatorDraft } from "./creator-rules";
import {
  createDropboxR2Jobs,
  JOBS_NOT_CONFIGURED,
  jobsConfigured,
  listDropboxR2Jobs,
  triggerJobRun,
  type DropboxJobView,
} from "./dropbox-r2-jobs";
import { needsOriginalStorage } from "./large-upload";
import {
  duplicateDecision,
  duplicateView,
  type DropboxSource,
  type DuplicateChoice,
  type DuplicateMatchLite,
} from "./mcp-contribute-rules";
import { r2OriginalsActive } from "./originals";
import { MAX_ORIGINAL_BYTES, formatBytesShort } from "./originals-config";

/**
 * Dropbox import for AI apps: the same split as POST /api/upload/dropbox, server to server.
 *
 * - A shared file link becomes a direct `dl.dropboxusercontent.com` link and is read with a plain
 *   GET (no token, no path-root header), like a Chooser link.
 * - A path or id needs a Dropbox token. AI calls carry no browser Dropbox session, so this uses
 *   the server token (DROPBOX_ACCESS_TOKEN), the same fallback the Upload page uses when nobody
 *   connected Dropbox in that browser. Every Dropbox RPC goes through the helpers that set
 *   `Dropbox-API-Path-Root` for team spaces and retry the member home namespace.
 * - Big files (over the Cloudinary limit or 50 MB) become Dropbox → R2 jobs that copy in the
 *   background; small files are copied to Cloudinary in this call. File bytes never pass
 *   through the MCP response.
 * - Before anything is copied, small files are hashed and checked for duplicates (content, then
 *   filename); big files are checked by filename. A match waits for the AI's choice.
 */

export const AI_DROPBOX_MAX_FILES = 10;
export const DROPBOX_TOKEN_MISSING =
  "Importing by Dropbox path needs ALMDAM's server Dropbox connection, which is not set up. Share the file in Dropbox and pass its shared link instead.";

export type ImportFileResult = {
  file: string;
  status: "imported" | "copying" | "skipped" | "needs_choice" | "failed";
  asset_id?: string;
  new_version_of?: string;
  job_id?: string;
  size_bytes?: number;
  duplicate?: ReturnType<typeof duplicateView>;
  error?: string;
};

type Prepared = {
  index: number;
  ref: DropboxFileRef;
  size: number;
  large: boolean;
  choice: DuplicateChoice | null;
};

function plainError(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && (error as { code?: string }).code === "dropbox_auth") {
    return "Dropbox refused ALMDAM's server connection. Ask an admin to check it, or use a shared link.";
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

export async function aiDropboxImport(input: {
  files: { source: Extract<DropboxSource, { ok: true }>; choice: DuplicateChoice | null }[];
  actor: { email: string; userId: string; connectionId: string };
  facilityIds: string[];
  tags: string[];
  uploadedBy: string;
  expiresAt: string | null;
  expiryAction: "restrict" | "archive";
  origin: string;
  /** Runs after the response (job hand-off). */
  later: (task: () => Promise<void>) => void;
  /** "Who made this?", already resolved. Left out, the connected person. */
  creators?: readonly CreatorDraft[];
}): Promise<ImportFileResult[]> {
  const token = dropboxEnvAccessToken() || null;
  const useJobs = await r2OriginalsActive();
  const results: ImportFileResult[] = input.files.map((file) => ({ file: file.source.name, status: "failed" }));
  const prepared: Prepared[] = [];

  // Real names and sizes first (Dropbox metadata for paths, a one-byte read for links).
  for (const [index, file] of input.files.entries()) {
    const source = file.source;
    try {
      if (source.kind === "path") {
        if (!token) {
          results[index] = { file: source.name, status: "failed", error: DROPBOX_TOKEN_MISSING };
          continue;
        }
        const meta = await dropboxFileMetadata(source.id, token, source.name);
        if (!meta) {
          results[index] = { file: source.name, status: "failed", error: "Dropbox could not find that file, or it is a folder." };
          continue;
        }
        prepared.push({
          index,
          ref: { key: `${index}:${source.id}`, id: source.id, name: meta.name, link: null, bytes: meta.size },
          size: meta.size,
          large: false,
          choice: file.choice,
        });
      } else {
        const size = await directLinkSize(source.link);
        if (size == null) {
          results[index] = {
            file: source.name,
            status: "failed",
            error: "Could not open that shared link. It may be private, expired, or not a file.",
          };
          continue;
        }
        prepared.push({
          index,
          ref: { key: `${index}:link`, id: null, name: source.name, link: source.link, bytes: size },
          size,
          large: false,
          choice: file.choice,
        });
      }
    } catch (error) {
      results[index] = { file: source.name, status: "failed", error: plainError(error, "Could not reach Dropbox.") };
    }
  }

  for (const item of prepared) {
    const mime = mimeFromDropboxName(item.ref.name);
    item.large = item.size > DROPBOX_MAX_FILE_BYTES || needsOriginalStorage(item.size, mime);
    results[item.index] = { file: item.ref.name, status: "failed", size_bytes: item.size };
    if (item.size === 0) {
      results[item.index].error = "That Dropbox file is empty.";
      item.large = false;
      item.size = -1;
    } else if (item.large && !useJobs && item.size > DROPBOX_MAX_FILE_BYTES) {
      results[item.index].error = `"${item.ref.name}" is bigger than 50 MB, and big-file storage is turned off.`;
      item.size = -1;
    } else if (item.large && useJobs && item.size > MAX_ORIGINAL_BYTES) {
      results[item.index].error = `"${item.ref.name}" is bigger than ${formatBytesShort(MAX_ORIGINAL_BYTES)}.`;
      item.size = -1;
    }
  }
  const live = prepared.filter((item) => item.size > 0);
  // Without R2, files the page would reduce still take the old in-request path (50 MB cap).
  for (const item of live) if (!useJobs) item.large = false;

  // Duplicates: small files by content then filename (downloaded once to hash, like the page's
  // "hash" step); big files by filename only (they are not downloaded here).
  const matches = new Map<number, DuplicateMatchLite>();
  const small = live.filter((item) => !item.large);
  const hashes = new Map<number, string>();
  for (const item of small) {
    try {
      const [hashed] = await hashDropboxFiles([item.ref], token);
      hashes.set(item.index, hashed.content_sha256);
      item.ref = { ...item.ref, name: hashed.name };
    } catch (error) {
      results[item.index] = { file: item.ref.name, status: "failed", error: plainError(error, "Could not read that file from Dropbox.") };
      item.size = -1;
    }
  }
  const readable = live.filter((item) => item.size > 0);
  const byHash = await findAssetsByContentSha256([...hashes.values()]);
  const unmatched = readable.filter((item) => !(hashes.get(item.index) && byHash[hashes.get(item.index)!]));
  const byName = unmatched.length > 0 ? await findAssetsByFilename(unmatched.map((item) => item.ref.name)) : {};
  for (const item of readable) {
    const hash = hashes.get(item.index);
    const hit = (hash && byHash[hash]) || byName[item.ref.name.trim().toLowerCase()];
    if (hit) matches.set(item.index, { id: hit.id, filename: hit.filename, status: hit.status, kind: hit.kind });
  }

  const versions = new Map<string, string>();
  const go: Prepared[] = [];
  for (const item of readable) {
    const decision = duplicateDecision(matches.get(item.index) ?? null, item.choice);
    if (decision.action === "ask") {
      results[item.index] = { file: item.ref.name, status: "needs_choice", size_bytes: item.size, duplicate: duplicateView(decision.match) };
      continue;
    }
    if (decision.action === "skip") {
      results[item.index] = { file: item.ref.name, status: "skipped", size_bytes: item.size };
      continue;
    }
    if (decision.action === "version") versions.set(item.ref.key, decision.assetId);
    go.push(item);
  }

  const jobFiles = go.filter((item) => item.large);
  const directFiles = go.filter((item) => !item.large);

  if (jobFiles.length > 0) {
    if (!jobsConfigured()) {
      for (const item of jobFiles) results[item.index] = { file: item.ref.name, status: "failed", error: JOBS_NOT_CONFIGURED };
    } else {
      // One job per file, so one bad file does not stop the rest.
      for (const item of jobFiles) {
        try {
          const [job] = await createDropboxR2Jobs({
            files: [item.ref],
            token,
            actor: { email: input.actor.email, id: input.actor.userId },
            facilityIds: input.facilityIds,
            tags: input.tags,
            uploadedBy: input.uploadedBy,
            expiresAt: input.expiresAt,
            expiryAction: input.expiryAction,
            versions,
            maxBytes: MAX_ORIGINAL_BYTES,
            creators: input.creators,
          });
          results[item.index] = {
            file: job.filename,
            status: "copying",
            job_id: job.id,
            size_bytes: job.size,
            ...(versions.get(item.ref.key) ? { new_version_of: versions.get(item.ref.key) } : {}),
          };
          const origin = input.origin;
          input.later(async () => {
            await triggerJobRun(origin, job.id);
          });
        } catch (error) {
          results[item.index] = { file: item.ref.name, status: "failed", error: plainError(error, "Could not start the Dropbox copy.") };
        }
      }
    }
  }

  for (const item of directFiles) {
    try {
      const out = await importDropboxFiles({
        files: [item.ref],
        token,
        facilityIds: input.facilityIds,
        uploadedBy: input.uploadedBy,
        tags: input.tags,
        skip: new Set(),
        versions,
        expiresAt: input.expiresAt,
        expiryAction: input.expiryAction,
        actor: { userId: input.actor.userId, aiConnectionId: input.actor.connectionId },
        creators:
          input.creators && input.creators.length > 0
            ? [...input.creators]
            : [uploaderCreator({ id: input.actor.userId, email: input.actor.email }, input.uploadedBy)],
      });
      const done = out.assets[0];
      results[item.index] = done
        ? {
            file: done.filename,
            status: "imported",
            asset_id: done.assetId,
            size_bytes: item.size,
            ...(done.version ? { new_version_of: done.assetId } : {}),
          }
        : { file: item.ref.name, status: "failed", error: out.failed[0]?.error ?? "Nothing was imported." };
    } catch (error) {
      results[item.index] = { file: item.ref.name, status: "failed", error: plainError(error, "Dropbox import failed.") };
    }
  }

  return results;
}

/** This person's Dropbox copies (never anyone else's), restarting any that stopped moving. */
export async function aiImportStatus(input: {
  email: string;
  jobIds: string[] | null;
  origin: string;
  later: (task: () => Promise<void>) => void;
}): Promise<DropboxJobView[]> {
  const jobs = await listDropboxR2Jobs({ email: input.email, isAdmin: false });
  const wanted = input.jobIds && input.jobIds.length > 0 ? jobs.filter((job) => input.jobIds!.includes(job.id)) : jobs;
  const stalled = wanted.filter((job) => job.stalled).map((job) => job.id);
  if (stalled.length > 0) {
    input.later(async () => {
      for (const id of stalled) await triggerJobRun(input.origin, id);
    });
  }
  return wanted;
}
