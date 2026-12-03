import "server-only";

import { after } from "next/server";
import { z } from "zod";
import { hasRole } from "./auth-rules";
import { can, canApproveUploads } from "./access-grant-rules";
import { aiDropboxImport, aiImportStatus, AI_DROPBOX_MAX_FILES } from "./ai-dropbox-import";
import {
  aiUploadProgress,
  AiUploadError,
  cancelAiUpload,
  finishAiUpload,
  loadAiUpload,
  startAiUpload,
  type AiUploadProgress,
  type UploadInstructions,
} from "./ai-uploads";
import { analysisKeywords } from "./ai-analysis";
import { confirmReasons } from "./ai-confirm-rules";
import { enforceAssetExpiry, loadExpiryState } from "./asset-expiry";
import { approveExpiryBlock } from "./asset-expiry-rules";
import {
  ACCESS_REQUESTS_OFF,
  ACCESS_SHARE_DEFAULT_DAYS,
  assetNeedsAccessRequest,
  assetVisibleForAccessRequest,
  DELIVERABLE_KINDS,
  INTENDED_USES,
  parseAccessRequestBody,
  parseStaffRequestBody,
} from "./asset-request-rules";
import { createAccessRequest, createStaffAssetRequest, fulfilAssetRequest, getStaffRequest, type StaffRequest } from "./asset-requests";
import { applyReview, findAssetsByContentSha256, findAssetsByFilename, getAsset, listDescriptiveTags } from "./assets";
import { bulkAddTags, bulkAddToCollection, bulkRemoveTags, loadBulkAssets } from "./bulk-actions";
import { parseTagList } from "./bulk";
import { countOpenCollectionLinks, listOwnCollections } from "./collections";
import { collectionRights, reachesCollections } from "./collection-access-rules";
import { asSha256Hex } from "./content-sha256";
import { mimeFromDropboxName } from "./dropbox";
import {
  accessRequestsEnabled,
  assetExpiryEnabled,
  releaseRestrictionBlocksApprove,
  shareLinkLoginEnabled,
  shareLinkPasswordEnabled,
  shareLinksEnabled,
} from "./feature-flags";
import { isReleaseEndedRestriction, parseLibraryShareBody } from "./library-share";
import {
  canEditAssetDetails,
  canEditAssetTags,
  canSuggestAssetTags,
  collectionAddAllowed,
  confirmationNeeded,
  DUPLICATE_CHOICES,
  duplicateDecision,
  duplicateView,
  fulfilShareRecord,
  parseDropboxSource,
  planAiUpload,
  REQUEST_PEOPLE_ANSWERS,
  requestRecordFromArgs,
  SHARE_OPENERS,
  shareOpenerLabel,
  type DropboxSource,
  type DuplicateMatchLite,
} from "./mcp-contribute-rules";
import { accessFulfilRefusal } from "./mcp-review-rules";
import { CONTRIBUTE_TOOL_RULES, type ContributeToolName } from "./mcp-tool-rules";
import {
  confirmOrPreview,
  confirmTokenField,
  defineTool,
  READ_ONLY,
  resolveFacilityIds,
  RESTRICTION_WORDS,
  STATUS_WORDS,
  ToolRefusal,
  url,
  type AnyToolSpec,
  type ToolContext,
  type ToolOutput,
  type ToolSpec,
} from "./mcp-tools";
import { r2OriginalsActive } from "./originals";
import { MAX_ORIGINAL_BYTES } from "./originals-config";
import { pgErrorCode } from "./pg-errors";
import { enforceReleaseRestrictions } from "./photo-releases";
import { R2Error } from "./r2";
import { parseShareAccessBody } from "./share-access-rules";
import { splitTagText, staffExpiry, staffUploadedBy } from "./upload-defaults";
import { MAX_CREATORS, parseCreatorList, type CreatorDraft } from "./creator-rules";
import { CreatorError, resolveCreators } from "./creators";

/** "Who made this?" for AI uploads (Review page fixes, item 9): names, emails, or `Name <email>`. */
const CREATORS_ARG = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(MAX_CREATORS)
  .optional()
  .describe(
    "Who made the file (the photographer, designer, or agency): names, emails, or 'Name <email>'. An email that belongs to an ALMDAM person credits them. Left out, the person you act for. Never empty.",
  );

/** The tool's creators argument, checked like the Upload page; undefined when it was left out. */
async function creatorsArg(value: readonly string[] | undefined): Promise<CreatorDraft[] | undefined> {
  if (value === undefined) return undefined;
  const parsed = parseCreatorList([...value]);
  if (!parsed.ok) throw new ToolRefusal(parsed.error);
  try {
    return await resolveCreators(parsed.creators);
  } catch (error) {
    if (error instanceof CreatorError) throw new ToolRefusal(error.message);
    throw error;
  }
}

/**
 * Contribute tools for the AI connector (phase 2): uploads, Dropbox import, duplicate checks,
 * tags and details, new versions, requests, and adding files to the person's own collections.
 *
 * Every tool runs the same checks as the page or route behind it, as the person who connected:
 * the Contribute level and their role on every call (lib/mcp-tool-rules.ts), the module toggles,
 * and the per-file rules (who may tag what, photo-release and expiry rules, share-link rules).
 * File bytes never pass through MCP: uploads go to presigned R2 URLs and Dropbox copies run
 * server to server. Bigger changes ask for a confirm_token first (lib/ai-confirm.ts).
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const WRITE_IDEMPOTENT = { ...WRITE, idempotentHint: true } as const;
const WRITE_DESTRUCTIVE = { ...WRITE, destructiveHint: true, idempotentHint: true } as const;

const RECORDED = "The call is recorded in ALMDAM's Activity log with an AI badge.";

/** Rule fields for a tool from the shared table, so gating is tested in one place. */
function rule(name: ContributeToolName) {
  const r = CONTRIBUTE_TOOL_RULES[name];
  return { name, level: r.level, minRole: r.minRole, capability: r.capability, module: r.module, write: r.write };
}

function contributeTool<S extends z.ZodRawShape>(
  name: ContributeToolName,
  spec: Omit<ToolSpec<S>, "name" | "level" | "minRole" | "capability" | "module" | "write">,
): AnyToolSpec {
  return defineTool({ ...rule(name), ...spec });
}

function person(ctx: ToolContext) {
  return { id: ctx.principal.userId, email: ctx.principal.email };
}

function actor(ctx: ToolContext) {
  return { id: ctx.principal.userId, email: ctx.principal.email, role: ctx.principal.role, aiConnectionId: ctx.principal.connectionId };
}

function later(task: () => Promise<void>): void {
  after(async () => {
    await task().catch(() => undefined);
  });
}

async function facilityIdsFrom(names: readonly string[] | undefined): Promise<string[]> {
  return (await resolveFacilityIds(names ?? [])).filter((id) => id !== "null");
}

