import "server-only";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { hasRole } from "./auth-rules";
import { CAPABILITY_INFO, can } from "./access-grant-rules";
import {
  AI_LEVEL_DESCRIPTION,
  AI_LEVEL_LABEL,
  AI_LIMIT_ROLES,
  hasLevel,
  levelsLabel,
} from "./ai-levels";
import type { AiPrincipal } from "./ai-access";
import { logAiToolCall } from "./ai-audit";
import { getAiRoleLimits } from "./ai-connector-settings";
import { AI_RATE_LIMITS } from "./ai-rate-rules";
import { FEATURE_FLAG_KEYS } from "./feature-flags";
import { settingById } from "./settings-registry";
import { GUIDE_TOPICS, guideMarkdown, guideUri } from "./mcp-guide";
import { allowedToolNames, rateCheck, registerTools, switchedOffTools, type ToolContext } from "./mcp-tools";
import { allToolSpecs } from "./mcp-catalog";
import { secretStatuses } from "./mcp-admin-rules";
import { getExpiryBypassRole } from "./asset-expiry";
import { getAiSettings } from "./ai-settings-store";
import { SETTINGS_SECTIONS } from "./settings-registry";

export const MCP_SERVER_NAME = "almdam";
export const MCP_SERVER_VERSION = "5.2.0";

function instructions(principal: AiPrincipal): string {
  const contribute = hasLevel(principal.levels, "contribute") && (hasRole(principal.role, "contributor") || can(principal, "upload"));
  const review = hasLevel(principal.levels, "review") && can(principal, "review_queue");
  const admin = hasLevel(principal.levels, "admin") && hasRole(principal.role, "admin");
  return [
    "ALMDAM is Autumn Lake Healthcare's digital asset library (photos, videos, logos, documents).",
    `You are acting for ${principal.email} (ALMDAM role: ${principal.role}). This connection may use: ${levelsLabel(principal.levels)}.`,
    "Start with almdam://guide/overview to learn how ALMDAM works, and almdam://me for what you may do.",
    "An admin or the person may have turned single tools off for this connection. almdam://me lists them; a call to one is refused with the reason. Never try to get around a tool that is off.",
    "Where things live: Library (/) is the main search; a file's page is /assets/<id>; Branding (/branding) holds logo kits (tools call them Core); Collections (/collections) are curated groups for sharing outside; Upload (/upload); Review (/review) is the approval queue; Requests (/requests); Admin (/admin) has Access, where admins give or take away single capabilities per person. almdam://guide/overview has the full map.",
    "Roles are defaults, not a ladder: an admin can grant or remove single capabilities per person (Admin → Access). almdam://me lists what this person can do right now.",
    "Use search_library to find files, get_asset for details, view_asset to look at a small copy of a file's picture, and get_download_link for a 10-minute download link.",
    "view_asset never sends an original or a link to one, and refuses files this person would only see with a watermark. The picture goes to this AI app and its model; do not repeat private health information you see.",
    ...(contribute
      ? [
          "To add files, read almdam://guide/ai-uploads first: start_upload gives private upload URLs, you PUT the bytes, then finish_upload. Never paste file contents into a tool call.",
          "When a tool reports a duplicate (needs_choice) or asks for confirmation (needs_confirmation), stop and ask the person before calling again.",
          review
            ? "New files are Pending until an approver reviews them."
            : "New files are Pending until an approver reviews them. You cannot approve, restrict, or reject.",
        ]
      : []),
    ...(review
      ? [
          "To review, read almdam://guide/ai-review first. list_review_queue shows what is waiting; get_review_item shows everything about one file, including why Approve is blocked.",
          "Never answer the privacy checklist, set phi_checked, or clear a PHI flag on your own judgment. Only record what the person tells you they checked in ALMDAM.",
          "Rejecting, revoking or widening links, creating outside links, detaching photo releases, clearing privacy marks, cutting an expiry, and bulk changes return needs_confirmation first: show the preview to the person and only confirm when they agree.",
        ]
      : []),
    ...(admin
      ? [
          "For admin work (people, roles, AI limits, settings, collections, Branding kits, deleting files, analytics), read almdam://guide/ai-admin first.",
          "Every admin change returns needs_confirmation first, even for one item. Show the preview to the person and only confirm when they agree. Never confirm on your own.",
          "You can never change the role, sign-in, or AI limit of the person you act for, demote or deactivate the last active admin, or read or set secrets. Turning off AI apps cuts off this connection too.",
        ]
      : []),
    "Never post download or upload links publicly. Do not repeat private health information you see in files. Names of people in photo releases are never shared with you.",
    "Every call is recorded in ALMDAM's Activity log with an AI badge.",
  ].join("\n");
}

