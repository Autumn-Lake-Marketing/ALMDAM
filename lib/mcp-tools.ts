import "server-only";

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, JSONRPCMessage, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { hasRole, type AppRole } from "./auth-rules";
import { can, type Capability } from "./access-grant-rules";
import type { AiLevel } from "./ai-levels";
import { READ_TOOL_RULES, type ReadToolName } from "./mcp-tool-rules";
import { toolBlock, toolCallRequest, toolUsable, type ToolBlock, type ToolSwitches } from "./ai-tool-access";
import type { AiPrincipal } from "./ai-access";
import { logAiToolCall } from "./ai-audit";
import { consumeConfirmToken, issueConfirmToken } from "./ai-confirm";
import { CONFIRM_MESSAGES, CONFIRM_TOKEN_ARG } from "./ai-confirm-rules";
import { runAsAiApp } from "./audit";
import { countAiCall } from "./ai-rate";
import { rateLimitMessage, type AiRateBucket } from "./ai-rate-rules";
import { PREVIEW_TOOL, downloadTicketKey, previewTicketExpiry, signDownloadTicket, ticketExpiry, type DownloadTicket } from "./ai-download-ticket";
import {
  aiTaggingEnabled,
  coreAssetsEnabled,
  ocrPhiEnabled,
  photoReleasesEnabled,
  assetExpiryEnabled,
  type FeatureFlags,
} from "./feature-flags";
import { getAsset, listFacilities, type Asset, type Facility } from "./assets";
import { LIBRARY_AI_PAGE_SIZE, listLibraryResults } from "./library";
import { DEFAULT_LIBRARY_QUERY, libraryItemHref, type LibraryQuery } from "./library-query";
import type { MediaDelivery } from "./media-server";
import { CLOUDINARY_MEDIA } from "./media-delivery";
import { enforceAssetExpiry, getExpiryBypassRole } from "./asset-expiry";
import { staffDownloadAllowed } from "./asset-expiry-rules";
import { seesFileClean } from "./view-only-rules";
import { enforceReleaseRestrictions, getRelease, listAssetReleases, listReleaseAssets, listReleases, type PhotoRelease } from "./photo-releases";
import { listActiveDownloadPresets } from "./download-presets-db";
import { parsePurgedAt } from "./rejected-purge";
import { openPhiIds } from "./phi-reviews";
import { getAssetCoreMembership, getCoreKitDetailForRole, listCoreKitsForRole } from "./core-kits";
import { studioColorChoices } from "./core-recolor";
import { coreAssetBrandHref, coreAssetHref, coreAssetTitle } from "./core-layout";
import { DOWNLOAD_FORMATS, SIMPLE_CORE_SIZES, parseDownloadFormat, parseDownloadSize } from "./core-download";
import { parseDownloadVariant } from "./core-generate";
import { listSimilarAssets } from "./similar-assets";
import { getCollectionDetail, listArchivedCollections, listCollections } from "./collections";
import { VISIBILITY_LABEL, collectionRights, seesEveryCollection } from "./collection-access-rules";
import { openableCollectionFiles } from "./collection-access";
import { listMyRequests } from "./asset-requests";
import { listNotificationsForUser } from "./notifications";
import { listActivity, parseActivityFilter } from "./activity";
import { ACTIVITY_KINDS, activityActionLabel, activityItem } from "./activity-labels";
import { resolveStaffDownload } from "./staff-download";
import { isMissingRelation } from "./pg-errors";
import { visionFileNote } from "./ai-analysis";
import { canSeeAiDescription } from "./ai-description-rules";
import { makeVisionPicture } from "./mcp-vision";
import {
  canOpenFile,
  seesCleanPicture,
  VISION_KIND_WORDS,
  VISION_MAX_BYTES,
  VISION_MAX_EDGE,
  VISION_MIME,
  VISION_REFUSALS,
  visionKind,
  visionRefusal,
} from "./mcp-vision-rules";

/**
 * Tool plumbing for the AI connector, plus the Read tools (phase 1). Contribute tools live in
 * lib/mcp-contribute-tools.ts and use the same plumbing. Each tool calls the same lib functions
 * the staff pages and API routes use, so photo-release, expiry, PHI, watermark, upload, and
 * download rules stay in one place. Every call is rate limited per connection (writes also count
 * toward "10 changes a minute") and written to Activity with an AI badge. A tool is only listed
 * when the person's role, the connection's level, and its module allow it (lib/mcp-tool-rules.ts),
 * and the same checks run again on each call (the server is rebuilt for every request).
 */

export type ToolContext = {
  principal: AiPrincipal;
  origin: string;
  flags: FeatureFlags;
  /** Tools turned off for the person's role and for this connection (lib/ai-tool-access.ts). */
  switches: ToolSwitches;
  /** Picture links (lib/media-delivery.ts), absolute on `origin`. Missing means not configured (no pictures). */
  media?: MediaDelivery;
  /** When the MCP request started (Date.now()), so long tools can budget from it. */
  startedAt?: number;
};

/** A refusal the AI should read: shown as a tool error and logged as "refused". */
export class ToolRefusal extends Error {}

/** find_similar's refusal: the same words whether the file is missing or not one the person may open. */
export const SIMILAR_NOT_FOUND = "No file has that id, or you cannot open it.";

/** A picture sent with the answer (view_asset): base64 bytes, shown to the AI app as an image. */
export type ToolImage = { data: string; mimeType: string };

export type ToolOutput = { data: unknown; assetId?: string | null; images?: readonly ToolImage[] };

export type ToolSpec<S extends z.ZodRawShape> = {
  name: string;
  title: string;
  description: string;
  level: AiLevel;
  minRole: AppRole;
  /** Grantable capabilities the tool needs instead of `minRole` (lib/mcp-tool-rules.ts). */
  capability?: Capability | readonly Capability[];
  /** Module toggle, for this role. */
  module?: (flags: FeatureFlags, role: AppRole) => boolean;
  /** Changes something: also counts toward "10 changes a minute". */
  write?: boolean;
  /**
   * For a write tool with read-only modes: whether this call changes something. Only those calls
   * count toward "10 changes a minute". Absent means `write`.
   */
  writeWhen?: (args: z.infer<z.ZodObject<S>>) => boolean;
  /** Extra limit on top of "read" (download links count toward a daily cap). */
  extraBucket?: AiRateBucket;
  /** MCP hints. Read tools default to read-only. */
  annotations?: Omit<ToolAnnotations, "title">;
  input: S;
  run: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolOutput>;
};

export type AnyToolSpec = ToolSpec<z.ZodRawShape>;