// ---------------------------------------------------------------------------
// Shared upload pieces
// ---------------------------------------------------------------------------

const sha256Field = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/)
  .describe("SHA-256 of the whole file, as 64 hex characters (for example from `sha256sum`).");

const fileFields = {
  filename: z.string().min(1).max(255).describe("File name with its extension, like \"Garden Party.jpg\"."),
  size_bytes: z.number().int().min(1).max(MAX_ORIGINAL_BYTES).describe("Exact size of the file in bytes."),
  content_sha256: sha256Field,
  mime_type: z
    .string()
    .max(200)
    .regex(/^[\w.+-]+\/[\w.+-]+$/)
    .optional()
    .describe("File type, like \"image/jpeg\". Worked out from the extension when left out."),
  original_width: z.number().int().min(1).max(100000).optional().describe("Pixel width of the file, if you know it."),
  original_height: z.number().int().min(1).max(100000).optional().describe("Pixel height of the file, if you know it."),
  with_preview: z
    .boolean()
    .optional()
    .describe("No longer needed (ignored): ALMDAM makes every preview and size from the original itself."),
};

const ROUTE_WORDS: Record<string, string> = {
  direct: "One PUT. ALMDAM checks it and makes its previews when you finish.",
  reduce: "Big photo: send it in parts.",
  storage_only: "Big file: send it in parts. It is kept as the original only (no preview).",
};

function howToUpload(instructions: UploadInstructions): string[] {
  if (instructions.method === "single_put") {
    return [
      "PUT the whole file to put_url as the request body, for example: curl -X PUT --upload-file <file> \"<put_url>\".",
      "Then call finish_upload with upload_id.",
    ];
  }
  return [
    `Split the file into parts of part_size bytes (the last part is smaller). Part 1 starts at byte 0, part N at (N-1) × part_size.`,
    "PUT each part's bytes to its URL in part_urls. You do not need to keep the ETag replies.",
    `URLs work for 1 hour. Call get_upload_status for the next batch or fresh URLs (it lists missing parts).`,
    ...(instructions.preview_put_url ? ["Optional: PUT a JPEG/PNG/WebP copy under 9.5 MB to preview_put_url for previews."] : []),
    "Then call finish_upload with upload_id.",
  ];
}

function uploadView(ctx: ToolContext, uploadId: string, instructions: UploadInstructions) {
  return {
    upload_id: uploadId,
    ...instructions,
    how_to_upload: howToUpload(instructions),
    note: "These URLs are private to this upload. Do not share or post them.",
    manage: url(ctx, "/upload"),
  };
}

async function findDuplicate(hash: string, filename: string): Promise<DuplicateMatchLite | null> {
  const byHash = await findAssetsByContentSha256([hash]);
  const hit = byHash[hash] ?? (await findAssetsByFilename([filename]))[filename.trim().toLowerCase()];
  return hit ? { id: hit.id, filename: hit.filename, status: hit.status, kind: hit.kind } : null;
}

async function requireR2Uploads(): Promise<void> {
  if (!(await r2OriginalsActive())) {
    throw new ToolRefusal(
      "Uploading through an AI app needs ALMDAM's large-file storage (Cloudflare R2), which is turned off right now. Ask an admin, or upload in ALMDAM.",
    );
  }
}

/** Uploaders may version what they can open: Library files, and files waiting for review with the Review queue. */
async function versionTarget(ctx: ToolContext, assetId: string, fromDuplicate: boolean): Promise<string> {
  const assets = await loadBulkAssets([assetId]);
  const asset = assets.get(assetId);
  if (!asset) throw new ToolRefusal("No file has that id.");
  const opens = asset.status === "approved" || asset.status === "restricted" || can(ctx.principal, "review_queue") ||
    (asset.status === "archived" && hasRole(ctx.principal.role, "approver"));
  if (!fromDuplicate && !opens) {
    throw new ToolRefusal("You do not have access to that file.");
  }
  return asset.id;
}

function progressView(progress: AiUploadProgress, ctx: ToolContext, uploadId: string) {
  return {
    received: progress.received,
    ...(progress.part_count !== undefined
      ? {
          parts_done: progress.parts_done,
          part_count: progress.part_count,
          bytes_done: progress.bytes_done,
          missing_parts: progress.missing_parts,
        }
      : {}),
    ...(progress.preview_received !== undefined ? { preview_received: progress.preview_received } : {}),
    ...(progress.instructions ? uploadView(ctx, uploadId, progress.instructions) : {}),
  };
}

/** Upload and storage problems are already plain sentences without keys or URLs. */
function uploadRefusal(error: unknown): never {
  if (error instanceof AiUploadError || error instanceof R2Error) throw new ToolRefusal(error.message);
  throw error;
}

type FulfilArgs = {
  request_id: string;
  access?: "private_link" | "lift_restriction";
  asset_ids?: string[];
  collection_id?: string;
  delivery?: "full" | "watermarked";
  watermark_text?: string;
  watermark_position?: "ne" | "nw" | "se" | "sw";
  watermark_style?: "corner" | "cover" | "tiled";
  who_can_open?: (typeof SHARE_OPENERS)[number];
  password?: string;
  allowed_emails?: string[];
  allowed_min_role?: "viewer" | "contributor" | "approver" | "admin";
  expires_in_days?: number;
  confirm_token?: string;
};

/**
 * An access request: a private link to just the requested file, or lifting its restriction.
 * Review-level work (lib/mcp-review-rules.ts). The checks are the request page's
 * (fulfilAssetRequest): a file whose photo release ended is never shared, and the link is the
 * only way the restricted file shows. Lifting also follows the Approve rule for expired files.
 */