function json(uri: URL, data: unknown): ReadResourceResult {
  return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(data, null, 2) }] };
}

function markdown(uri: URL, text: string): ReadResourceResult {
  return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
}

/** Counts a resource read against the connection's limits and logs it like a tool call. */
async function readResource(
  ctx: ToolContext,
  uri: URL,
  build: () => Promise<ReadResourceResult> | ReadResourceResult,
): Promise<ReadResourceResult> {
  const args = { uri: uri.href };
  const limited = await rateCheck(ctx, "read_resource", ["read"], args);
  if (limited) return markdown(uri, limited);
  const result = await build();
  logAiToolCall({ principal: ctx.principal, tool: "read_resource", outcome: "ok", args });
  return result;
}

/**
 * A fresh MCP server for one request, built for the person behind the token. Only the tools
 * and resources they may use are registered (level, role, module, and the per-tool switches), so
 * tools/list matches what they can do. attachToolGate (lib/mcp-tools.ts) answers calls to the
 * other tools with a plain reason.
 */
export function buildMcpServer(ctx: ToolContext): McpServer {
  const { principal, origin, flags } = ctx;
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, title: "ALMDAM" },
    { instructions: instructions(principal), capabilities: { tools: {}, resources: {} } },
  );
  const ALL_TOOLS = allToolSpecs();

  registerTools(server, ctx, ALL_TOOLS);

  for (const topic of GUIDE_TOPICS) {
    server.registerResource(
      `guide-${topic.id}`,
      guideUri(topic.id),
      { title: topic.title, description: topic.description, mimeType: "text/markdown" },
      (uri) => readResource(ctx, uri, () => markdown(uri, guideMarkdown(topic.id) ?? "This guide page is not available.")),
    );
  }

  server.registerResource(
    "me",
    "almdam://me",
    {
      title: "Who you are acting for",
      description: "The ALMDAM person behind this connection, their role, what this connection may do, and its limits.",
      mimeType: "application/json",
    },
    (uri) =>
      readResource(ctx, uri, () =>
        json(uri, {
          email: principal.email,
          role: principal.role,
          // What the person can do in ALMDAM right now: their role's defaults plus access grants.
          access: principal.capabilities.map((capability) => CAPABILITY_INFO[capability].label),
          connection: {
            name: principal.name,
            kind: principal.kind === "pat" ? "Personal key" : "Connected app",
            granted: levelsLabel(principal.granted),
            allowed_now: levelsLabel(principal.levels),
            levels: principal.levels.map((level) => ({ level: AI_LEVEL_LABEL[level], means: AI_LEVEL_DESCRIPTION[level] })),
          },
          tools: allowedToolNames(ctx, ALL_TOOLS),
          turned_off_tools: switchedOffTools(ctx, ALL_TOOLS),
          limits: Object.values(AI_RATE_LIMITS).map((row) => row.label),
          manage_connections: `${origin}/account/ai`,
        }),
      ),
  );

  if (hasRole(principal.role, "admin")) {
    server.registerResource(
      "settings-summary",
      "almdam://settings/summary",
      {
        title: "Settings summary (admins)",
        description: "Which ALMDAM features are on or off, other settings, the AI limit for each role, and which secrets are set (never their values). Read-only.",
        mimeType: "application/json",
      },
      (uri) =>
        readResource(ctx, uri, async () => {
          const [roleLimits, bypass, ai] = await Promise.all([getAiRoleLimits(), getExpiryBypassRole(), getAiSettings()]);
          return json(uri, {
            features: FEATURE_FLAG_KEYS.filter((key) => !settingById(key)?.hidden).map((key) => {
              const entry = settingById(key);
              return {
                key,
                name: entry?.label ?? key,
                section: SETTINGS_SECTIONS.find((section) => section.id === entry?.section)?.label ?? null,
                on: flags[key],
              };
            }),
            other_settings: {
              asset_expiry_bypass_role: bypass,
              ai_require_zdr: ai.requireZdr,
              ai_skip_core_variants: ai.skipCoreVariants,
              ai_vision_model: ai.visionModel,
              ai_embedding_model: ai.embeddingModel,
            },
            ai_limits_by_role: Object.fromEntries(AI_LIMIT_ROLES.map((role) => [role, AI_LEVEL_LABEL[roleLimits[role]]])),
            secrets: secretStatuses(process.env),
            how_to_change: hasLevel(principal.levels, "admin")
              ? "Use list_settings and update_setting (every change asks to confirm first)."
              : "Change settings in ALMDAM. This connection does not have the Admin level.",
            settings_page: `${origin}/settings/general`,
          });
        }),
    );
  }

  return server;
}
