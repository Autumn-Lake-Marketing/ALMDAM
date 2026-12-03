import "server-only";

import { after } from "next/server";
import { z } from "zod";
import { confirmReasons } from "./ai-confirm-rules";
import { getAiOverride, getAiRoleLimits } from "./ai-connector-settings";
import { getConnection, listAllLiveConnections, type AiConnectionListRow } from "./ai-connections";
import { effectiveLevels, levelsLabel, AI_LEVELS } from "./ai-levels";
import {
  LEVEL_WORD,
  ROLE_PLURAL_WORDS,
  TOOL_SWITCH_ROLES,
  connectionSwitchRefusal,
  roleCanEverUse,
  roleSwitchRefusal,
  type SwitchActor,
} from "./ai-tool-access";
import {
  ToolSwitchesNotReady,
  countConnectionSwitchesOff,
  listConnectionToolSwitches,
  listRoleToolSwitches,
  saveConnectionToolSwitches,
  saveRoleToolSwitches,
  toolSwitchesReady,
  TOOL_SWITCHES_NOT_READY,
} from "./ai-tool-switches";
import { loadConnectionUsage, listRecentAiCalls, type ConnectionUsage } from "./ai-usage";
import { outcomeWords } from "./ai-usage-rules";
import { logAudit } from "./audit";
import { isAppRole, type AppRole } from "./auth-rules";
import { effectiveCapabilities } from "./access-grant-rules";
import { loadCollectionGrants } from "./collection-access";
import { loadGrantRows } from "./access-grants";
import { db } from "./db";
import {
  createPresetWithAudit,
  movePresetWithAudit,
  setPresetActiveWithAudit,
  updatePresetWithAudit,
} from "./download-preset-admin";
import { DOWNLOAD_FORMATS, parsePresetInput, presetSummary, type DownloadPresetRow } from "./download-presets";
import { listDownloadPresets } from "./download-presets-db";
import { dropboxEnvAccessToken } from "./dropbox-server";
import { JOBS_NOT_CONFIGURED, jobsConfigured, listDropboxR2Jobs, retryDropboxR2Job, triggerJobRun } from "./dropbox-r2-jobs";
import { downloadPresetsAdminEnabled, dropboxImportEnabled, r2OriginalsEnabled } from "./feature-flags";
import { WARM_ACTIONS, warmControl } from "./media-warm-control";
import { isUuid } from "./assets";
import { WARM_LANES_DEFAULT, WARM_LANES_MAX } from "./media-warm-rules";
import { toolCatalog, toolTitle } from "./mcp-catalog";
import { ADMIN_TOOL_RULES, isToolName, toolRuleFor, type AdminToolName } from "./mcp-tool-rules";
import {
  confirmOrPreview,
  confirmTokenField,
  defineTool,
  READ_ONLY,
  ToolRefusal,
  url,
  type AnyToolSpec,
  type ToolContext,
  type ToolOutput,
  type ToolSpec,
} from "./mcp-tools";
import { backfillOriginalsBatch, countCloudflareOriginals, countSupabaseOriginals } from "./originals-backfill";
import { isMissingRelation } from "./pg-errors";
import { r2Configured, R2_NOT_CONFIGURED } from "./r2";
import { cloudflareOriginalsLine } from "./r2-originals-rules";