async function fulfilAccess(args: FulfilArgs, ctx: ToolContext, current: StaffRequest): Promise<ToolOutput> {
  const refusal = accessFulfilRefusal(ctx.principal.levels);
  if (refusal) throw new ToolRefusal(refusal);
  if (args.asset_ids || args.collection_id) throw new ToolRefusal("An access request is for one file. Leave out asset_ids and collection_id.");
  const assetId = current.target_asset_id;
  if (!assetId) throw new ToolRefusal("This access request has no file.");
  await Promise.all([enforceAssetExpiry({ assetIds: [assetId] }), enforceReleaseRestrictions({ assetIds: [assetId] })]);
  const asset = await getAsset(assetId);
  if (!asset) throw new ToolRefusal("The requested file no longer exists.");
  const flags = {
    shareLinksEnabled: shareLinksEnabled(ctx.flags),
    passwordEnabled: shareLinkPasswordEnabled(ctx.flags),
    loginEnabled: shareLinkLoginEnabled(ctx.flags),
    blockOnRelease: releaseRestrictionBlocksApprove(ctx.flags),
  };
  const requester = current.requester_email ?? current.requester_name ?? "the requester";
  const file = {
    filename: asset.filename,
    status: STATUS_WORDS[asset.status] ?? asset.status,
    ...(asset.status === "restricted" ? { restricted_because: RESTRICTION_WORDS[asset.restriction_reason ?? ""] ?? "Restricted" } : {}),
    page_url: url(ctx, `/assets/${asset.id}`),
  };

  if (args.access === "lift_restriction") {
    if (!canApproveUploads(ctx.principal)) {
      throw new ToolRefusal("Lifting a restriction needs “Use the Review queue” and “Approve uploads” in ALMDAM. Use access \"private_link\" instead, or ask an admin.");
    }
    const shareOptions = [args.delivery, args.who_can_open, args.password, args.allowed_emails, args.allowed_min_role, args.expires_in_days, args.watermark_text];
    if (shareOptions.some((value) => value !== undefined)) throw new ToolRefusal("Link options are only for access \"private_link\".");
    // Same rule as lifting a restriction anywhere: an expired file needs an admin.
    const expiry = (await loadExpiryState([assetId])).get(assetId);
    const expiryBlock = expiry ? approveExpiryBlock(ctx.principal.role, expiry, assetExpiryEnabled(ctx.flags)) : null;
    if (expiryBlock) throw new ToolRefusal(expiryBlock);
    const preview = await confirmOrPreview(ctx, "fulfill_request", args as Record<string, unknown>, {
      request: "Access request",
      requester,
      file,
      action: "Lift the restriction for everyone",
      effects: "The file becomes Approved, so anyone who can use the Library can download and share it. The request is marked fulfilled and the requester is told.",
    }, confirmReasons("fulfill_request"));
    if (preview) return preview;
    const result = await fulfilAssetRequest(current.id, { kind: "access", mode: "lift" }, null, person(ctx), flags);
    if ("error" in result) throw new ToolRefusal(result.error);
    return { assetId, data: { status: "fulfilled", restriction_lifted: true, request_page: url(ctx, `/requests/${current.id}`) } };
  }

  if (!flags.shareLinksEnabled) throw new ToolRefusal("Share links are turned off, so a private link is not available.");
  if (isReleaseEndedRestriction(asset.restriction_reason)) {
    throw new ToolRefusal("This file's photo release has ended, so it cannot be shared. Decline the request or link a new release in ALMDAM.");
  }
  // Like the request page: by default only the requester, signed in, may open it.
  const opener = args.who_can_open ?? (flags.loginEnabled ? "signed_in" : "anyone_with_link");
  const emails =
    args.allowed_emails ?? (opener === "signed_in" && current.requester_user_id && current.requester_email ? [current.requester_email] : []);
  const shareRecord = fulfilShareRecord({ ...args, who_can_open: opener, allowed_emails: emails });
  const share = parseLibraryShareBody(shareRecord);
  if ("error" in share) throw new ToolRefusal(share.error);
  const gate = parseShareAccessBody(shareRecord, {
    passwordEnabled: flags.passwordEnabled,
    loginEnabled: flags.loginEnabled,
    requirePassword: true,
    defaultGate: flags.loginEnabled ? "login" : "link",
  });
  if ("error" in gate) throw new ToolRefusal(gate.error);
  const preview = await confirmOrPreview(ctx, "fulfill_request", args as Record<string, unknown>, {
    request: "Access request",
    requester,
    file,
    action: "Send a private link to this one file",
    delivery: share.input.access_mode === "watermarked" ? `Watermarked, view only (“${share.input.watermark_text}”)` : "Full file",
    who_can_open: shareOpenerLabel({ who_can_open: opener, allowed_emails: emails, allowed_min_role: args.allowed_min_role }),
    expires: share.input.expires_at ?? `${ACCESS_SHARE_DEFAULT_DAYS} days after it is sent`,
    effects: "The file stays restricted for everyone else. The request is marked fulfilled and the requester is told.",
  }, confirmReasons("fulfill_request"));
  if (preview) return preview;
  const result = await fulfilAssetRequest(current.id, { kind: "access", mode: "link" }, shareRecord, person(ctx), flags);
  if ("error" in result) throw new ToolRefusal(result.error);
  return {
    assetId,
    data: {
      status: "fulfilled",
      share_url: result.result.url ? url(ctx, result.result.url) : null,
      request_page: url(ctx, `/requests/${current.id}`),
      note: "The requester was notified. The link is for them only.",
    },
  };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const CONTRIBUTE_TOOLS: readonly AnyToolSpec[] = [
  contributeTool("check_duplicates", {
    title: "Check for duplicates",
    description: [
      "Checks whether files are already in ALMDAM, the same way the Upload page does: first by exact content (SHA-256), then by filename. Matches of any status count, including files that were rejected before.",
      "start_upload and import_from_dropbox also check, and stop to ask when they find a match.",
      `Side effects: none. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      files: z
        .array(z.object({ filename: z.string().min(1).max(255), content_sha256: sha256Field }))
        .min(1)
        .max(50)
        .describe("Up to 50 files: name and SHA-256 of each."),
    },
    run: async (args) => {
      const hashes = args.files.map((file) => asSha256Hex(file.content_sha256)!);
      const byHash = await findAssetsByContentSha256(hashes);
      const unmatched = args.files.filter((_, i) => !byHash[hashes[i]]).map((file) => file.filename);
      const byName = unmatched.length > 0 ? await findAssetsByFilename(unmatched) : {};
      return {
        data: {
          files: args.files.map((file, i) => {
            const hit = byHash[hashes[i]] ?? byName[file.filename.trim().toLowerCase()];
            return {
              filename: file.filename,
              content_sha256: hashes[i],
              duplicate: hit ? duplicateView({ id: hit.id, filename: hit.filename, status: hit.status, kind: hit.kind }) : null,
            };
          }),
        },
      };
    },
  }),

  contributeTool("start_upload", {
    title: "Start an upload",
    description: [
      "Starts uploading one new file. ALMDAM never receives the file through this chat: it returns private upload URLs you PUT the bytes to, with the same size rules as the Upload page (one PUT up to 10 MB for photos and documents or 100 MB for videos; bigger files go in parts, up to 100 GB).",
      "It first checks for duplicates. If the file (or its name) is already in ALMDAM, nothing starts: you get the match and must call again with on_duplicate set to upload_anyway, add_version, or skip. Ask the person which one.",
      "After the bytes are sent, call finish_upload. The new file is Pending until an approver reviews it, the same as any upload (photo-release and privacy checks happen in Review).",
      "Read almdam://guide/ai-uploads for the full steps.",
      `Side effects: reserves upload space for 48 hours. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: {
      ...fileFields,
      facilities: z.array(z.string().max(120)).max(20).optional().describe("Facility names (or ids) the file belongs to."),
      tags: z.array(z.string().min(1).max(80)).max(20).optional().describe("Descriptive tags. Left out: keywords inside the file are used, as on the Upload page."),
      uploaded_by_name: z.string().max(120).optional().describe("Optional display name shown before the person's email in Uploaded by."),
      expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Optional expiry date (YYYY-MM-DD), when asset expiry is on."),
      expiry_action: z.enum(["restrict", "archive"]).optional().describe("What happens on the expiry date. Default restrict."),
      on_duplicate: z.enum(DUPLICATE_CHOICES).optional().describe("Only after a duplicate was reported: upload_anyway, add_version, or skip."),
    },
    run: async (args, ctx) => {
      await requireR2Uploads();
      const hash = asSha256Hex(args.content_sha256)!;
      const mime = args.mime_type?.toLowerCase() || mimeFromDropboxName(args.filename);
      const planned = planAiUpload({ filename: args.filename, size: args.size_bytes, mime, maxBytes: MAX_ORIGINAL_BYTES });
      if (!planned.ok) throw new ToolRefusal(planned.error);
      const decision = duplicateDecision(await findDuplicate(hash, args.filename), args.on_duplicate);
      if (decision.action === "ask") {
        return {
          data: {
            status: "needs_choice",
            duplicate: duplicateView(decision.match),
            next: "Nothing was uploaded. Ask the person, then call start_upload again with the same details plus on_duplicate.",
          },
        };
      }
      if (decision.action === "skip") {
        return { assetId: decision.match.id, data: { status: "skipped", existing_file: url(ctx, `/assets/${decision.match.id}`) } };
      }
      const targetAssetId = decision.action === "version" ? await versionTarget(ctx, decision.assetId, true) : null;
      const expiry = staffExpiry({ enabled: !targetAssetId && assetExpiryEnabled(ctx.flags), expiresOn: args.expires_on, expiryAction: args.expiry_action });
      if (!expiry.ok) throw new ToolRefusal(expiry.error);
      const started = await startAiUpload({
        principal: ctx.principal,
        filename: args.filename.trim(),
        mimeType: mime,
        size: args.size_bytes,
        contentSha256: hash,
        plan: planned.plan,
        targetAssetId,
        facilityIds: targetAssetId ? [] : await facilityIdsFrom(args.facilities),
        tags: targetAssetId ? [] : splitTagText(args.tags ?? []),
        uploadedBy: staffUploadedBy(args.uploaded_by_name, ctx.principal.email),
        expiresAt: expiry.expiresAt,
        expiryAction: expiry.expiryAction,
        originalWidth: args.original_width ?? null,
        originalHeight: args.original_height ?? null,
        wantPreview: args.with_preview === true,
      }).catch(uploadRefusal);
      return {
        assetId: targetAssetId,
        data: {
          status: "waiting_for_upload",
          ...(targetAssetId ? { new_version_of: targetAssetId } : {}),
          size_rule: ROUTE_WORDS[planned.plan.route],
          ...uploadView(ctx, started.row.id, started.instructions),
        },
      };
    },
  }),

  contributeTool("add_version", {
    title: "Upload a new version",
    description: [
      "Starts uploading a new file for an existing file (Upload new version on the file page). It works like start_upload: PUT the bytes to the URLs it returns, then call finish_upload.",
      "When it finishes, the new file replaces the one shown in the library; earlier files stay in the version history. An Approved or Restricted file goes back to Pending for review (a file restricted by its own expiry stays Restricted).",
      "Contributors can add versions to files they can open in the Library (approved and restricted); people with the Review queue also to pending and rejected files, and Approvers and Admins to archived files.",
      `Side effects: reserves upload space for 48 hours; nothing changes until finish_upload. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: { asset_id: z.string().uuid().describe("The file to add a version to."), ...fileFields },
    run: async (args, ctx) => {
      await requireR2Uploads();
      const targetAssetId = await versionTarget(ctx, args.asset_id, false);
      const mime = args.mime_type?.toLowerCase() || mimeFromDropboxName(args.filename);
      const planned = planAiUpload({ filename: args.filename, size: args.size_bytes, mime, maxBytes: MAX_ORIGINAL_BYTES });
      if (!planned.ok) throw new ToolRefusal(planned.error);
      const started = await startAiUpload({
        principal: ctx.principal,
        filename: args.filename.trim(),
        mimeType: mime,
        size: args.size_bytes,
        contentSha256: asSha256Hex(args.content_sha256)!,
        plan: planned.plan,
        targetAssetId,
        facilityIds: [],
        tags: [],
        uploadedBy: staffUploadedBy(null, ctx.principal.email),
        expiresAt: null,
        expiryAction: "restrict",
        originalWidth: args.original_width ?? null,
        originalHeight: args.original_height ?? null,
        wantPreview: args.with_preview === true,
      }).catch(uploadRefusal);
      return {
        assetId: targetAssetId,
        data: {
          status: "waiting_for_upload",
          new_version_of: targetAssetId,
          size_rule: ROUTE_WORDS[planned.plan.route],
          ...uploadView(ctx, started.row.id, started.instructions),
        },
      };
    },
  }),

  contributeTool("get_upload_status", {
    title: "Check an upload",
    description: [
      "Shows how much of an upload ALMDAM has received, which parts are missing, and fresh upload URLs for them (up to 100 at a time; use from_part for the next batch). Use it to resume after a dropped connection or when URLs expire after an hour.",
      `Side effects: none. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      upload_id: z.string().uuid().describe("upload_id from start_upload or add_version."),
      from_part: z.number().int().min(1).max(10000).optional().describe("Sign missing parts from this part number on."),
    },
    run: async (args, ctx) => {
      const row = await loadAiUpload(args.upload_id, ctx.principal.connectionId);
      if (!row) throw new ToolRefusal("No upload has that id on this connection.");
      const base = { upload_id: row.id, filename: row.filename, status: row.status, ...(row.error ? { last_problem: row.error } : {}) };
      if (row.status === "finished") {
        return { assetId: row.result_asset_id, data: { ...base, asset_id: row.result_asset_id, page_url: url(ctx, `/assets/${row.result_asset_id}`) } };
      }
      if (row.status !== "open") return { data: base };
      const progress = await aiUploadProgress(row, args.from_part ?? 1).catch(uploadRefusal);
      return { data: { ...base, ...progressView(progress, ctx, row.id) } };
    },
  }),

  contributeTool("finish_upload", {
    title: "Finish an upload",
    description: [
      "Finishes an upload after the bytes were PUT: ALMDAM checks the size and SHA-256, then adds the file exactly like the Upload page. A new file is Pending until an approver reviews it; a new version replaces the current file (see add_version).",
      "Pass creators (who made the file) when you know them; left out, the person you act for is the Creator. A new version keeps the file's Creators.",
      "If parts are missing, nothing is added: you get the missing part numbers and fresh URLs. Calling it again after it finished returns the same file.",
      `Side effects: adds a file or a version, notifies approvers, and starts ALMDAM's own image reading for search and privacy flags. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE_DESTRUCTIVE,
    input: {
      upload_id: z.string().uuid().describe("upload_id from start_upload or add_version."),
      creators: CREATORS_ARG,
    },
    run: async (args, ctx) => {
      const creators = await creatorsArg(args.creators);
      const out = await finishAiUpload(
        args.upload_id,
        { connectionId: ctx.principal.connectionId, userId: ctx.principal.userId, email: ctx.principal.email },
        { creators },
      ).catch(uploadRefusal);
      if (out.kind === "incomplete") {
        return { data: { status: "incomplete", message: out.message, ...progressView(out.progress, ctx, args.upload_id) } };
      }
      const statusWord = out.already ? "Already added" : (STATUS_WORDS[out.status] ?? out.status);
      return {
        assetId: out.assetId,
        data: {
          status: out.already ? "already_finished" : "finished",
          asset_id: out.assetId,
          ...(out.isVersion ? { added_as_new_version: true } : {}),
          file_status: statusWord,
          ...(out.already ? {} : { preview: out.preview !== "none" ? "Previews and sizes will be ready shortly." : "Stored as the original only. It shows a file card with its type, and only Original can be downloaded." }),
          next: out.needsReview
            ? "An approver reviews it before it shows in the Library. Photo-release and privacy checks happen in Review."
            : "It keeps its current status.",
          page_url: url(ctx, `/assets/${out.assetId}`),
        },
      };
    },
  }),

  contributeTool("cancel_upload", {
    title: "Cancel an upload",
    description: [
      "Cancels an upload that has not finished and removes anything already sent. Unfinished uploads are also removed automatically after 48 hours.",
      `Side effects: deletes the unfinished upload's bytes. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE_DESTRUCTIVE,
    input: { upload_id: z.string().uuid().describe("upload_id from start_upload or add_version.") },
    run: async (args, ctx) => {
      const out = await cancelAiUpload(args.upload_id, ctx.principal.connectionId).catch(uploadRefusal);
      return { data: { status: out.cancelled ? "cancelled" : "already_closed", message: out.message } };
    },
  }),

  contributeTool("import_from_dropbox", {
    title: "Import from Dropbox",
    description: [
      "Copies files from Dropbox into ALMDAM, server to server (nothing passes through this chat). Give each file as a shared link (https://www.dropbox.com/scl/fi/…) or, when ALMDAM's server Dropbox connection is set up, a Dropbox path like /Marketing/2026/photo.jpg.",
      "Small files are added right away. Big files (over 10 MB for most photos and documents, over 50 MB otherwise) copy in the background: use get_import_status to follow them.",
      "Each file is checked for duplicates first (by content for small files, by name for big ones). A match is not imported: it comes back as needs_choice, and you call again for that file with on_duplicate set to upload_anyway, add_version, or skip. Ask the person which one.",
      `Up to ${AI_DROPBOX_MAX_FILES} files per call. New files are Pending until an approver reviews them.`,
      `Side effects: adds files or versions and notifies approvers. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...WRITE, destructiveHint: true, openWorldHint: true },
    input: {
      files: z
        .array(
          z.object({
            shared_link: z.string().max(2000).optional().describe("A Dropbox shared file link."),
            path: z.string().max(1000).optional().describe("A Dropbox path or id (needs ALMDAM's server Dropbox connection)."),
            on_duplicate: z.enum(DUPLICATE_CHOICES).optional().describe("Only after a duplicate was reported for this file."),
          }),
        )
        .min(1)
        .max(AI_DROPBOX_MAX_FILES),
      facilities: z.array(z.string().max(120)).max(20).optional().describe("Facility names (or ids) for the new files."),
      tags: z.array(z.string().min(1).max(80)).max(20).optional().describe("Descriptive tags for the new files."),
      uploaded_by_name: z.string().max(120).optional().describe("Optional display name shown before the person's email."),
      expires_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Optional expiry date (YYYY-MM-DD), when asset expiry is on."),
      expiry_action: z.enum(["restrict", "archive"]).optional(),
      creators: CREATORS_ARG,
    },
    run: async (args, ctx) => {
      const creators = await creatorsArg(args.creators);
      const sources: { source: Extract<DropboxSource, { ok: true }>; choice: (typeof DUPLICATE_CHOICES)[number] | null }[] = [];
      for (const [i, file] of args.files.entries()) {
        const source = parseDropboxSource(file);
        if (!source.ok) throw new ToolRefusal(`File ${i + 1}: ${source.error}`);
        sources.push({ source, choice: file.on_duplicate ?? null });
      }
      const expiry = staffExpiry({ enabled: assetExpiryEnabled(ctx.flags), expiresOn: args.expires_on, expiryAction: args.expiry_action });
      if (!expiry.ok) throw new ToolRefusal(expiry.error);
      const results = await aiDropboxImport({
        files: sources,
        actor: { email: ctx.principal.email, userId: ctx.principal.userId, connectionId: ctx.principal.connectionId },
        facilityIds: await facilityIdsFrom(args.facilities),
        tags: splitTagText(args.tags ?? []),
        uploadedBy: staffUploadedBy(args.uploaded_by_name, ctx.principal.email),
        expiresAt: expiry.expiresAt,
        expiryAction: expiry.expiryAction,
        origin: ctx.origin,
        later,
        creators,
      });
      const asking = results.some((row) => row.status === "needs_choice");
      return {
        data: {
          files: results.map((row) => ({
            ...row,
            ...(row.asset_id ? { page_url: url(ctx, `/assets/${row.asset_id}`) } : {}),
          })),
          ...(asking
            ? { next: "Files marked needs_choice were not imported. Ask the person, then call import_from_dropbox again for just those files with on_duplicate set." }
            : {}),
          ...(results.some((row) => row.status === "copying") ? { follow: "Use get_import_status to follow the background copies." } : {}),
        },
      };
    },
  }),

  contributeTool("get_import_status", {
    title: "Check Dropbox imports",
    description: [
      "Progress of your big Dropbox copies from the last two weeks (only yours): percent done, finished file ids, and errors. A copy that stopped moving is restarted.",
      "A failed copy cannot be retried from here; import the file again, or select Retry on the Upload page.",
      `Side effects: none, apart from restarting a stalled copy. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { job_ids: z.array(z.string().uuid()).max(50).optional().describe("Only these jobs (job_id from import_from_dropbox).") },
    run: async (args, ctx) => {
      const jobs = await aiImportStatus({ email: ctx.principal.email, jobIds: args.job_ids ?? null, origin: ctx.origin, later });
      return {
        data: {
          jobs: jobs.map((job) => ({
            job_id: job.id,
            file: job.filename,
            status: job.status === "done" ? "finished" : job.status === "failed" ? "failed" : job.status === "cancelled" ? "cancelled" : "copying",
            percent: job.percent,
            size_bytes: job.size_bytes,
            ...(job.asset_id ? { asset_id: job.asset_id, page_url: url(ctx, `/assets/${job.asset_id}`) } : {}),
            ...(job.error ? { problem: job.error.replace("Select Retry", "Import it again, or select Retry on the Upload page") } : {}),
            started_at: job.created_at,
          })),
        },
      };
    },
  }),

  contributeTool("update_asset_details", {
    title: "Edit file details",
    description: [
      "Replaces a file's facilities and/or its full list of descriptive tags, like Save on the file page. Leave a field out to keep it. To add or remove a few tags, use add_tags or remove_tags instead.",
      `Side effects: changes the file's details; the old values are kept in Activity. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE_DESTRUCTIVE,
    input: {
      asset_id: z.string().uuid(),
      facilities: z.array(z.string().max(120)).max(20).optional().describe("The full new list of facility names (or ids). [] or [\"unassigned\"] clears it."),
      tags: z.array(z.string().max(80)).max(50).optional().describe("The full new list of descriptive tags. [] clears them."),
    },
    run: async (args, ctx) => {
      if (args.facilities === undefined && args.tags === undefined) throw new ToolRefusal("Give facilities, tags, or both.");
      if (!canEditAssetDetails(ctx.principal)) throw new ToolRefusal("Editing file details needs Edit tags (Approvers and Admins, or an access grant).");
      const assets = await loadBulkAssets([args.asset_id]);
      if (!assets.get(args.asset_id)) throw new ToolRefusal("No file has that id.");
      const facilityIds = args.facilities !== undefined ? await facilityIdsFrom(args.facilities) : undefined;
      const tags = args.tags !== undefined ? splitTagText(args.tags).filter((tag, i, list) => list.findIndex((t) => t.toLowerCase() === tag.toLowerCase()) === i) : undefined;
      await applyReview(args.asset_id, {
        facilityIds,
        tags,
        actor: ctx.principal.email,
        actorUserId: ctx.principal.userId,
        aiConnectionId: ctx.principal.connectionId,
      });
      const saved = await getAsset(args.asset_id);
      return {
        assetId: args.asset_id,
        data: {
          status: "saved",
          facilities: (saved?.facilities ?? []).map((f) => f.name),
          tags: saved?.tags ?? [],
          page_url: url(ctx, `/assets/${args.asset_id}`),
        },
      };
    },
  }),

  ...(["add_tags", "remove_tags"] as const).map((name) =>
    contributeTool(name, {
      title: name === "add_tags" ? "Add tags" : "Remove tags",
      description: [
        name === "add_tags"
          ? "Adds descriptive tags to one or more files (up to 50), like the Library's bulk bar. Tags already there are left alone."
          : "Removes descriptive tags from one or more files (up to 50). Tags that are not there are ignored. AI tags are not touched.",
        name === "add_tags"
          ? "More than 10 files at once needs confirmation: the first call returns a preview and a confirm_token."
          : "More than 1 file at once needs confirmation: the first call returns a preview and a confirm_token.",
        "People with Edit tags (Approvers and Admins by default, or an access grant) can change tags on any file. Everyone else adds tags only while uploading their own files (start_upload, import_from_dropbox), not afterwards. Files you cannot change are listed with the reason.",
        `Side effects: changes tags; Undo is available in ALMDAM for 15 minutes. ${RECORDED}`,
      ].join("\n"),
      annotations: name === "add_tags" ? WRITE_IDEMPOTENT : WRITE_DESTRUCTIVE,
      input: {
        asset_ids: z.array(z.string().uuid()).min(1).max(50).describe("File ids."),
        tags: z.array(z.string().min(1).max(80)).min(1).max(20).describe("Tag names."),
        confirm_token: confirmTokenField,
      },
      run: async (args, ctx) => {
        const parsed = parseTagList(args.tags);
        if (!parsed.ok) throw new ToolRefusal(parsed.error);
        const ids = [...new Set(args.asset_ids)];
        const assets = await loadBulkAssets(ids);
        const allowed: string[] = [];
        const refused: { id: string; reason: string }[] = [];
        for (const id of ids) {
          const asset = assets.get(id);
          if (!asset) refused.push({ id, reason: "Not found" });
          else if (!canEditAssetTags(ctx.principal, asset.status)) refused.push({ id, reason: "You cannot change tags on this file." });
          else allowed.push(id);
        }
        if (allowed.length === 0) throw new ToolRefusal("None of those files can be changed by you.");
        if (confirmationNeeded({ tool: name, count: allowed.length })) {
          const preview = await confirmOrPreview(ctx, name, args as Record<string, unknown>, {
            action: name === "add_tags" ? "Add these tags" : "Remove these tags",
            tags: parsed.tags,
            files: allowed.length,
            file_names: allowed.slice(0, 20).map((id) => assets.get(id)!.filename),
            ...(refused.length > 0 ? { left_out: refused } : {}),
          });
          if (preview) return preview;
        }
        const result =
          name === "add_tags" ? await bulkAddTags(allowed, parsed.tags, actor(ctx)) : await bulkRemoveTags(allowed, parsed.tags, actor(ctx));
        return {
          assetId: ids.length === 1 ? ids[0] : null,
          data: {
            changed: result.ok.length,
            ok: result.ok,
            failed: [...refused, ...result.failed],
            ...(result.batch_id ? { undo: "The person can undo this from the Library for 15 minutes." } : {}),
          },
        };
      },
    }),
  ),

  contributeTool("suggest_ai_tags", {
    title: "Suggest tags",
    description: [
      "Suggests descriptive tags for one file from what ALMDAM already knows: its AI tags, the search words from ALMDAM's own image reading, and keywords stored inside the file. Suggestions that already exist as library tags are marked, so you can keep tags consistent. It does not change anything; Approvers and Admins can apply the ones the person wants with add_tags.",
      "Contributors can ask about files they can see in the Library; people with Edit tags (Approvers and Admins by default) about any file.",
      `Side effects: none. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { asset_id: z.string().uuid() },
    run: async (args, ctx) => {
      const asset = await getAsset(args.asset_id);
      if (!asset || !canSuggestAssetTags(ctx.principal, asset.status)) throw new ToolRefusal("No file has that id, or you cannot see it.");
      const [keywords, vocabulary] = await Promise.all([analysisKeywords(asset.id), listDescriptiveTags()]);
      const have = new Set(asset.tags.map((tag) => tag.toLowerCase()));
      const known = new Map(vocabulary.map((tag) => [tag.toLowerCase(), tag]));
      const seen = new Set<string>();
      const suggestions: { tag: string; from: string; existing_library_tag: boolean }[] = [];
      const add = (raw: string, from: string) => {
        const name = raw.trim().replace(/\s+/g, " ");
        const key = name.toLowerCase();
        if (!name || name.length > 80 || have.has(key) || seen.has(key)) return;
        seen.add(key);
        suggestions.push({ tag: known.get(key) ?? name, from, existing_library_tag: known.has(key) });
      };
      for (const tag of asset.ai_tags) add(tag.name, "AI tag");
      for (const word of keywords) add(word, "image reading");
      for (const word of asset.embedded_metadata?.keywords ?? []) add(word, "keywords in the file");
      return {
        assetId: asset.id,
        data: {
          file: asset.filename,
          current_tags: asset.tags,
          suggestions: suggestions.slice(0, 30),
          ...(suggestions.length === 0 ? { note: "Nothing to suggest yet. ALMDAM reads new images a few minutes after upload." } : {}),
        },
      };
    },
  }),

  contributeTool("create_request", {
    title: "Make a request",
    description: [
      "Asks the marketing team for something, as the person who connected (Requests in ALMDAM).",
      "type \"file\": ask for new photos, a logo, a video, a design, or a document. Give a title, and optionally details, a facility, a due date, intended uses, and whether identifiable people should be in it. Approvers are notified.",
      "type \"access\": ask to use a restricted or expired file. Give the file id and a reason. Admins are notified.",
      `Side effects: creates a request and sends notifications. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: {
      type: z.enum(["file", "access"]).optional().describe("file (default) or access."),
      title: z.string().max(160).optional().describe("What you need (file requests)."),
      details: z.string().max(4000).optional().describe("More detail (file requests)."),
      facility: z.string().max(120).optional().describe("Facility name or id (file requests)."),
      due_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("When it is needed (YYYY-MM-DD)."),
      identifiable_people: z.enum(REQUEST_PEOPLE_ANSWERS).optional().describe("Should identifiable residents or patients appear? Default no."),
      intended_uses: z.array(z.enum(INTENDED_USES)).max(INTENDED_USES.length).optional(),
      kinds: z.array(z.enum(DELIVERABLE_KINDS)).max(DELIVERABLE_KINDS.length).optional().describe("What kind of file is wanted."),
      asset_id: z.string().uuid().optional().describe("The restricted or expired file (access requests)."),
      reason: z.string().max(4000).optional().describe("Why you need access (access requests)."),
    },
    run: async (args, ctx) => {
      try {
        if (args.type === "access") {
          if (!accessRequestsEnabled(ctx.flags)) throw new ToolRefusal(ACCESS_REQUESTS_OFF);
          const parsed = parseAccessRequestBody(requestRecordFromArgs({ ...args, type: "access" }));
          if ("error" in parsed) throw new ToolRefusal(parsed.error);
          const id = parsed.input.target_asset_id;
          await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
          const asset = await getAsset(id);
          if (!asset || !assetVisibleForAccessRequest(asset.status, hasRole(ctx.principal.role, "approver"))) {
            throw new ToolRefusal("No file has that id.");
          }
          if (!assetNeedsAccessRequest(asset)) throw new ToolRefusal("Request access is for a restricted or expired file.");
          const created = await createAccessRequest(parsed.input, person(ctx));
          return { assetId: id, data: { status: "requested", request_id: created.id, page_url: url(ctx, `/requests/mine/${created.id}`) } };
        }
        const facilityIds = args.facility ? await facilityIdsFrom([args.facility]) : [];
        const parsed = parseStaffRequestBody(requestRecordFromArgs({ ...args, type: "file", facility_id: facilityIds[0] ?? null }));
        if ("error" in parsed) throw new ToolRefusal(parsed.error);
        const created = await createStaffAssetRequest(parsed.input, person(ctx));
        return { data: { status: "requested", request_id: created.id, page_url: url(ctx, `/requests/mine/${created.id}`) } };
      } catch (error) {
        if (pgErrorCode(error) === "23503") throw new ToolRefusal("Facility is not valid.");
        throw error;
      }
    },
  }),

  contributeTool("fulfill_request", {
    title: "Fulfill a request",
    description: [
      "Delivers files for an open file request, like Fulfil on the request page: it puts the chosen approved files (or one of your own collections) behind a new share link and tells the requester.",
      "Access requests (someone asked to use a restricted or expired file) need the Review level: access \"private_link\" (default) sends a private link to just that file, which stays restricted for everyone else; access \"lift_restriction\" makes the file Approved for everyone. A file whose photo release ended can never be shared this way, and an expired file needs an admin to lift.",
      "Choose who can open the link (anyone with the link by default; for access requests, the signed-in requester), full files or watermarked (view only: the link offers no downloads), and an optional expiry (access links suggest 14 days).",
      "Always needs confirmation: the first call returns a preview and a confirm_token.",
      `Side effects: creates a share link (or lifts a restriction), closes the request, and notifies the requester. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...WRITE, openWorldHint: true },
    input: {
      request_id: z.string().uuid(),
      access: z
        .enum(["private_link", "lift_restriction"])
        .optional()
        .describe("Access requests only (Review level): private_link (default) or lift_restriction."),
      asset_ids: z.array(z.string().uuid()).min(1).max(50).optional().describe("Approved files to deliver."),
      collection_id: z.string().uuid().optional().describe("Or one of your own collections (list_my_collections)."),
      delivery: z.enum(["full", "watermarked"]).optional().describe("Full files with downloads (default), or watermarked and view only (no downloads)."),
      watermark_text: z.string().max(40).optional(),
      watermark_position: z.enum(["ne", "nw", "se", "sw"]).optional(),
      watermark_style: z.enum(["corner", "cover", "tiled"]).optional(),
      who_can_open: z.enum(SHARE_OPENERS).optional().describe("anyone_with_link (default), password, or signed_in."),
      password: z.string().max(200).optional().describe("Required for who_can_open = password."),
      allowed_emails: z.array(z.email().max(254)).max(50).optional().describe("signed_in only: these people may open it."),
      allowed_min_role: z.enum(["viewer", "contributor", "approver", "admin"]).optional().describe("signed_in only: anyone with this role or higher."),
      expires_in_days: z.number().int().min(1).max(365).optional().describe("Link stops working after this many days."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const current = await getStaffRequest(args.request_id);
      if (!current) throw new ToolRefusal("No request has that id.");
      if (current.status !== "new" && current.status !== "in_progress") throw new ToolRefusal("This request is already closed.");
      if (current.request_type === "guest_access") {
        throw new ToolRefusal("This is a guest's access request. Answer it file by file on the request page in ALMDAM.");
      }
      if (current.request_type === "access") return fulfilAccess(args, ctx, current);
      if (args.access) throw new ToolRefusal("access is only for access requests. This is a file request.");
      if (Boolean(args.asset_ids) === Boolean(args.collection_id)) throw new ToolRefusal("Give asset_ids or collection_id, not both.");
      let fileNames: string[] = [];
      if (args.collection_id) {
        const own = (await listOwnCollections(person(ctx), args.collection_id)).filter(
          (row) => collectionRights(ctx.principal, row).share,
        );
        if (own.length === 0) throw new ToolRefusal("You can only deliver one of your own collections. Use list_my_collections, or pick files.");
        fileNames = [`Collection “${own[0].name}” (${own[0].asset_count} files)`];
      } else {
        const assets = await loadBulkAssets(args.asset_ids!);
        const notApproved = args.asset_ids!.filter((id) => assets.get(id)?.status !== "approved");
        if (notApproved.length > 0) throw new ToolRefusal(`Only approved files can be delivered. Not approved or not found: ${notApproved.join(", ")}`);
        fileNames = args.asset_ids!.map((id) => assets.get(id)!.filename);
      }
      if (!shareLinksEnabled(ctx.flags)) throw new ToolRefusal("Share links are turned off.");
      const shareRecord = fulfilShareRecord(args);
      const share = parseLibraryShareBody(shareRecord);
      if ("error" in share) throw new ToolRefusal(share.error);
      const gate = parseShareAccessBody(shareRecord, {
        passwordEnabled: shareLinkPasswordEnabled(ctx.flags),
        loginEnabled: shareLinkLoginEnabled(ctx.flags),
        requirePassword: true,
        defaultGate: "link",
      });
      if ("error" in gate) throw new ToolRefusal(gate.error);
      const preview = await confirmOrPreview(ctx, "fulfill_request", args as Record<string, unknown>, {
        request: current.title,
        requester: current.requester_email ?? current.requester_name ?? "outside requester",
        files: fileNames.slice(0, 20),
        file_count: args.asset_ids?.length ?? null,
        delivery: share.input.access_mode === "watermarked" ? `Watermarked, view only (“${share.input.watermark_text}”)` : "Full files",
        who_can_open: shareOpenerLabel(args),
        expires: share.input.expires_at ?? "Never",
        effects: "Creates a share link, marks the request fulfilled, and notifies the requester.",
      }, confirmReasons("fulfill_request"));
      if (preview) return preview;
      const result = await fulfilAssetRequest(
        args.request_id,
        args.collection_id ? { kind: "collection", collectionId: args.collection_id } : { kind: "assets", assetIds: args.asset_ids! },
        shareRecord,
        person(ctx),
        {
          shareLinksEnabled: shareLinksEnabled(ctx.flags),
          passwordEnabled: shareLinkPasswordEnabled(ctx.flags),
          loginEnabled: shareLinkLoginEnabled(ctx.flags),
          blockOnRelease: releaseRestrictionBlocksApprove(ctx.flags),
        },
      );
      if ("error" in result) throw new ToolRefusal(result.error);
      return {
        data: {
          status: "fulfilled",
          share_url: result.result.url ? url(ctx, result.result.url) : null,
          request_page: url(ctx, `/requests/${args.request_id}`),
          note: "The requester was notified. Share the link only with them.",
        },
      };
    },
  }),

  contributeTool("list_my_collections", {
    title: "List my collections",
    description: [
      "Collections you made yourself. AI apps can add files only to these (add_to_collection) or deliver them for a request.",
      `Side effects: none. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      // Only the ones the person may still open (an admin may have limited one to its members).
      const rows = (await listOwnCollections(person(ctx))).filter((row) => collectionRights(ctx.principal, row).see);
      const collectionsPage = reachesCollections(ctx.principal);
      return {
        data: {
          collections: rows.map((row) => ({
            id: row.id,
            name: row.name,
            description: row.description,
            files: row.asset_count,
            updated_at: row.updated_at,
            ...(collectionsPage ? { page_url: url(ctx, `/collections/${row.id}`) } : {}),
          })),
          ...(rows.length === 0 ? { note: "You have not made any collections. Approvers make them on the Collections page." } : {}),
        },
      };
    },
  }),

  contributeTool("add_to_collection", {
    title: "Add files to my collection",
    description: [
      "Adds approved or restricted files (up to 50) to one of your own collections (list_my_collections). Files already in it are left alone.",
      "Needs confirmation (a preview and a confirm_token first) for more than 10 files, or when the collection has live share or gallery links, because the files then show to whoever has those links.",
      "Expired files follow the same rule as the Library: only roles an admin allows can add them.",
      `Side effects: changes the collection; Undo is available in ALMDAM for 15 minutes. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE_IDEMPOTENT,
    input: {
      collection_id: z.string().uuid(),
      asset_ids: z.array(z.string().uuid()).min(1).max(50),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const own = await listOwnCollections(person(ctx), args.collection_id);
      if (own.length === 0 || !collectionRights(ctx.principal, own[0]).see) {
        throw new ToolRefusal("You can only add files to collections you made yourself. Use list_my_collections.");
      }
      if (!collectionRights(ctx.principal, own[0]).addFiles) {
        throw new ToolRefusal("You cannot add files to this collection anymore. Ask an admin for Full access to it.");
      }
      const ids = [...new Set(args.asset_ids)];
      const assets = await loadBulkAssets(ids);
      const allowed: string[] = [];
      const refused: { id: string; reason: string }[] = [];
      for (const id of ids) {
        const asset = assets.get(id);
        if (!asset) refused.push({ id, reason: "Not found" });
        else if (!collectionAddAllowed(asset.status)) refused.push({ id, reason: "Only approved or restricted files can go in a collection." });
        else allowed.push(id);
      }
      if (allowed.length === 0) throw new ToolRefusal("None of those files can go in a collection.");
      const liveLinks = await countOpenCollectionLinks(args.collection_id);
      if (confirmationNeeded({ tool: "add_to_collection", count: allowed.length, liveLinks })) {
        const preview = await confirmOrPreview(ctx, "add_to_collection", args as Record<string, unknown>, {
          collection: own[0].name,
          files: allowed.length,
          file_names: allowed.slice(0, 20).map((id) => assets.get(id)!.filename),
          ...(liveLinks > 0
            ? { live_links: liveLinks, warning: `This collection has ${liveLinks} live share or gallery link(s). Approved files you add will show there.` }
            : {}),
          ...(refused.length > 0 ? { left_out: refused } : {}),
        });
        if (preview) return preview;
      }
      const result = await bulkAddToCollection(allowed, args.collection_id, actor(ctx));
      if ("error" in result && "status" in result) throw new ToolRefusal(result.error);
      return {
        data: {
          added: result.ok.length,
          ok: result.ok,
          failed: [...refused, ...result.failed],
          collection: own[0].name,
        },
      };
    },
  }),
];