export function defineTool<S extends z.ZodRawShape>(spec: ToolSpec<S>): AnyToolSpec {
  return spec as unknown as AnyToolSpec;
}

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

type GatedSpec = {
  name: string;
  title: string;
  level: AiLevel;
  minRole: AppRole;
  capability?: Capability | readonly Capability[];
  module?: (flags: FeatureFlags, role: AppRole) => boolean;
};

function callerOf(ctx: ToolContext) {
  return {
    levels: ctx.principal.levels,
    role: ctx.principal.role,
    flags: ctx.flags,
    capabilities: ctx.principal.capabilities,
    collectionGrants: ctx.principal.collectionGrants,
  };
}

/** Level, role, module, and the per-tool switches for the role and this connection. */
export function toolAllowed(spec: GatedSpec, ctx: ToolContext): boolean {
  return toolUsable(spec.name, spec, callerOf(ctx), ctx.switches);
}

/** Why this connection cannot use the tool right now, in plain words, or null. */
export function toolBlockFor(spec: GatedSpec, ctx: ToolContext): ToolBlock | null {
  return toolBlock({
    tool: spec.name,
    title: spec.title,
    rule: spec,
    caller: callerOf(ctx),
    switches: ctx.switches,
    manageUrl: `${ctx.origin}/account/ai`,
  });
}

function asText(data: unknown, isError = false): CallToolResult {
  return { content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }], isError };
}

/** The answer's text, with any pictures first (MCP image content). */
function asResult(out: ToolOutput): CallToolResult {
  const text = asText(out.data);
  if (!out.images || out.images.length === 0) return text;
  return { ...text, content: [...out.images.map((image) => ({ type: "image" as const, ...image })), ...text.content] };
}

/** Counts the call against the connection's limits. Returns a refusal message, or null. */
export async function rateCheck(ctx: ToolContext, tool: string, buckets: AiRateBucket[], args: unknown): Promise<string | null> {
  for (const bucket of buckets) {
    const decision = await countAiCall(ctx.principal.connectionId, bucket);
    if (!decision.allowed) {
      const message = rateLimitMessage(bucket, decision.retryAfterSeconds);
      if (decision.firstRefusal) {
        logAiToolCall({ principal: ctx.principal, tool, outcome: "refused", reason: message, refusal: "rate_limit", args });
      }
      return message;
    }
  }
  return null;
}

async function runTool<S extends z.ZodRawShape>(spec: ToolSpec<S>, ctx: ToolContext, args: z.infer<z.ZodObject<S>>): Promise<CallToolResult> {
  const buckets: AiRateBucket[] = ["read"];
  if (spec.writeWhen ? spec.writeWhen(args) : spec.write) buckets.push("write");
  if (spec.extraBucket) buckets.push(spec.extraBucket);
  try {
    const limited = await rateCheck(ctx, spec.name, buckets, args);
    if (limited) return asText(limited, true);
    const block = toolBlockFor(spec, ctx);
    if (block) {
      logAiToolCall({ principal: ctx.principal, tool: spec.name, outcome: "refused", reason: block.message, refusal: block.kind, args });
      return asText(block.message, true);
    }
    // Activity rows the change writes as this person carry the AI badge (lib/audit.ts).
    const out = await runAsAiApp({ email: ctx.principal.email, connectionId: ctx.principal.connectionId }, () => spec.run(args, ctx));
    logAiToolCall({
      principal: ctx.principal,
      tool: spec.name,
      outcome: isConfirmPreview(out.data) ? "confirm" : "ok",
      args,
      assetId: out.assetId ?? null,
    });
    return asResult(out);
  } catch (error) {
    if (error instanceof ToolRefusal) {
      logAiToolCall({ principal: ctx.principal, tool: spec.name, outcome: "refused", reason: error.message, refusal: "rule", args });
      return asText(error.message, true);
    }
    if (isMissingRelation(error)) {
      const reason = "That part of ALMDAM is not set up in the database yet.";
      logAiToolCall({ principal: ctx.principal, tool: spec.name, outcome: "error", reason, args });
      return asText(reason, true);
    }
    console.error("[mcp]", spec.name, error instanceof Error ? error.name : "error");
    logAiToolCall({ principal: ctx.principal, tool: spec.name, outcome: "error", args });
    return asText("Something went wrong in ALMDAM. Try again in a moment.", true);
  }
}

function addTool(server: McpServer, ctx: ToolContext, spec: AnyToolSpec): void {
  if (!toolAllowed(spec, ctx)) return;
  server.registerTool(
    spec.name,
    {
      title: spec.title,
      description: spec.description,
      inputSchema: spec.input,
      annotations: { title: spec.title, ...(spec.annotations ?? READ_ONLY) },
    },
    // The SDK has already validated args against `spec.input`.
    ((args: z.infer<z.ZodObject<z.ZodRawShape>>) => runTool(spec, ctx, args)) as never,
  );
}

// ---------------------------------------------------------------------------
// Two-step confirmation
// ---------------------------------------------------------------------------

/** True for the first call of a two-step change: a preview that changed nothing. */
export function isConfirmPreview(data: unknown): boolean {
  return Boolean(data && typeof data === "object" && (data as { status?: unknown }).status === "needs_confirmation");
}

export const confirmTokenField = z
  .string()
  .max(200)
  .optional()
  .describe("Only on the second call: the confirm_token from the preview, after the person agreed.");

/**
 * Two-step confirmation (lib/ai-confirm.ts). Without a confirm_token: returns a preview, the
 * reasons it asks, and a new token, and changes nothing. With one: accepts it once (same
 * connection, tool, and arguments) and lets the change run (returns null).
 */
export async function confirmOrPreview(
  ctx: ToolContext,
  tool: string,
  args: Record<string, unknown>,
  preview: Record<string, unknown>,
  reasons: readonly string[] = [],
): Promise<ToolOutput | null> {
  const token = typeof args[CONFIRM_TOKEN_ARG] === "string" ? (args[CONFIRM_TOKEN_ARG] as string).trim() : "";
  if (token) {
    const check = await consumeConfirmToken(token, ctx.principal.connectionId, tool, args);
    if (check !== "ok") throw new ToolRefusal(CONFIRM_MESSAGES[check]);
    return null;
  }
  const issued = await issueConfirmToken(ctx.principal.connectionId, tool, args);
  return {
    data: {
      status: "needs_confirmation",
      preview,
      ...(reasons.length > 0 ? { why_confirm: reasons } : {}),
      confirm_token: issued.token,
      expires_at: issued.expiresAt,
      how_to_confirm: `Nothing has changed yet. Show this preview to the person. If they agree, call ${tool} again with exactly the same arguments plus confirm_token. The code works once, for 5 minutes.`,
    },
  };
}