/**
 * Admin tools added in phase 5: AI app usage, per-tool switches, the shared download sizes, and
 * maintenance (copying older originals to R2, retrying a Dropbox copy). Like every Admin tool
 * they need the Admin level and the Admin role on every call (ADMIN_TOOL_RULES), call the same
 * lib functions as Settings and the routes, and every change asks to confirm first, even for one
 * item. An AI app can never turn a tool back on for its own connection, another connection of
 * the same person, or that person's role (lib/ai-tool-access.ts).
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const REPLACES = { ...WRITE, destructiveHint: true } as const;

const RECORDED = "The call is recorded in ALMDAM's Activity log with an AI badge.";
const READS = `Side effects: none. It only reads. ${RECORDED}`;
const ASKS = "Always asks to confirm first, even for one item: the first call changes nothing and returns a preview and a confirm_token.";
const MAX_SWITCH_TOOLS = 30;

function opsTool<S extends z.ZodRawShape>(
  name: AdminToolName,
  spec: Omit<ToolSpec<S>, "name" | "level" | "minRole" | "capability" | "module" | "write">,
): AnyToolSpec {
  const r = ADMIN_TOOL_RULES[name];
  return defineTool({ name, level: r.level, minRole: r.minRole, capability: r.capability, module: r.module, write: r.write, ...spec });
}

function confirmFirst(ctx: ToolContext, tool: AdminToolName, args: Record<string, unknown>, preview: Record<string, unknown>) {
  return confirmOrPreview(ctx, tool, args, preview, confirmReasons(tool));
}

function noChange(message: string): ToolOutput {
  return { data: { status: "no_change", message } };
}

function actor(ctx: ToolContext) {
  return { id: ctx.principal.userId, email: ctx.principal.email };
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

function usageView(usage: ConnectionUsage | undefined) {
  const summary = usage?.summary;
  const live = usage?.live;
  return {
    calls: { today_utc: summary?.today ?? 0, last_7_days: summary?.last7 ?? 0, last_30_days: summary?.last30 ?? 0 },
    last_30_days: {
      reads: summary?.reads ?? 0,
      changes: summary?.writes ?? 0,
      asked_to_confirm: summary?.confirms ?? 0,
      refused: summary?.refused ?? { total: 0, rate_limit: 0, level: 0, role: 0, turned_off: 0, other: 0 },
      errors: summary?.errors ?? 0,
    },
    top_tools: (summary?.topTools ?? []).map((row) => ({ tool: row.tool, title: toolTitle(row.tool), calls: row.count })),
    last_call_at: summary?.lastCallAt ?? null,
    ...(live
      ? {
          right_now: {
            calls_this_minute: `${live.callsThisMinute.used} of ${live.callsThisMinute.limit}`,
            changes_this_minute: `${live.changesThisMinute.used} of ${live.changesThisMinute.limit}`,
            download_links_today: `${live.downloadLinksToday.used} of ${live.downloadLinksToday.limit}`,
          },
        }
      : {}),
  };
}

function connectionLabel(row: Pick<AiConnectionListRow, "id" | "name" | "kind" | "email" | "role">) {
  return {
    connection_id: row.id,
    name: row.name,
    kind: row.kind === "pat" ? "Personal key" : "Connected app",
    person: row.email,
    role: row.role,
  };
}

async function liveAccess(row: AiConnectionListRow) {
  const [roleLimits, override, grants, collectionGrants] = await Promise.all([
    getAiRoleLimits(),
    getAiOverride(row.user_id),
    loadGrantRows(row.user_id),
    row.role === "guest" ? Promise.resolve([]) : loadCollectionGrants(row.user_id),
  ]);
  const capabilities = isAppRole(row.role) ? effectiveCapabilities(row.role, grants) : [];
  return {
    levels: effectiveLevels({ granted: row.levels, role: row.role, active: row.active, roleLimits, override, capabilities }),
    capabilities,
    collectionGrants,
  };
}

async function liveLevels(row: AiConnectionListRow) {
  return (await liveAccess(row)).levels;
}

const USAGE_TOOLS: readonly AnyToolSpec[] = [
  opsTool("get_ai_usage", {
    title: "AI app usage",
    description: [
      "How much each connected AI app and personal key is used: calls today (UTC) and in the last 7 and 30 days, reads against changes, how many were refused (rate limit, level, role, turned off, other rules) or hit an error, the most used tools, the last call, and where its limits stand right now. With connection_id, also its latest calls (when, which tool, how it went). Tool arguments are never shown.",
      "The same numbers as Settings, Integrations, AI apps.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      connection_id: z.string().uuid().optional().describe("One connection, from this list or list_users/get_user."),
      person: z.string().max(254).optional().describe("Only this person's connections (email)."),
    },
    run: async (args, ctx) => {
      if (args.connection_id) {
        const row = await getConnection(args.connection_id);
        if (!row) throw new ToolRefusal("No AI connection has that id.");
        const [usage, recent, levels] = await Promise.all([
          loadConnectionUsage([row.id]),
          listRecentAiCalls(row.id, 20),
          liveLevels(row),
        ]);
        return {
          data: {
            ...connectionLabel(row),
            ...(row.revoked_at ? { disconnected_at: row.revoked_at } : {}),
            may_do_now: levels.length > 0 ? levelsLabel(levels) : "Nothing (blocked)",
            ...(row.id === ctx.principal.connectionId ? { this_connection: true } : {}),
            usage: usageView(usage.get(row.id)),
            latest_calls: recent.map((call) => ({
              at: call.at,
              tool: call.tool,
              title: toolTitle(call.tool),
              result: outcomeWords(call.outcome, call.refusal, call.summary),
            })),
            activity_url: url(ctx, `/activity?connection=${row.id}`),
          },
        };
      }
      const person = (args.person ?? "").trim().toLowerCase();
      const rows = (await listAllLiveConnections()).filter((row) => !person || row.email.toLowerCase() === person);
      const usage = await loadConnectionUsage(rows.map((row) => row.id));
      return {
        data: {
          connections: rows.map((row) => ({
            ...connectionLabel(row),
            ...(row.id === ctx.principal.connectionId ? { this_connection: true } : {}),
            usage: usageView(usage.get(row.id)),
            activity_url: url(ctx, `/activity?connection=${row.id}`),
          })),
          days: "Days are UTC days, like the daily download-link limit.",
          page_url: url(ctx, "/settings/integrations#ai-connector-access"),
        },
      };
    },
  }),
];

// ---------------------------------------------------------------------------
// Per-tool switches
// ---------------------------------------------------------------------------

const switchRoleField = z.enum(TOOL_SWITCH_ROLES).describe("viewer, contributor, approver, or admin.");

function toolsByLevel(role: AppRole | null) {
  return AI_LEVELS.map((level) => ({
    level: LEVEL_WORD[level],
    tools: toolCatalog()
      .filter((entry) => entry.level === level)
      .filter((entry) => {
        const rule = toolRuleFor(entry.name);
        return !role || (rule ? roleCanEverUse(role, rule) : false);
      })
      .map((entry) => ({ tool: entry.name, title: entry.title, min_role: entry.minRole, changes_things: entry.write })),
  })).filter((group) => group.tools.length > 0);
}

async function ensureSwitchesReady(): Promise<void> {
  if (!(await toolSwitchesReady())) throw new ToolRefusal(TOOL_SWITCHES_NOT_READY);
}

async function saving<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolSwitchesNotReady || isMissingRelation(error)) throw new ToolRefusal(TOOL_SWITCHES_NOT_READY);
    throw error;
  }
}

const SWITCH_TOOLS: readonly AnyToolSpec[] = [
  opsTool("list_ai_tool_switches", {
    title: "List AI tool switches",
    description: [
      "Which AI tools are turned off: for everyone with a role (set by admins), and on single connections (set by the person who connected it, or by an admin; an admin's switch on someone else's connection is locked). Also lists every tool by level with its plain name, so you can name the right one. Same as Settings, Integrations, AI apps.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      role: switchRoleField.optional().describe("Only this role's switches and the tools it can use."),
      connection_id: z.string().uuid().optional().describe("Only this connection's switches."),
    },
    run: async (args, ctx) => {
      const ready = await toolSwitchesReady();
      if (args.connection_id) {
        const row = await getConnection(args.connection_id);
        if (!row) throw new ToolRefusal("No AI connection has that id.");
        const [switches, roleSwitches, levels] = await Promise.all([
          listConnectionToolSwitches(row.id),
          listRoleToolSwitches(),
          liveLevels(row),
        ]);
        const role = isAppRole(row.role) && row.role !== "guest" ? row.role : null;
        return {
          data: {
            ...connectionLabel(row),
            may_do_now: levels.length > 0 ? levelsLabel(levels) : "Nothing (blocked)",
            turned_off_for_this_connection: switches.map((item) => ({
              tool: item.tool,
              title: toolTitle(item.tool),
              ...(item.locked ? { locked_by_admin: true } : {}),
              by: item.updated_by_email,
              at: item.updated_at,
            })),
            turned_off_for_their_role: role ? roleSwitches[role].map((item) => ({ tool: item.tool, title: toolTitle(item.tool) })) : [],
            ...(ready ? {} : { note: TOOL_SWITCHES_NOT_READY }),
          },
        };
      }
      const [roleSwitches, connections] = await Promise.all([listRoleToolSwitches(), listAllLiveConnections()]);
      const counts = await countConnectionSwitchesOff(connections.map((row) => row.id));
      const roles = args.role ? [args.role] : [...TOOL_SWITCH_ROLES];
      return {
        data: {
          turned_off_by_role: roles.map((role) => ({
            role,
            tools: roleSwitches[role].map((item) => ({ tool: item.tool, title: toolTitle(item.tool), by: item.updated_by_email, at: item.updated_at })),
          })),
          connections_with_tools_off: connections
            .filter((row) => (counts.get(row.id) ?? 0) > 0)
            .map((row) => ({ ...connectionLabel(row), tools_off: counts.get(row.id) ?? 0 })),
          tools_by_level: toolsByLevel(args.role ?? null),
          how_to_change: "set_ai_tool_switch (always asks to confirm first).",
          ...(ready ? {} : { note: TOOL_SWITCHES_NOT_READY }),
          page_url: url(ctx, "/settings/integrations#ai-connector-access"),
        },
      };
    },
  }),

  opsTool("set_ai_tool_switch", {
    title: "Turn AI tools on or off",
    description: [
      "Turns one or more AI tools off (on: false) or back on (on: true), either for everyone with a role, or for one connection. Turning a tool back on only removes a switch: it never gives an AI app more than its level and the person's role allow. An admin's switch on someone else's connection is locked, so its owner cannot turn it back on.",
      "Never allowed: turning a tool back on for this connection, for another connection of the person you act for, or for that person's role. Turning tools off is always allowed.",
      `Give role or connection_id, not both. Up to ${MAX_SWITCH_TOOLS} tools at a time; use list_ai_tool_switches for tool names.`,
      ASKS,
      `Side effects: applies on the AI apps' next call; a tool that is off also stops download links it made. Switch it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: {
      tools: z.array(z.string().min(1).max(64)).min(1).max(MAX_SWITCH_TOOLS).describe("Tool names, like reject_assets."),
      on: z.boolean().describe("true turns them back on, false turns them off."),
      role: switchRoleField.optional(),
      connection_id: z.string().uuid().optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      if (Boolean(args.role) === Boolean(args.connection_id)) throw new ToolRefusal("Give either role or connection_id, not both.");
      const tools = [...new Set(args.tools.map((tool) => tool.trim()))];
      const unknown = tools.filter((tool) => !isToolName(tool));
      if (unknown.length > 0) throw new ToolRefusal(`ALMDAM has no AI tool called ${unknown.join(", ")}. list_ai_tool_switches lists them.`);
      await ensureSwitchesReady();
      const enable = args.on;
      const aiActor: SwitchActor = {
        kind: "ai",
        actorUserId: ctx.principal.userId,
        actorRole: ctx.principal.role,
        connectionId: ctx.principal.connectionId,
      };

      if (args.role) {
        const role = args.role;
        const refusals = tools
          .map((tool) => ({ tool, reason: roleSwitchRefusal({ actor: aiActor, role, rule: toolRuleFor(tool)!, enable }) }))
          .filter((row) => row.reason);
        if (refusals.length > 0) throw new ToolRefusal(refusals.map((row) => `${row.tool}: ${row.reason}`).join(" "));
        const off = new Set((await listRoleToolSwitches())[role].map((row) => row.tool));
        const changes = tools.filter((tool) => off.has(tool) === enable).map((tool) => ({ tool, enable, title: toolTitle(tool) }));
        if (changes.length === 0) return noChange(`Those tools are already ${enable ? "on" : "off"} for ${ROLE_PLURAL_WORDS[role]}.`);
        const affected = (await listAllLiveConnections()).filter((row) => row.role === role).length;
        const preview = await confirmFirst(ctx, "set_ai_tool_switch", args as Record<string, unknown>, {
          for: `Everyone with the role ${role}`,
          [enable ? "turn_back_on" : "turn_off"]: changes.map((change) => change.title),
          live_ai_connections_affected: affected,
          ...(enable ? { note: "Turning a tool on never gives an AI app more than its level and the person's role allow." } : {}),
        });
        if (preview) return preview;
        await saving(() => saveRoleToolSwitches({ role, changes, actor: { ...actor(ctx), aiConnectionId: ctx.principal.connectionId } }));
        return {
          data: {
            status: "saved",
            role,
            [enable ? "turned_back_on" : "turned_off"]: changes.map((change) => change.tool),
            page_url: url(ctx, "/settings/integrations#ai-connector-access"),
          },
        };
      }

      const row = await getConnection(args.connection_id ?? "");
      if (!row || row.revoked_at) throw new ToolRefusal("No live AI connection has that id.");
      if (!isAppRole(row.role)) throw new ToolRefusal("That connection's person has no ALMDAM role.");
      const [{ levels, capabilities, collectionGrants }, current] = await Promise.all([liveAccess(row), listConnectionToolSwitches(row.id)]);
      const stored = new Map(current.map((item) => [item.tool, item]));
      const refusals = tools
        .map((tool) => ({
          tool,
          reason: connectionSwitchRefusal({
            actor: aiActor,
            rule: toolRuleFor(tool)!,
            enable,
            target: {
              connectionId: row.id,
              ownerUserId: row.user_id,
              role: row.role as AppRole,
              levels,
              capabilities,
              collectionGrants,
              current: stored.get(tool) ? { enabled: false, locked: stored.get(tool)!.locked } : null,
            },
          }),
        }))
        .filter((item) => item.reason);
      if (refusals.length > 0) throw new ToolRefusal(refusals.map((item) => `${item.tool}: ${item.reason}`).join(" "));
      const changes = tools.filter((tool) => stored.has(tool) === enable).map((tool) => ({ tool, enable, title: toolTitle(tool) }));
      if (changes.length === 0) return noChange(`Those tools are already ${enable ? "on" : "off"} for that connection.`);
      const own = row.user_id === ctx.principal.userId;
      const preview = await confirmFirst(ctx, "set_ai_tool_switch", args as Record<string, unknown>, {
        for: `${row.kind === "pat" ? "Personal key" : "AI app"} “${row.name}” of ${row.email}`,
        [enable ? "turn_back_on" : "turn_off"]: changes.map((change) => change.title),
        ...(row.id === ctx.principal.connectionId && !enable
          ? { note: "This is the connection you are using. Only the person or an admin can turn these back on." }
          : {}),
        ...(!enable && !own ? { locked: "The owner cannot turn these back on; only an admin can." } : {}),
      });
      if (preview) return preview;
      await saving(() =>
        saveConnectionToolSwitches({
          connection: { id: row.id, name: row.name, ownerEmail: row.email },
          changes,
          lockOff: !own,
          actor: { ...actor(ctx), aiConnectionId: ctx.principal.connectionId },
        }),
      );
      return {
        data: {
          status: "saved",
          connection_id: row.id,
          [enable ? "turned_back_on" : "turned_off"]: changes.map((change) => change.tool),
        },
      };
    },
  }),
];

// ---------------------------------------------------------------------------
// Download sizes
// ---------------------------------------------------------------------------

function sizeView(preset: DownloadPresetRow, index: number) {
  return {
    id: preset.id,
    order: index + 1,
    name: preset.name,
    slug: preset.slug,
    format: preset.format,
    makes: presetSummary(preset),
    max_width: preset.max_width,
    max_height: preset.max_height,
    quality: preset.quality,
    crop_aspect: preset.crop_aspect,
    active: preset.active,
    ...(preset.built_in ? { built_in: true } : {}),
    ...(preset.use_line ? { use: preset.use_line } : {}),
  };
}

async function findSize(raw: string): Promise<{ preset: DownloadPresetRow; all: DownloadPresetRow[] }> {
  const all = await listDownloadPresets();
  const key = raw.trim().toLowerCase();
  const preset = all.find((row) => row.id === key || row.slug === key);
  if (!preset) throw new ToolRefusal("No download size has that id or short name. list_download_sizes lists them.");
  return { preset, all };
}

function sizeEditingOn(ctx: ToolContext): void {
  if (!downloadPresetsAdminEnabled(ctx.flags)) throw new ToolRefusal("Download size editing is turned off in Settings.");
}

const sizeId = z.string().min(1).max(80).describe("The size's id or short name (slug) from list_download_sizes.");
const sizeFields = {
  max_width: z.number().int().min(1).max(10000).nullable().optional().describe("Most pixels wide (never enlarged). null clears it."),
  max_height: z.number().int().min(1).max(10000).nullable().optional().describe("Most pixels tall. null clears it."),
  quality: z.number().int().min(1).max(100).nullable().optional().describe("JPG/WebP quality 1–100. null clears it."),
  crop_aspect: z.string().max(11).nullable().optional().describe("Crop to a shape like 1:1 or 16:9. null for no crop."),
};

const SIZE_TOOLS: readonly AnyToolSpec[] = [
  opsTool("list_download_sizes", {
    title: "List download sizes",
    description: [
      "The shared download sizes everyone picks from (Settings, Library, Download sizes), in menu order: name, short name, format, size, quality, crop, and whether each is on. Personal sizes people saved for themselves are not listed.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      const all = await listDownloadPresets();
      return {
        data: {
          sizes: all.map(sizeView),
          editing_on: downloadPresetsAdminEnabled(ctx.flags),
          page_url: url(ctx, "/settings/library"),
        },
      };
    },
  }),

  opsTool("create_download_size", {
    title: "Add a download size",
    description: [
      "Adds a shared download size at the end of the menu, the same as Add size in Settings, Library. Format original ignores size, quality, and crop. SVG and PDF files can still only download as Original.",
      ASKS,
      `Side effects: everyone with Viewer or higher sees it when they download (if active). update_download_size with active: false turns it off; sizes are never deleted. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: {
      name: z.string().min(1).max(80).describe("Plain name, like “Newsletter banner”."),
      slug: z.string().max(60).optional().describe("Short name for links, lowercase words and dashes. Made from the name when left out."),
      format: z.enum(DOWNLOAD_FORMATS),
      ...sizeFields,
      active: z.boolean().optional().describe("On in the menu right away (default true)."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      sizeEditingOn(ctx);
      const parsed = parsePresetInput({
        name: args.name,
        slug: args.slug ?? "",
        format: args.format,
        max_width: args.max_width ?? "",
        max_height: args.max_height ?? "",
        quality: args.quality ?? "",
        crop_aspect: args.crop_aspect ?? "",
        active: args.active ?? true,
      });
      if (!parsed.ok) throw new ToolRefusal(parsed.error);
      const all = await listDownloadPresets();
      if (all.some((row) => row.slug === parsed.value.slug)) throw new ToolRefusal("That short name is already used.");
      const preview = await confirmFirst(ctx, "create_download_size", args as Record<string, unknown>, {
        name: parsed.value.name,
        slug: parsed.value.slug,
        makes: presetSummary(parsed.value),
        active: parsed.value.active,
        position: `Last in the menu (after ${all.length} sizes).`,
      });
      if (preview) return preview;
      const result = await createPresetWithAudit(parsed.value, actor(ctx));
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "added", slug: parsed.value.slug, page_url: url(ctx, "/settings/library") } };
    },
  }),

  opsTool("update_download_size", {
    title: "Edit a download size",
    description: [
      "Changes a shared download size, or turns it off or on (active), the same as editing it in Settings, Library. Only the fields you give change. Turning a size off hides it from the download menu; downloads that ask for it stop working until it is on again.",
      "Editing a built-in size's fields replaces its built-in shape, the same as in Settings; turning it on or off keeps it.",
      ASKS,
      `Side effects: changes what everyone downloads with that size. Edit it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: {
      size: sizeId,
      name: z.string().min(1).max(80).optional(),
      slug: z.string().max(60).optional(),
      format: z.enum(DOWNLOAD_FORMATS).optional(),
      ...sizeFields,
      active: z.boolean().optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      sizeEditingOn(ctx);
      const { preset, all } = await findSize(args.size);
      const pick = <T,>(value: T | undefined, current: T): T => (value === undefined ? current : value);
      const parsed = parsePresetInput({
        name: pick(args.name, preset.name),
        slug: pick(args.slug, preset.slug),
        format: pick(args.format, preset.format),
        max_width: pick(args.max_width, preset.max_width) ?? "",
        max_height: pick(args.max_height, preset.max_height) ?? "",
        quality: pick(args.quality, preset.quality) ?? "",
        crop_aspect: pick(args.crop_aspect, preset.crop_aspect) ?? "",
        active: pick(args.active, preset.active),
      });
      if (!parsed.ok) throw new ToolRefusal(parsed.error);
      const next = parsed.value;
      const fieldsChanged =
        next.name !== preset.name ||
        next.slug !== preset.slug ||
        next.format !== preset.format ||
        next.max_width !== preset.max_width ||
        next.max_height !== preset.max_height ||
        next.quality !== preset.quality ||
        next.crop_aspect !== preset.crop_aspect;
      const activeChanged = next.active !== preset.active;
      if (!fieldsChanged && !activeChanged) return noChange(`“${preset.name}” already looks like that.`);
      if (next.slug !== preset.slug && all.some((row) => row.slug === next.slug)) throw new ToolRefusal("That short name is already used.");
      const preview = await confirmFirst(ctx, "update_download_size", args as Record<string, unknown>, {
        size: preset.name,
        from: { makes: presetSummary(preset), active: preset.active, slug: preset.slug },
        to: { makes: presetSummary(next), active: next.active, slug: next.slug },
        ...(fieldsChanged && preset.built_in && preset.transform
          ? { built_in: "This is a built-in size with its own shape. Saving these fields replaces that shape, the same as editing it in Settings." }
          : {}),
        ...(activeChanged && !next.active && preset.slug === "original"
          ? { warning: "Original is how people get the full file. Turning it off hides full-file downloads from the menu." }
          : {}),
        ...(next.slug !== preset.slug ? { note: "Links that name the old short name stop picking this size." } : {}),
      });
      if (preview) return preview;
      const result = fieldsChanged
        ? await updatePresetWithAudit(preset.id, next, actor(ctx))
        : await setPresetActiveWithAudit(preset.id, next.active, actor(ctx));
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "saved", size: next.name, active: next.active, page_url: url(ctx, "/settings/library") } };
    },
  }),

  opsTool("move_download_size", {
    title: "Move a download size",
    description: [
      "Moves a shared download size one place up or down in the download menu, the same as the arrows in Settings, Library.",
      ASKS,
      `Side effects: changes the order everyone sees. Move it back to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: { size: sizeId, direction: z.enum(["up", "down"]), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      sizeEditingOn(ctx);
      const { preset, all } = await findSize(args.size);
      const index = all.findIndex((row) => row.id === preset.id);
      const swap = all[args.direction === "up" ? index - 1 : index + 1];
      if (!swap) return noChange(`“${preset.name}” is already at the ${args.direction === "up" ? "top" : "bottom"}.`);
      const preview = await confirmFirst(ctx, "move_download_size", args as Record<string, unknown>, {
        size: preset.name,
        move: `${args.direction === "up" ? "Above" : "Below"} “${swap.name}”`,
      });
      if (preview) return preview;
      const result = await movePresetWithAudit(preset.id, args.direction, actor(ctx));
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "moved", size: preset.name, direction: args.direction } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

/** One background copy per server instance at a time; a second start waits for the next call. */
let backfillRunning = false;

