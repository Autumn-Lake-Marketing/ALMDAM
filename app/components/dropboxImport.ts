import type { DuplicateChoice, DuplicateMatch } from "@/app/components/DuplicateDialog";
import { addTags } from "@/app/components/reviewEnrichment";
import type { DropboxFileRef } from "@/lib/dropbox";
import type { AssetCreator } from "@/lib/creator-rules";
import { creatorPayload } from "@/app/components/CreatorPicker";
import {
  duplicateDecision,
  IMPORT_OFFLINE_MESSAGE,
  parseImportResponse,
  type ParsedResponse,
} from "@/lib/dropbox-import-rules";

export type DropboxCheckedClientFile = DropboxFileRef & {
  mime: string;
  /** Known only when an earlier Dropbox import read the same bytes. */
  content_sha256: string;
  /** Copied server-to-server into R2. */
  large?: boolean;
  /** The file already in ALMDAM this one looks like (same bytes, or the same name). */
  match?: DuplicateMatch;
};

/** The form as it is when the import is sent (read then, so a tag typed while waiting is kept). */
export type DropboxImportMetadata = {
  facilityIds: string[];
  uploadedBy: string;
  tags: string[];
  tagInput: string;
  expiresOn?: string;
  expiryAction?: "restrict" | "archive";
  /** "Who made this?". Left out, the server credits the signed-in person. */
  creators?: readonly AssetCreator[];
};

export type DropboxImportResult = {
  redirect: string;
  /** Files importing in the background (every size once the background import is set up). */
  jobs: number;
  background: boolean;
  /** Imported in the request (before the background import is set up). */
  uploaded: number;
  /** Skipped because the same file is already in ALMDAM. */
  alreadyThere: number;
  /** Files that could not start, with a plain reason. */
  failed: { name: string; error: string }[];
  /** This pick's upload batch (its files land together in Review), when the server made jobs. */
  batchId: string | null;
};

type ClientError = Error & { code?: string };

function clientError(message: string, code?: string): ClientError {
  const err = new Error(message) as ClientError;
  err.code = code;
  return err;
}

/**
 * POSTs to the Dropbox route and reads the answer as text first. A timeout page, a crash, or a
 * dropped connection becomes a friendly sentence (some files may already be in Review), never
 * `Unexpected token … is not valid JSON`.
 */
async function postDropbox<T extends Record<string, unknown>>(body: unknown, fallbackError: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/upload/dropbox", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw clientError(IMPORT_OFFLINE_MESSAGE);
  }
  let text = "";
  try {
    text = await res.text();
  } catch {
    text = "";
  }
  const parsed: ParsedResponse<T> = parseImportResponse<T>(res.status, text, fallbackError);
  if (!parsed.ok) throw clientError(parsed.error, parsed.code);
  return parsed.data;
}

/** Metadata only (nothing is downloaded): names, sizes, and the files in ALMDAM they look like. */
export async function checkDropboxSelection(files: DropboxFileRef[]): Promise<DropboxCheckedClientFile[]> {
  const data = await postDropbox<{ files?: DropboxCheckedClientFile[] }>({ mode: "check", files }, "Could not read Dropbox files.");
  return data.files ?? [];
}

export async function completeDropboxImport(input: {
  files: DropboxFileRef[];
  metadata: DropboxImportMetadata;
  skip: string[];
  versions: { key: string; asset_id: string }[];
  /** "Upload anyway": keep these even when the same bytes are already in ALMDAM. */
  allowDuplicate?: string[];
}): Promise<DropboxImportResult> {
  const m = input.metadata;
  const data = await postDropbox<{
    redirect?: string;
    jobs?: number;
    background?: boolean;
    uploaded?: number;
    versioned?: number;
    duplicates?: number;
    failed?: { name: string; error: string }[];
    batch_id?: string;
  }>(
    {
      mode: "import",
      files: input.files,
      facility_ids: m.facilityIds,
      uploaded_by: m.uploadedBy,
      tags: addTags(m.tags, m.tagInput).join(","),
      expires_on: m.expiresOn ?? "",
      expiry_action: m.expiryAction ?? "restrict",
      skip: input.skip,
      versions: input.versions,
      allow_duplicate: input.allowDuplicate ?? [],
      ...(m.creators ? { creators: creatorPayload(m.creators) } : {}),
    },
    "Dropbox import failed.",
  );
  return {
    redirect: data.redirect ?? "/review",
    jobs: Number(data.jobs) || 0,
    background: data.background === true,
    uploaded: (Number(data.uploaded) || 0) + (Number(data.versioned) || 0),
    alreadyThere: Number(data.duplicates) || 0,
    failed: Array.isArray(data.failed) ? data.failed : [],
    batchId: typeof data.batch_id === "string" && data.batch_id ? data.batch_id : null,
  };
}

/**
 * The Dropbox import from the Upload page and the Extension page:
 * 1. check (metadata only) and decide each file's duplicate case (`duplicateDecision`): the same
 *    bytes skip quietly, the same name and size import and are checked again after the one
 *    download, the same name with another size asks (upload, skip, or add as a new version);
 * 2. import with the form's values read at that moment (`metadata()`), so tags, Creators, and
 *    facilities chosen while the check ran are kept.
 */
export async function importDropboxWithDupCheck(input: {
  files: DropboxFileRef[];
  metadata: () => DropboxImportMetadata;
  prompt: (file: File, match: DuplicateMatch) => Promise<DuplicateChoice>;
}): Promise<(DropboxImportResult & { skippedAsCopies: number }) | { empty: true; skippedAsCopies: number }> {
  const checked = await checkDropboxSelection(input.files);
  const skip: string[] = [];
  const versions: { key: string; asset_id: string }[] = [];
  const allowDuplicate: string[] = [];
  let skippedAsCopies = 0;
  for (const file of checked) {
    const decision = duplicateDecision(file, file.match);
    if (decision === "skip") {
      skip.push(file.key);
      skippedAsCopies += 1;
      continue;
    }
    if (decision !== "ask" || !file.match) continue;
    const choice = await input.prompt(new File([], file.name, { type: file.mime }), file.match);
    if (choice === "skip") skip.push(file.key);
    else if (choice === "version") versions.push({ key: file.key, asset_id: file.match.id });
    else allowDuplicate.push(file.key);
  }
  if (skip.length >= checked.length) return { empty: true, skippedAsCopies };
  const result = await completeDropboxImport({
    // Only what identifies each file goes back; the server reads the rest again.
    files: checked.map(({ key, id, name, link, bytes }) => ({ key, id, name, link, bytes })),
    metadata: input.metadata(),
    skip,
    versions,
    allowDuplicate,
  });
  return { ...result, skippedAsCopies };
}

export function dropboxOauthHref(returnTo: string): string {
  return `/api/dropbox/oauth?return_to=${encodeURIComponent(returnTo)}`;
}