// ---------------------------------------------------------------------------
// Shared shaping
// ---------------------------------------------------------------------------

export function url(ctx: ToolContext, path: string): string {
  return `${ctx.origin}${path}`;
}

export function contentType(mime: string): "image" | "video" | "document" {
  const top = mime.split("/")[0];
  if (top === "image") return "image";
  if (top === "video") return "video";
  return "document";
}

export const STATUS_WORDS: Record<string, string> = {
  pending: "Pending review",
  approved: "Approved",
  restricted: "Restricted",
  rejected: "Rejected",
  archived: "Archived",
};

export const RESTRICTION_WORDS: Record<string, string> = {
  manual: "Restricted by an approver",
  release_expired: "A linked photo release expired",
  release_revoked: "A linked photo release was withdrawn",
  asset_expired: "The file passed its expiry date",
};

function facilityNames(facilities: readonly Facility[] | null | undefined): string[] {
  return (facilities ?? []).map((facility) => facility.name);
}

/** What preview_url needs to know about a file. */
export type PreviewFile = {
  id?: string | null;
  status?: string | null;
  expired_at?: string | null;
  restriction_reason?: string | null;
  purged_at?: unknown;
  mime_type: string;
  filename: string;
};

/**
 * preview_url for one file: a 5-minute link through ALMDAM (/api/mcp/preview/<ticket>,
 * lib/ai-download-ticket.ts) that checks the AI apps switch, this connection, the person, and the
 * picture rule again on every fetch and answers with the same small JPEG as view_asset (and, like
 * it, follows the "Show me this image" tool switch and counts toward the 500 pictures and download
 * links a day). Null when
 * the person would not see the picture clean on the file page right now (it would be watermarked
 * for them: restricted, expired, or not approved, below Approver; not a file they may open; deleted),
 * when the file has no picture, or when links are not set up on this server. Never a Cloudinary,
 * engine, or original URL, so a link cannot outlive the person's access or be edited into a clean
 * picture.
 */
export function previewOf(ctx: ToolContext, item: PreviewFile): string | null {
  const id = item.id ?? "";
  if (!id || !item.status) return null;
  if (ctx.switches.roleOff.includes(PREVIEW_TOOL) || ctx.switches.connectionOff.includes(PREVIEW_TOOL)) return null;
  if (!visionKind(item.mime_type, item.filename)) return null;
  if (parsePurgedAt(item.purged_at)) return null;
  if (!canOpenFile(item.status, ctx.principal, id)) return null;
  if (!seesCleanPicture({ status: item.status, expired_at: item.expired_at, restriction_reason: item.restriction_reason }, ctx.principal, id)) {
    return null;
  }
  const key = downloadTicketKey(process.env.CRON_SECRET);
  if (!key) return null;
  const ticket = signDownloadTicket({ v: 1, k: "preview", c: ctx.principal.connectionId, a: id, e: previewTicketExpiry() }, key);
  return url(ctx, `/api/mcp/preview/${ticket}`);
}

export function cardFor(ctx: ToolContext, asset: Asset) {
  const reviewer = can(ctx.principal, "review_queue");
  return {
    id: asset.id,
    filename: asset.filename,
    type: contentType(asset.mime_type),
    mime_type: asset.mime_type,
    status: STATUS_WORDS[asset.status] ?? asset.status,
    ...(asset.status === "restricted" && asset.restriction_reason
      ? { restriction: RESTRICTION_WORDS[asset.restriction_reason] ?? "Restricted" }
      : {}),
    facilities: facilityNames(asset.facilities),
    tags: asset.tags,
    created_at: asset.created_at,
    width: asset.width ?? null,
    height: asset.height ?? null,
    size_bytes: asset.file_size_bytes,
    ...(asset.core_kit_id ? { core_kit_id: asset.core_kit_id } : {}),
    ...(asset.smart_match ? { smart_match: true } : {}),
    ...(reviewer && asset.phi_open ? { privacy_flag_open: true } : {}),
    page_url: url(ctx, libraryItemHref(asset)),
    preview_url: previewOf(ctx, asset),
  };
}

export async function resolveFacilityIds(names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const facilities = await listFacilities();
  const out: string[] = [];
  const unknown: string[] = [];
  for (const raw of names) {
    const value = raw.trim();
    const lower = value.toLowerCase();
    if (lower === "unassigned" || lower === "none") {
      out.push("null");
      continue;
    }
    const match = facilities.find((f) => f.id === value || f.name.toLowerCase() === lower);
    if (match) out.push(match.id);
    else unknown.push(value);
  }
  if (unknown.length > 0) {
    const known = facilities.map((f) => f.name).slice(0, 60).join(", ");
    throw new ToolRefusal(`Unknown facility: ${unknown.join(", ")}. Facilities are: ${known}, or "unassigned".`);
  }
  return out;
}

function releaseSummary(release: PhotoRelease) {
  return {
    id: release.id,
    facility: release.facility_name,
    signed_on: release.signed_on,
    expires_on: release.expires_on,
    status: release.status,
    scopes: release.scopes,
    people: release.subjects.length,
    minors: release.subjects.filter((subject) => subject.is_minor).length,
    has_signed_form: release.has_form,
    linked_files: release.linked_asset_count,
    revoked_at: release.revoked_at,
  };
}

function ticketUrl(ctx: ToolContext, payload: DownloadTicket): { url: string; expires_at: string } {
  const key = downloadTicketKey(process.env.CRON_SECRET);
  if (!key) throw new ToolRefusal("Download links for AI apps are not set up on this server yet. Ask an admin.");
  const ticket = signDownloadTicket(payload, key);
  return { url: url(ctx, `/api/mcp/download/${ticket}`), expires_at: new Date(payload.e * 1000).toISOString() };
}

/** Rule fields for a Read tool from the shared table, so gating is tested in one place. */
function readTool<S extends z.ZodRawShape>(
  name: ReadToolName,
  spec: Omit<ToolSpec<S>, "name" | "level" | "minRole" | "capability" | "module" | "write">,
): AnyToolSpec {
  const r = READ_TOOL_RULES[name];
  return defineTool({ name, level: r.level, minRole: r.minRole, capability: r.capability, module: r.module, ...spec });
}