async function lastBackfillRun(): Promise<{ at: string; summary: string } | null> {
  try {
    const { rows } = await db().query<{ at: string; summary: string }>(
      `select occurred_at::text as at, summary from asset_library.audit_log
        where action = 'originals.backfill_batch'
        order by occurred_at desc limit 1`,
    );
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

const MAINTENANCE_TOOLS: readonly AnyToolSpec[] = [
  opsTool("get_maintenance_status", {
    title: "Maintenance status",
    description: [
      "Upkeep that admins run by hand: whether Cloudflare R2 is set up for big originals, how many older originals are still in Supabase Storage and when the last copy batch ran, and Dropbox copies (big Dropbox files copying to R2) that failed or stalled, for everyone. Never shows storage keys or Dropbox links.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      const r2 = r2Configured();
      const [remaining, last, jobs, cloudflare] = await Promise.all([
        countSupabaseOriginals().catch(() => null),
        lastBackfillRun(),
        listDropboxR2Jobs({ email: ctx.principal.email, isAdmin: true }),
        countCloudflareOriginals().catch(() => null),
      ]);
      const needsHelp = jobs.filter((job) => job.status === "failed" || job.stalled);
      return {
        data: {
          originals: {
            r2_set_up: r2,
            large_files_in_r2_switch: r2OriginalsEnabled(ctx.flags) ? "on" : "off",
            older_originals_in_supabase: remaining,
            ...(last ? { last_copy_batch: last } : {}),
            how_to_copy: r2 && (remaining ?? 0) > 0 ? "copy_older_originals (asks to confirm first)." : "Nothing to copy.",
          },
          cloudinary_originals: {
            files_with_original_on_cloudflare: cloudflareOriginalsLine(cloudflare),
          },
          dropbox_copies: {
            background_copies_set_up: jobsConfigured(),
            dropbox_import_switch: dropboxImportEnabled(ctx.flags) ? "on" : "off",
            open: jobs.filter((job) => job.status === "queued" || job.status === "running").length,
            failed: jobs.filter((job) => job.status === "failed").length,
            stalled: jobs.filter((job) => job.stalled).length,
            needs_help: needsHelp.slice(0, 30).map((job) => ({
              job_id: job.id,
              filename: job.filename,
              status: job.stalled ? "stalled" : job.status,
              percent: job.percent,
              ...(job.error ? { error: job.error } : {}),
              started_at: job.created_at,
            })),
            how_to_retry: "retry_dropbox_copy with a job_id (asks to confirm first).",
          },
          page_url: url(ctx, "/settings/integrations"),
        },
      };
    },
  }),

  opsTool("copy_older_originals", {
    title: "Copy older originals to R2",
    description: [
      "Starts one batch of the Supabase Storage → Cloudflare R2 copy (not Cloudinary) for big originals uploaded before R2 (the Copy older originals button in Settings, Integrations): up to 200 files or about 4 minutes, in the background. Each file is checked by size before the library points at the R2 copy. Nothing is deleted; the Supabase copies stay for a later cleanup. Running it again is safe and picks up where it stopped.",
      "Follow it with get_maintenance_status.",
      ASKS,
      `Side effects: copies files and points them at R2. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...WRITE, openWorldHint: true },
    input: { confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      if (!r2Configured()) throw new ToolRefusal(R2_NOT_CONFIGURED);
      const remaining = await countSupabaseOriginals();
      if (remaining === 0) return noChange("No older originals are left in Supabase Storage.");
      if (backfillRunning) throw new ToolRefusal("A copy batch is already running. Check again in a few minutes with get_maintenance_status.");
      const preview = await confirmFirst(ctx, "copy_older_originals", args as Record<string, unknown>, {
        older_originals_in_supabase: remaining,
        this_batch: "Up to 200 files or about 4 minutes, in the background.",
        deletes: "Nothing. The Supabase copies stay.",
      });
      if (preview) return preview;
      backfillRunning = true;
      const principal = ctx.principal;
      after(async () => {
        try {
          const result = await backfillOriginalsBatch({ budgetMs: 240_000, limit: 200 });
          logAudit({
            actorUserId: principal.userId,
            actorEmail: principal.email,
            actorKind: "ai",
            aiConnectionId: principal.connectionId,
            action: "originals.backfill_batch",
            entityType: "setting",
            entityId: "r2_originals",
            summary: `Copied ${result.copied} originals to R2 (${result.failed.length} failed, ${result.remaining} left)`,
            count: result.copied,
          });
        } catch (error) {
          console.error("[mcp] copy_older_originals", error instanceof Error ? error.name : "error");
        } finally {
          backfillRunning = false;
        }
      });
      return {
        data: {
          status: "started",
          older_originals_before: remaining,
          next: "Call get_maintenance_status in about 5 minutes to see how many are left.",
        },
      };
    },
  }),

  opsTool("warm_engine_sizes", {
    title: "Make every size ahead of time (image engine)",
    description: [
      "Makes every picture of every live file ahead of time with ALMDAM's image engine and keeps it in Cloudflare R2, under the same keys the pages and downloads read, so nobody waits for a first view: the Library and file-page previews (clean and watermarked), PDF pages, every active download size and its previews, share-link and embed pictures, and Branding logos and colour downloads. Sizes already in R2 are skipped, so it is safe to run again. Originals are only read.",
      "It runs as a background job (action, default status):",
      `- start: starts a run (or returns the one already going) with lanes (default ${WARM_LANES_DEFAULT}, at most ${WARM_LANES_MAX}; each lane works on one file at a time) and starts its background lanes. By default it lists only files and Branding kits that changed since the last finished run (new uploads and versions, edits, new share links and embeds, kit edits, and anything that run could not finish); when no run has finished for the current engine version it lists everything. full: true lists every live file and kit (a full re-warm; use it after editing download sizes with the Activity log off, or after adding an older, already approved file to a kit with Choose from library, Add to Branding, or add_core_kit_file, when nothing else about the kit or the file changed).`,
      "- continue: restarts lanes that stopped and warms a few files within this call.",
      "- status: files done of total, Branding kits done of total, sizes written now, already there, and failed, files with nothing to warm by reason (videos, Photoshop and other types the engine cannot draw, deleted), files given up, and a time estimate.",
      "- stop: stops the run (sizes made so far stay).",
      "Every call answers in under a minute. Answers carry asset and kit ids and counts, never URLs, keys, or file names.",
      `Side effects: writes R2 copies under derived/ and tints/, and the run's progress rows. Changes no file and no setting. ${RECORDED}`,
    ].join("\n"),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    input: {
      action: z.enum(WARM_ACTIONS).optional().describe("status (default), start, continue, or stop."),
      lanes: z.number().optional().describe(`start: background lanes (default ${WARM_LANES_DEFAULT}, at most ${WARM_LANES_MAX}).`),
      run_id: z.string().max(64).optional().describe("continue, status, stop: the run (default: the running or latest run)."),
      full: z.boolean().optional().describe("start: true lists every live file and kit (a full re-warm). Default: only what changed since the last finished run."),
    },
    run: async (args, ctx) => {
      const action = args.action ?? "status";
      const answer = await warmControl({
        action,
        runId: args.run_id && isUuid(args.run_id) ? args.run_id : null,
        lanes: args.lanes,
        full: args.full === true,
        actorEmail: ctx.principal.email,
        origin: ctx.origin.replace(/\/+$/, ""),
        startedAt: ctx.startedAt,
      });
      if (!answer.ok) throw new ToolRefusal(answer.error);
      return { data: answer };
    },
  }),

  opsTool("retry_dropbox_copy", {
    title: "Retry a Dropbox copy",
    description: [
      "Restarts a big Dropbox → R2 copy that failed or stalled, for anyone (Retry on the Upload page, as an admin). It gets a fresh Dropbox link with ALMDAM's server Dropbox connection and continues from the parts already copied; if the file changed in Dropbox, it starts over. Copies started from a shared link cannot be retried this way: the person selects Retry on the Upload page.",
      "Find job ids with get_maintenance_status.",
      ASKS,
      `Side effects: when the copy finishes, a Pending file is added for the person who started it. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...WRITE, openWorldHint: true },
    input: { job_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      if (!jobsConfigured()) throw new ToolRefusal(JOBS_NOT_CONFIGURED);
      const jobs = await listDropboxR2Jobs({ email: ctx.principal.email, isAdmin: true });
      const job = jobs.find((row) => row.id === args.job_id);
      if (!job) throw new ToolRefusal("No recent Dropbox copy has that job id (copies older than 14 days are not listed).");
      if (job.status === "done") return noChange(`“${job.filename}” already finished copying.`);
      if ((job.status === "running" || job.status === "queued") && !job.stalled) {
        throw new ToolRefusal("This copy is still running. Check it again in a few minutes.");
      }
      const preview = await confirmFirst(ctx, "retry_dropbox_copy", args as Record<string, unknown>, {
        file: job.filename,
        status: job.stalled ? "stalled" : job.status,
        copied_so_far: `${job.percent}%`,
        ...(job.error ? { last_error: job.error } : {}),
      });
      if (preview) return preview;
      let result: Awaited<ReturnType<typeof retryDropboxR2Job>>;
      try {
        result = await retryDropboxR2Job({
          jobId: job.id,
          token: dropboxEnvAccessToken() || null,
          actor: { email: ctx.principal.email, isAdmin: true },
        });
      } catch (error) {
        const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
        if (code === "dropbox_auth") {
          throw new ToolRefusal(
            "ALMDAM's server Dropbox connection is not set up or no longer works, so this copy can't be retried from an AI app. The person who started it can select Retry on the Upload page.",
          );
        }
        throw new ToolRefusal(error instanceof Error && error.message ? error.message : "Could not retry that copy.");
      }
      if (!result.ok) throw new ToolRefusal(result.error);
      const origin = ctx.origin;
      after(() => triggerJobRun(origin, job.id).then(() => undefined));
      return { data: { status: "restarted", job_id: job.id, file: job.filename, next: "Check it with get_maintenance_status." } };
    },
  }),
];


export const ADMIN_OPS_TOOLS: readonly AnyToolSpec[] = [...USAGE_TOOLS, ...SWITCH_TOOLS, ...SIZE_TOOLS, ...MAINTENANCE_TOOLS];