const NO_SIDE_EFFECTS = "Side effects: none. It only reads. The call is recorded in ALMDAM's Activity log.";

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const READ_TOOLS: readonly AnyToolSpec[] = [
  readTool("search_library", {
    title: "Search the library",
    description: [
      "Search ALMDAM's library the same way the Library page does: approved files, plus restricted ones only when include_restricted is true, in ALMDAM's own order (best match first, then files downloaded most in the last 30 days, then newly uploaded files; with no words, the most downloaded in the last 30 days come first). Branding logos are not listed file by file: a search returns one Branding entry per logo (page_url opens its brand page with that layout picked; versions_url lists every version), or use type \"core\" for whole Branding kits. People who can view Collections (Approvers and Admins by default, or an access grant), or who were added to a collection, also get the matching collections they may see.",
      "Returns file ids, names, status, facilities, tags, the ALMDAM page link, and preview_url: a link through ALMDAM to a small picture (the same one view_asset sends) that works for 5 minutes and is checked again each time it is opened. Files the person only sees with a watermark have no preview_url. Use get_asset for details and get_download_link to download.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: {
      query: z.string().max(200).optional().describe("Words to look for, like \"garden party\", a facility name, or who made it (\"flyer Joe made\" finds flyers whose Creator is Joe). Smart search may match by meaning."),
      type: z.enum(["image", "video", "document", "core"]).optional().describe("Only this kind of file. \"core\" lists Branding kits (the Branding kits choice in the Library's Type row)."),
      facilities: z.array(z.string().max(120)).max(20).optional().describe("Facility names (or ids). \"unassigned\" means files with no facility."),
      include_restricted: z.boolean().optional().describe("Also show restricted files. They cannot be downloaded by most people."),
      sort: z.enum(["updated", "popular"]).optional().describe("Ignored. ALMDAM decides the order (best match, then most downloaded in the last 30 days, then new files); kept so older calls still work."),
      page: z.number().int().min(1).max(500).optional().describe("Page number, 48 results per page."),
    },
    run: async (args, ctx) => {
      const query: LibraryQuery = {
        ...DEFAULT_LIBRARY_QUERY,
        q: (args.query ?? "").trim(),
        type: args.type ?? null,
        facilityIds: await resolveFacilityIds(args.facilities ?? []),
        includeRestricted: args.include_restricted === true,
        page: args.page ?? 1,
      };
      const results = await listLibraryResults(query, {
        role: ctx.principal.role,
        capabilities: ctx.principal.capabilities,
        collectionGrants: ctx.principal.collectionGrants,
        id: ctx.principal.userId,
        email: ctx.principal.email,
      }, undefined, { offset: (query.page - 1) * LIBRARY_AI_PAGE_SIZE, limit: LIBRARY_AI_PAGE_SIZE });
      return {
        data: {
          total: results.total,
          page: results.page,
          page_size: results.pageSize,
          has_more: results.hasMore,
          search_mode: results.searchMode === "hybrid" ? "smart" : "keyword",
          ...(results.kits.length > 0
            ? {
                core_kits: results.kits.map((kit) => ({
                  id: kit.id,
                  name: kit.name,
                  description: kit.description,
                  files: kit.variant_count,
                  page_url: url(ctx, `/branding/${kit.id}`),
                })),
              }
            : {}),
          ...(results.branding.length > 0
            ? {
                branding: results.branding.map((logo) => ({
                  id: logo.id,
                  name: coreAssetTitle(logo),
                  versions: logo.versions,
                  page_url: url(ctx, coreAssetBrandHref(logo)),
                  versions_url: url(ctx, coreAssetHref(logo.id)),
                })),
                branding_total: results.brandingTotal,
              }
            : {}),
          ...(results.collections.length > 0
            ? {
                collections: results.collections.map((collection) => ({
                  id: collection.id,
                  name: collection.name,
                  files: collection.asset_count,
                  page_url: url(ctx, `/collections/${collection.id}`),
                })),
              }
            : {}),
          results: results.assets.map((asset) => cardFor(ctx, asset)),
          ...(query.includeRestricted ? {} : { note: "Restricted files are hidden. Set include_restricted to see them." }),
        },
      };
    },
  }),

  readTool("get_asset", {
    title: "Get file details",
    description: [
      "Details for one file: name, type, size, status, facilities, tags, AI tags, who made it (creators), expiry, photo release summary (counts and dates only, never names), whether you can download it, and the download sizes you can ask for.",
      "Pending and rejected files need the Review queue (Approvers and Admins), or an open request to review that file, and archived files need Approver, the same as the file page.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { asset_id: z.string().uuid().describe("File id from search_library.") },
    run: async (args, ctx) => {
      const id = args.asset_id;
      await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
      const asset = await getAsset(id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      const role = ctx.principal.role;
      const approver = hasRole(role, "approver");
      // Files waiting for review need the Review queue or an open request to review this file;
      // archived files stay with Approvers (as the file page).
      const reviewer = can(ctx.principal, "review_queue");
      if (!canOpenFile(asset.status, ctx.principal, id)) {
        throw new ToolRefusal("You do not have access to that file.");
      }
      const releasesOn = photoReleasesEnabled(ctx.flags);
      const [releaseMap, presets, bypassRole, membership, phiOpen] = await Promise.all([
        releasesOn ? listAssetReleases([id]) : Promise.resolve({} as Awaited<ReturnType<typeof listAssetReleases>>),
        listActiveDownloadPresets(),
        getExpiryBypassRole(),
        coreAssetsEnabled(ctx.flags) ? getAssetCoreMembership(id) : Promise.resolve(null),
        reviewer && ocrPhiEnabled(ctx.flags) ? openPhiIds([id]) : Promise.resolve(new Set<string>()),
      ]);
      const releases = releaseMap[id] ?? [];
      const purged = Boolean(parsePurgedAt(asset.purged_at));
      // Watermarked means view only (Oct 29, 2026, item 1): the same rule as the download routes.
      const canDownload =
        !purged &&
        seesFileClean(asset, ctx.principal, id) &&
        (asset.status === "approved" ||
          ((asset.status === "pending" || asset.status === "rejected") && approver) ||
          (asset.status === "restricted" &&
            staffDownloadAllowed({
              status: asset.status,
              restrictionReason: asset.restriction_reason,
              role,
              bypassRole,
              expiryEnabled: assetExpiryEnabled(ctx.flags),
            })));
      const mime = asset.mime_type.split(";")[0]?.trim() ?? "";
      const originalOnly = mime === "application/pdf" || (ctx.media ?? CLOUDINARY_MEDIA).originalOnly(asset);
      const sizes = presets
        .filter((preset) => !originalOnly || preset.format === "original")
        .map((preset) => ({ size: preset.slug, name: preset.name, format: preset.format }));
      return {
        assetId: id,
        data: {
          id: asset.id,
          filename: asset.filename,
          type: contentType(asset.mime_type),
          mime_type: asset.mime_type,
          size_bytes: asset.file_size_bytes,
          width: asset.width ?? null,
          height: asset.height ?? null,
          status: STATUS_WORDS[asset.status] ?? asset.status,
          ...(asset.status === "restricted"
            ? { restriction: RESTRICTION_WORDS[asset.restriction_reason ?? ""] ?? "Restricted" }
            : {}),
          ...(purged ? { stored_file: "Deleted after it was rejected. The record stays." } : {}),
          facilities: facilityNames(asset.facilities),
          tags: asset.tags,
          ai_tags: asset.ai_tags.map((tag) => tag.name),
          creators: asset.creators.map((creator) => creator.name),
          source: asset.source,
          uploaded_by: asset.uploaded_by,
          created_at: asset.created_at,
          approved_at: asset.approved_at,
          ...(asset.expires_at ? { expires_at: asset.expires_at, expiry_action: asset.expiry_action ?? "restrict" } : {}),
          ...(asset.expired_at ? { expired_at: asset.expired_at } : {}),
          ...(approver && asset.rejection_reason ? { rejection_reason: asset.rejection_reason } : {}),
          ...(phiOpen.has(id)
            ? { privacy_flag_open: "Possible private health information was flagged. A person must check it before approval." }
            : {}),
          ...(releasesOn
            ? {
                photo_releases: {
                  linked: releases.length,
                  people: releases.reduce((sum, release) => sum + release.subjects.length, 0),
                  statuses: releases.map((release) => release.status),
                  scopes: [...new Set(releases.flatMap((release) => release.scopes))],
                  earliest_expiry:
                    releases
                      .map((release) => release.expires_on)
                      .filter((value): value is string => Boolean(value))
                      .sort()[0] ?? null,
                  all_have_signed_forms: releases.length > 0 ? releases.every((release) => release.has_form) : null,
                },
              }
            : {}),
          ...(membership
            ? { core_kit: { id: membership.kit_id, name: membership.kit_name, note: "Use get_core_kit and get_core_download for kit files." } }
            : {}),
          ...(approver ? { versions: asset.versions.length } : {}),
          can_download: canDownload,
          download_sizes: canDownload ? sizes : [],
          page_url: url(ctx, `/assets/${asset.id}`),
          preview_url: previewOf(ctx, asset),
        },
      };
    },
  }),

  readTool("view_asset", {
    title: "Show me this image",
    description: [
      `Shows you one file's picture as a small JPEG (at most ${VISION_MAX_EDGE} pixels on the longest side and ${VISION_MAX_BYTES / 1024} KB, never enlarged, with no camera or location data), together with its name, status, facilities, tags, AI tags, and creators. People with "See AI descriptions" also get ALMDAM's AI description; everyone else gets the AI tags only. A video gives a still and a PDF its first page; other documents have no picture.`,
      "The original file is never sent, and the answer has no link to it. To download, use get_download_link.",
      "You get the picture only when the person you act for would see it without a watermark on the file page: approved files for everyone who can connect; pending, rejected, restricted, and expired files for Approvers, Admins, and people given the Review queue in Admin → Access (pending and rejected need the Review queue itself); archived files for Approvers and Admins. Anything else is refused, never sent with a watermark. A file with an open privacy flag (possible private health information) is refused until a person checks it in Review.",
      "The picture goes to this AI app and the AI model it uses. Do not describe or repeat private health information you see in it. Each picture counts toward the 500 download links a day.",
      "Side effects: none. The call (with the file id) is recorded in ALMDAM's Activity log.",
    ].join("\n"),
    extraBucket: "download_link",
    input: { asset_id: z.string().uuid().describe("File id from search_library.") },
    run: async (args, ctx) => {
      const id = args.asset_id;
      await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
      const asset = await getAsset(id);
      if (!asset) throw new ToolRefusal("No file has that id.");
      const phiOpen = ocrPhiEnabled(ctx.flags)
        ? await openPhiIds([id]).then(
            (open) => open.has(id),
            (error) => {
              if (isMissingRelation(error)) return false;
              throw error;
            },
          )
        : false;
      const refusal = visionRefusal(
        {
          status: asset.status,
          expired_at: asset.expired_at,
          restriction_reason: asset.restriction_reason,
          purged: Boolean(parsePurgedAt(asset.purged_at)),
          phiOpen,
        },
        ctx.principal,
        id,
      );
      if (refusal) throw new ToolRefusal(VISION_REFUSALS[refusal]);
      const showAi = aiTaggingEnabled(ctx.flags) || ocrPhiEnabled(ctx.flags);
      const [made, note] = await Promise.all([
        makeVisionPicture(asset),
        showAi && canSeeAiDescription(ctx.principal) ? visionFileNote(id, ctx.principal) : Promise.resolve(null),
      ]);
      return {
        assetId: id,
        ...(made.ok ? { images: [{ data: made.picture.data.toString("base64"), mimeType: VISION_MIME }] } : {}),
        data: {
          id: asset.id,
          filename: asset.filename,
          type: contentType(asset.mime_type),
          status: STATUS_WORDS[asset.status] ?? asset.status,
          ...(asset.status === "restricted"
            ? { restriction: RESTRICTION_WORDS[asset.restriction_reason ?? ""] ?? "Restricted" }
            : {}),
          facilities: facilityNames(asset.facilities),
          tags: asset.tags,
          ai_tags: asset.ai_tags.map((tag) => tag.name),
          ...(note?.description ? { ai_description: note.description } : {}),
          creators: asset.creators.map((creator) => creator.name),
          picture: made.ok
            ? {
                shows: VISION_KIND_WORDS[made.picture.kind],
                format: VISION_MIME,
                width: made.picture.width,
                height: made.picture.height,
                bytes: made.picture.data.length,
                note: "A small copy for looking at, not the original. Use get_download_link to download.",
              }
            : { none: made.reason },
          page_url: url(ctx, `/assets/${asset.id}`),
        },
      };
    },
  }),

  readTool("get_download_link", {
    title: "Get a download link",
    description: [
      "Makes a download link for one file that works for 10 minutes. Opening it checks your access again (restricted, archived, expired, and photo-release rules) and then downloads the file. ALMDAM never sends the file itself to the AI app.",
      "Files you only see with a watermark in ALMDAM are view only: no download link is made for them.",
      "Pick a shared size from get_asset's download_sizes (default \"original\"), one of your personal sizes, or a one-off width/height. PDFs and very large files are Original only.",
      "Limit: 500 download links a day per connection. Do not post the link anywhere public.",
      "Side effects: none until the link is opened; then it counts as your download. The call is recorded in Activity.",
    ].join("\n"),
    extraBucket: "download_link",
    input: {
      asset_id: z.string().uuid().describe("File id."),
      size: z.string().max(80).optional().describe("Shared size slug, like \"original\", \"web-large\", or \"social-square\"."),
      personal_size_id: z.string().uuid().optional().describe("One of your saved sizes, instead of a shared size."),
      width: z.number().int().min(1).max(10000).optional().describe("One-off width in pixels (needs format)."),
      height: z.number().int().min(1).max(10000).optional().describe("One-off height in pixels (needs format)."),
      fit: z.enum(["fit", "fill"]).optional().describe("With both width and height: fit the whole image inside the box, or crop to fill it."),
      format: z.enum(["jpg", "png", "webp"]).optional().describe("Format for a one-off size."),
    },
    run: async (args, ctx) => {
      const custom =
        args.width != null || args.height != null || args.fit != null || args.format != null
          ? {
              w: args.width != null ? String(args.width) : null,
              h: args.height != null ? String(args.height) : null,
              fit: args.fit ?? null,
              fmt: args.format ?? null,
            }
          : null;
      const checked = await resolveStaffDownload(ctx.principal, {
        assetId: args.asset_id,
        preset: args.size ?? null,
        sizeId: args.personal_size_id ?? null,
        custom,
      });
      if (!checked.ok) throw new ToolRefusal(checked.error === "Not found" ? "No file has that id, or you cannot download it." : checked.error);
      const link = ticketUrl(ctx, {
        v: 1,
        k: "asset",
        c: ctx.principal.connectionId,
        a: args.asset_id,
        ...(args.size ? { p: args.size } : {}),
        ...(args.personal_size_id ? { s: args.personal_size_id } : {}),
        ...(custom?.w ? { w: custom.w } : {}),
        ...(custom?.h ? { h: custom.h } : {}),
        ...(custom?.fit ? { fit: custom.fit } : {}),
        ...(custom?.fmt ? { fmt: custom.fmt } : {}),
        e: ticketExpiry(),
      });
      return {
        assetId: args.asset_id,
        data: {
          url: link.url,
          expires_at: link.expires_at,
          file: checked.filename,
          size: checked.presetName,
          note: "Open this link in a browser to download. It works for 10 minutes and is tied to your account.",
        },
      };
    },
  }),

  readTool("find_similar", {
    title: "Find similar files",
    description: [
      "Up to 12 other files described like this one (More like this on the file page). It compares words, not pictures: no pixels are compared.",
      "How: each file's name, type, facilities, tags, AI tags, the AI-written description and search words, and text found in the picture become a text embedding (the embedding model in Settings → AI & smart search), and the nearest files come first. When that finds fewer than 12, files sharing tags, AI tags (not generic ones such as person or indoor), or a facility fill the list. Files that look alike but are described differently can be missed, and a file ALMDAM has not read yet is matched by its name, tags, and facility only.",
      "Only approved, unrestricted, unexpired Library files are listed, never Branding kit files. The starting file must be one you can open on the file page (pending and rejected files need the Review queue, archived files need Approver).",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { asset_id: z.string().uuid().describe("File id.") },
    run: async (args, ctx) => {
      const id = args.asset_id;
      await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
      const similar = await listSimilarAssets(id, ctx.principal);
      // One answer for a missing file and one this person may not open.
      if (!similar) throw new ToolRefusal(SIMILAR_NOT_FOUND);
      return {
        assetId: id,
        data: {
          results: similar.map((item) => ({
            id: item.id,
            filename: item.filename,
            type: contentType(item.mime_type),
            status: STATUS_WORDS[item.status] ?? item.status,
            page_url: url(ctx, libraryItemHref(item)),
            preview_url: previewOf(ctx, item),
          })),
        },
      };
    },
  }),

  readTool("list_collections", {
    title: "List collections",
    description: [
      "The collections (curated sets of files) this person may see, with how many files each has: every collection open to everyone with View Collections (when they have it), plus the ones an admin added them to. Request deliveries are left out, as on the Collections page. Admins see every collection and can also list archived ones (include_archived).",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { include_archived: z.boolean().optional().describe("Admins only: also list archived collections.") },
    run: async (args, ctx) => {
      const admin = seesEveryCollection(ctx.principal);
      const [collections, archived] = await Promise.all([
        listCollections(ctx.principal),
        admin && args.include_archived ? listArchivedCollections() : Promise.resolve([]),
      ]);
      const view = (collection: (typeof collections)[number]) => {
        const rights = collectionRights(ctx.principal, collection);
        return {
          id: collection.id,
          name: collection.name,
          description: collection.description,
          featured: collection.featured,
          files: collection.asset_count,
          updated_at: collection.updated_at,
          ...(admin && collection.created_by_email ? { owner: collection.created_by_email } : {}),
          ...(collection.archived_at ? { archived_at: collection.archived_at } : {}),
          ...(admin ? { who_can_see: VISIBILITY_LABEL[collection.visibility] } : {}),
          your_access: rights.via === "full" || rights.via === "admin" ? "Full access" : rights.via === "viewer" ? "Viewer" : "View Collections",
          page_url: url(ctx, `/collections/${collection.id}`),
        };
      };
      return {
        data: {
          collections: collections.map(view),
          ...(admin && args.include_archived ? { archived: archived.map(view) } : {}),
        },
      };
    },
  }),

  readTool("get_collection", {
    title: "Open a collection",
    description: ["One collection and its files. Share links are not included.", NO_SIDE_EFFECTS].join("\n"),
    input: { collection_id: z.string().uuid().describe("Collection id from list_collections.") },
    run: async (args, ctx) => {
      const collection = await getCollectionDetail(args.collection_id);
      // One answer for an unknown id and a collection this person may not see (not added, limited
      // to its members, or archived, which is for admins only), as on the Collections page.
      if (!collection || !collectionRights(ctx.principal, collection).see) {
        throw new ToolRefusal("No collection has that id.");
      }
      if (collection.request_id) {
        throw new ToolRefusal("That collection holds the files sent for a request. Open the request in ALMDAM instead.");
      }
      return {
        data: {
          id: collection.id,
          name: collection.name,
          description: collection.description,
          featured: collection.featured,
          ...(collection.archived_at ? { archived_at: collection.archived_at } : {}),
          page_url: url(ctx, `/collections/${collection.id}`),
          files: openableCollectionFiles(ctx.principal, collection.assets).map((asset) => cardFor(ctx, asset)),
        },
      };
    },
  }),

  readTool("list_core_kits", {
    title: "List Branding kits",
    description: [
      "Branding kits (logo kits; AI tool names still call them Core): one per facility or corporate brand, each with its logos in several layouts and colors. Viewers and Contributors see kits with approved files only.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { query: z.string().max(200).optional().describe("Words in the kit name or description.") },
    run: async (args, ctx) => {
      const kits = await listCoreKitsForRole(ctx.principal.role, { q: args.query?.trim() || undefined });
      return {
        data: {
          kits: kits.map((kit) => ({
            id: kit.id,
            name: kit.name,
            description: kit.description,
            files: kit.variant_count,
            page_url: url(ctx, `/branding/${kit.id}`),
            preview_url: kit.cover ? previewOf(ctx, kit.cover) : null,
          })),
        },
      };
    },
  }),

  readTool("get_core_kit", {
    title: "Open a Branding kit",
    description: [
      "One Branding kit: its files and the color choices, sizes, and formats you can pass to get_core_download.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { kit_id: z.string().uuid().describe("Kit id from list_core_kits.") },
    run: async (args, ctx) => {
      const kit = await getCoreKitDetailForRole(args.kit_id, ctx.principal.role);
      if (!kit) throw new ToolRefusal("No Core kit has that id.");
      const colors = studioColorChoices(kit.variants, { tintable: kit.tintable, masterSvgAssetId: kit.master_svg_asset_id });
      return {
        data: {
          id: kit.id,
          name: kit.name,
          description: kit.description,
          page_url: url(ctx, `/branding/${kit.id}`),
          colors: colors.map((choice) => ({
            label: choice.label,
            variant: choice.variantKey,
            ...(choice.svgVariantKey ? { svg_variant: choice.svgVariantKey } : {}),
            ...(choice.pdfVariantKey ? { pdf_variant: choice.pdfVariantKey } : {}),
          })),
          files: kit.variants.map((variant) => ({
            variant: `uploaded:${variant.id}`,
            label: variant.label,
            filename: variant.filename,
            mime_type: variant.mime_type,
            status: STATUS_WORDS[variant.status] ?? variant.status,
            preview_url: previewOf(ctx, variant),
          })),
          sizes: SIMPLE_CORE_SIZES.map((size) => ({ size: size.id, name: size.label, use: size.use, width: size.width })),
          formats: [...DOWNLOAD_FORMATS, "pdf"],
          note: "Custom sizes: \"custom:w:<pixels>\" or \"custom:h:<pixels>\", optionally \":dpi:300\".",
        },
      };
    },
  }),

  readTool("get_core_download", {
    title: "Get a Branding logo download link",
    description: [
      "Makes a 10-minute download link for one Branding logo in a color, size, and format. The file is made when the link is opened, with the same checks as the kit's brand page.",
      "Limit: 500 download links a day per connection.",
      "Side effects: none until the link is opened; then it counts as your Branding download. The call is recorded in Activity.",
    ].join("\n"),
    extraBucket: "download_link",
    input: {
      kit_id: z.string().uuid().describe("Kit id."),
      variant: z.string().max(120).describe("A color or file from get_core_kit, like \"uploaded:<id>\" or \"swatch:#ff6800\"."),
      size: z.string().max(60).optional().describe("small, medium, large, print, original (default), or custom:w:<pixels>."),
      format: z.enum(["png", "jpeg", "jpg", "svg", "pdf"]).optional().describe("File format. Default png."),
    },
    run: async (args, ctx) => {
      const variant = parseDownloadVariant(args.variant);
      const size = parseDownloadSize(args.size ?? "original");
      const format = parseDownloadFormat(args.format ?? "png");
      if (!variant) throw new ToolRefusal("Pick a color or file from get_core_kit.");
      if (!size) throw new ToolRefusal("That size is not valid. Use small, medium, large, print, original, or custom:w:<pixels>.");
      if (!format) throw new ToolRefusal("Pick png, jpeg, svg, or pdf.");
      const kit = await getCoreKitDetailForRole(args.kit_id, ctx.principal.role);
      if (!kit) throw new ToolRefusal("No Core kit has that id.");
      if (variant.type === "uploaded" && !kit.variants.some((item) => item.id === variant.assetId)) {
        throw new ToolRefusal("That file is not in this kit, or you cannot download it.");
      }
      const link = ticketUrl(ctx, {
        v: 1,
        k: "core",
        c: ctx.principal.connectionId,
        a: kit.id,
        var: args.variant.trim(),
        size: (args.size ?? "original").trim(),
        fmt: format,
        e: ticketExpiry(),
      });
      return {
        data: {
          url: link.url,
          expires_at: link.expires_at,
          kit: kit.name,
          note: "Open this link in a browser to download. It works for 10 minutes and is tied to your account.",
        },
      };
    },
  }),

  readTool("list_releases", {
    title: "List photo releases",
    description: [
      "Signed photo releases: facility, dates, status (active, expired, or revoked), allowed uses, how many people, and how many files are linked. Names of people and the signed forms are never sent to an AI app.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { query: z.string().max(200).optional().describe("Facility or other words to filter by.") },
    run: async (args, ctx) => {
      const releases = await listReleases({ q: args.query?.trim() || undefined });
      return {
        data: {
          releases: releases.map((release) => ({ ...releaseSummary(release), page_url: url(ctx, `/releases/${release.id}`) })),
          note: "People's names, notes, and signed forms are only shown inside ALMDAM.",
        },
      };
    },
  }),

  readTool("get_release", {
    title: "Open a photo release",
    description: [
      "One photo release and the files linked to it. Names of people, notes, and the signed form are never sent to an AI app.",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: { release_id: z.string().uuid().describe("Release id from list_releases.") },
    run: async (args, ctx) => {
      const release = await getRelease(args.release_id);
      if (!release) throw new ToolRefusal("No photo release has that id.");
      const files = await listReleaseAssets(release.id);
      return {
        data: {
          ...releaseSummary(release),
          page_url: url(ctx, `/releases/${release.id}`),
          files: files.map((file) => ({
            id: file.id,
            filename: file.filename,
            status: STATUS_WORDS[file.status] ?? file.status,
            ...(file.restriction_reason ? { restriction: RESTRICTION_WORDS[file.restriction_reason] ?? "Restricted" } : {}),
            linked_at: file.linked_at,
            page_url: url(ctx, `/assets/${file.id}`),
          })),
        },
      };
    },
  }),

  readTool("list_requests", {
    title: "List my requests",
    description: ["Requests you made for files or for access, with their status (My requests in ALMDAM).", NO_SIDE_EFFECTS].join("\n"),
    input: {},
    run: async (_args, ctx) => {
      const rows = await listMyRequests(ctx.principal.userId);
      return {
        data: {
          requests: rows.map((row) => ({
            id: row.id,
            type: row.request_type === "access" ? "access" : row.request_type === "guest_access" ? "guest_access" : "file",
            title: row.title,
            status: row.status,
            facility: row.facility_name,
            due_on: row.due_on,
            created_at: row.created_at,
            ...(row.target_asset_id ? { asset_id: row.target_asset_id } : {}),
            ...(row.decline_reason ? { decline_reason: row.decline_reason } : {}),
            ...(row.fulfilled_at ? { fulfilled_at: row.fulfilled_at } : {}),
            page_url: url(ctx, `/requests/mine/${row.id}`),
          })),
        },
      };
    },
  }),

  readTool("list_notifications", {
    title: "List my notifications",
    description: ["Your newest notifications from the bell, and how many are unread. It does not mark anything as read.", NO_SIDE_EFFECTS].join("\n"),
    input: { limit: z.number().int().min(1).max(50).optional().describe("How many, newest first. Default 20.") },
    run: async (args, ctx) => {
      const { items, unread } = await listNotificationsForUser(ctx.principal.userId, { limit: args.limit ?? 20 });
      return {
        data: {
          unread,
          notifications: items.map((item) => ({
            title: item.title,
            kind: item.kind,
            created_at: item.created_at,
            read: Boolean(item.read_at),
            ...(item.link_path ? { link: url(ctx, item.link_path) } : {}),
          })),
        },
      };
    },
  }),

  readTool("get_activity", {
    title: "Read the activity log",
    description: [
      "Recent activity: who changed what, newest first, 50 per page. AI rows are marked. Filter by type, person, file, dates, AI only, one AI connection, or one action (like user.role_change).",
      NO_SIDE_EFFECTS,
    ].join("\n"),
    input: {
      type: z.enum([...ACTIVITY_KINDS] as [string, ...string[]]).optional().describe("Kind of activity."),
      person: z.string().max(200).optional().describe("Part of an email."),
      asset_id: z.string().uuid().optional().describe("Only this file."),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("From this date (YYYY-MM-DD)."),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Up to this date (YYYY-MM-DD)."),
      ai_only: z.boolean().optional().describe("Only things AI apps did."),
      connection_id: z.string().uuid().optional().describe("Only one AI connection (ids are on Settings, Integrations)."),
      action: z.string().max(80).optional().describe("Only one action, like user.role_change or setting.feature_toggle."),
      page: z.number().int().min(1).max(500).optional(),
    },
    run: async (args, ctx) => {
      const params = new URLSearchParams();
      if (args.connection_id) params.set("connection", args.connection_id);
      if (args.action) params.set("action", args.action);
      if (args.type) params.set("kind", args.type);
      if (args.person) params.set("actor", args.person);
      if (args.asset_id) params.set("asset", args.asset_id);
      if (args.from) params.set("from", args.from);
      if (args.to) params.set("to", args.to);
      if (args.ai_only) params.set("who", "ai");
      if (args.page) params.set("page", String(args.page));
      const filter = parseActivityFilter(params, { limit: 50 });
      const page = await listActivity(filter, { countTotal: true });
      return {
        data: {
          total: page.total,
          has_more: page.hasMore,
          history_starts: page.historyStarts,
          rows: page.rows.map((row) => {
            const item = activityItem(row);
            return {
              when: row.occurred_at,
              who: row.actor_email,
              ...(row.actor_kind === "ai" ? { by_ai_app: true } : {}),
              what: activityActionLabel(row.action, row.summary),
              action: row.action,
              ...(item ? { item: item.label, link: url(ctx, item.href) } : {}),
            };
          }),
        },
      };
    },
  }),

];

export function registerTools(server: McpServer, ctx: ToolContext, specs: readonly AnyToolSpec[]): void {
  for (const spec of specs) addTool(server, ctx, spec);
}

/** Names of the tools this connection can use right now (for almdam://me). */
export function allowedToolNames(ctx: ToolContext, specs: readonly AnyToolSpec[]): string[] {
  return specs.filter((spec) => toolAllowed(spec, ctx)).map((spec) => spec.name);
}

/** Tools turned off by a switch (role or connection) that this connection could otherwise use. */
export function switchedOffTools(ctx: ToolContext, specs: readonly AnyToolSpec[]): { name: string; title: string; why: string }[] {
  const out: { name: string; title: string; why: string }[] = [];
  for (const spec of specs) {
    const block = toolBlockFor(spec, ctx);
    if (block && (block.kind === "role_off" || block.kind === "connection_off")) {
      out.push({
        name: spec.name,
        title: spec.title,
        why: block.kind === "role_off" ? "Turned off by an admin for this role" : "Turned off for this connection",
      });
    }
  }
  return out;
}

/**
 * Tools this connection may not use are never registered, so tools/list leaves them out. A call
 * to one of them anyway (an app with an old tool list, or one that guesses) gets a plain reason
 * instead of "not found", and is counted and logged like any refused call. Runs on each JSON-RPC
 * message before the MCP server sees it; anything else passes straight through.
 */
export function attachToolGate(transport: Transport, ctx: ToolContext, specs: readonly AnyToolSpec[]): void {
  const inner = transport.onmessage;
  if (!inner) return;
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  transport.onmessage = (message, extra) => {
    const call = toolCallRequest(message);
    const spec = call ? byName.get(call.name) : undefined;
    const block = spec ? toolBlockFor(spec, ctx) : null;
    if (!call || !spec || !block) {
      inner(message, extra);
      return;
    }
    void refuseBlockedCall(transport, ctx, spec.name, block, call).catch(() => inner(message, extra));
  };
}

async function refuseBlockedCall(
  transport: Transport,
  ctx: ToolContext,
  tool: string,
  block: ToolBlock,
  call: { id: string | number; args: Record<string, unknown> },
): Promise<void> {
  const limited = await rateCheck(ctx, tool, ["read"], call.args);
  if (!limited) {
    logAiToolCall({ principal: ctx.principal, tool, outcome: "refused", reason: block.message, refusal: block.kind, args: call.args });
  }
  const response: JSONRPCMessage = {
    jsonrpc: "2.0",
    id: call.id,
    result: { content: [{ type: "text", text: limited ?? block.message }], isError: true },
  };
  await transport.send(response);
}
