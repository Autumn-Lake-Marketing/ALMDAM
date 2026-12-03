import "server-only";

import { after } from "next/server";
import { z } from "zod";
import { confirmReasons, type ConfirmFacts } from "./ai-confirm-rules";
import { getAiOverride, getAiRoleLimits, listAiOverrides } from "./ai-connector-settings";
import { listAllLiveConnections, listUserConnections } from "./ai-connections";
import { downloadTicketKey, signDownloadTicket, ticketExpiry } from "./ai-download-ticket";
import {
  CORE_IMPORT_PATH_CAP,
  createCoreImportJob,
  getAiJob,
  listRecentAiJobs,
  planCoreImportFromDropbox,
  runCoreImportJob,
  type AiJobRow,
} from "./ai-jobs";
import {
  AI_LEVEL_LABEL,
  AI_LIMIT_ROLES,
  levelsLabel,
  limitChoicesForRole,
  personLimit,
  personCeiling,
  type AiLevelLimit,
} from "./ai-levels";
import { DEFAULT_EMBEDDING_MODEL, DEFAULT_VISION_MODEL, isAiSettingKey } from "./ai-settings";
import { getAiSettings } from "./ai-settings-store";
import { ANALYTICS_RANGES, ANALYTICS_REPORTS, INACTIVE_WINDOWS } from "./analytics-rules";
import { loadAnalytics, parseAnalyticsQuery } from "./analytics";
import { loadDeleteCandidates, deleteAssetStoredCopies } from "./asset-delete";
import { getExpiryBypassRole } from "./asset-expiry";
import { DEFAULT_EXPIRY_BYPASS_ROLE } from "./asset-expiry-rules";
import { getAsset } from "./assets";
import { buildAuditSummary, logAudit } from "./audit";
import { bootstrapEmails, countActiveAdmins, findAppUserByEmail } from "./auth";
import { APP_ROLES, isAppRole, isBootstrapEmail, normalizeAuthEmail, normalizeDomain, type AppRole } from "./auth-rules";
import { CAPABILITY_INFO, effectiveCapabilities, grantsThatCount } from "./access-grant-rules";
import { loadGrantRows } from "./access-grants";
import { bulkAddToCollection, bulkArchive, loadBulkAssets } from "./bulk-actions";
import { undoBulkBatch, UNDO_WINDOW_MS, UNDOABLE_ACTIONS } from "./bulk-undo";
import { archiveCollection, changeCollectionOwner, removeCollection } from "./collection-admin";
import {
  COLLECTION_ADMIN_NOT_READY,
  collectionLinkState,
  completeCollectionInput,
  countOpenCollectionLinks,
  createCollection,
  getCollection,
  listArchivedCollections,
  listCollectionAssetIds,
  parseCollectionBody,
  removeAssetFromCollection,
  reorderCollectionAssets,
  updateCollection,
  type Collection,
} from "./collections";
import {
  attachVariant,
  completeCoreKitInput,
  CoreKitError,
  createCoreKit,
  deleteCoreKit,
  getCoreKitDetail,
  parseCoreKitBody,
  removeVariant,
  sanitizeLabel,
  updateCoreKit,
  type CoreKitDetail,
} from "./core-kits";
import { coreKitDisplayName, coreKitNameInSection, coreSectionId, coreSectionTitle } from "./core-sections";
import { db } from "./db";
import {
  aiConnectorEnabled,
  getFeatureFlags,
  guestRoleEnabled,
  isFeatureFlagKey,
  type FeatureFlagKey,
} from "./feature-flags";
import {
  CORE_SECTION_CHOICES,
  DELETE_MAX_FILES,
  ROLE_CAN,
  ROLE_WORDS,
  collectionChangeRefusal,
  coreImportStalled,
  inviteRoleRefusal,
  parentFlagOff,
  parsePersonLimit,
  parseSettingValue,
  personLimitRefusal,
  planAssetDelete,
  planUserChange,
  purgeTargetSummary,
  readCoreImportProgress,
  roleLimitRefusal,
  secretStatuses,
  settingChangeEffects,
  settingsCatalog,
  settingValueWords,
  writableSetting,
  PANEL_TOOLS,
  type SettingKind,
  type SettingValue,
} from "./mcp-admin-rules";
import { collectionAddAllowed } from "./mcp-contribute-rules";
import { ADMIN_OPS_TOOLS } from "./mcp-admin-ops-tools";
import { ADMIN_TOOL_RULES, type AdminToolName } from "./mcp-tool-rules";
import {
  confirmOrPreview,
  confirmTokenField,
  defineTool,
  READ_ONLY,
  STATUS_WORDS,
  ToolRefusal,
  url,
  type AnyToolSpec,
  type ToolContext,
  type ToolOutput,
  type ToolSpec,
} from "./mcp-tools";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { pickSubmittedFlags } from "./settings-save";
import {
  saveAiOverrideWithAudit,
  saveAiRoleLimitsWithAudit,
  saveAiSettingsWithAudit,
  saveExpiryBypassRoleWithAudit,
  saveFlagChangesWithAudit,
} from "./settings-apply";
import { sectionById, settingById, SETTINGS_SECTIONS, type SettingsSectionId } from "./settings-registry";
import {
  addAllowedDomain,
  changeUserAccess,
  createInvite,
  findInvite,
  getAppUser,
  listAppUsers,
  listInvites,
  removeAllowedDomain,
  removeInvite,
  type AppUserRow,
} from "./user-admin";

/**
 * Admin tools for the AI connector (phase 4): people and invites, role and AI limits, settings
 * and feature switches, any collection, Core kits, archiving and deleting files, bulk Undo, and
 * analytics. Every tool needs the Admin level and the Admin role on every call
 * (lib/mcp-tool-rules.ts): exactly the people who can do it in ALMDAM.
 *
 * Each tool calls the same lib functions as the Settings actions and the routes behind the pages
 * (lib/user-admin.ts, lib/settings-apply.ts, lib/collections.ts, lib/core-kits.ts,
 * lib/bulk-actions.ts, lib/bulk-undo.ts, lib/analytics.ts), so the last-admin, Guest, invite,
 * photo-release, and share rules are the UI's. On top of them, an AI app never changes the person
 * who connected it, never reads or sets a secret, and every change asks the person to confirm
 * first, even for one item (lib/ai-confirm-rules.ts). Activity rows carry the AI badge.
 */

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
/** Adds or sets something; the same call twice ends in the same place. */
const SETS = { ...WRITE, idempotentHint: true } as const;
/** Replaces or removes state; the same call twice ends in the same place. */
const REPLACES = { ...WRITE, destructiveHint: true, idempotentHint: true } as const;
/** Removes something for good. */
const REMOVES = { ...WRITE, destructiveHint: true } as const;
/** Changes what people outside ALMDAM can open (share and gallery links). */
const OUTSIDE_LINKS = { ...WRITE, destructiveHint: true, idempotentHint: true, openWorldHint: true } as const;

const RECORDED = "The call is recorded in ALMDAM's Activity log with an AI badge.";
const READS = `Side effects: none. It only reads. ${RECORDED}`;
const ASKS = "Always asks to confirm first, even for one item: the first call changes nothing and returns a preview and a confirm_token.";

const PREVIEW_NAMES = 20;
const MAX_FILES = 50;

function rule(name: AdminToolName) {
  const r = ADMIN_TOOL_RULES[name];
  return { name, level: r.level, minRole: r.minRole, capability: r.capability, module: r.module, write: r.write };
}

function adminTool<S extends z.ZodRawShape>(
  name: AdminToolName,
  spec: Omit<ToolSpec<S>, "name" | "level" | "minRole" | "capability" | "module" | "write">,
): AnyToolSpec {
  return defineTool({ ...rule(name), ...spec });
}

function actor(ctx: ToolContext) {
  return { id: ctx.principal.userId, email: ctx.principal.email };
}

function bulkActor(ctx: ToolContext) {
  return { id: ctx.principal.userId, email: ctx.principal.email, role: ctx.principal.role, aiConnectionId: ctx.principal.connectionId };
}

/** Every admin write asks first. Returns the preview, or null once the person confirmed. */
function confirmFirst(
  ctx: ToolContext,
  tool: AdminToolName,
  args: Record<string, unknown>,
  preview: Record<string, unknown>,
  facts: ConfirmFacts = {},
): Promise<ToolOutput | null> {
  return confirmOrPreview(ctx, tool, args, preview, confirmReasons(tool, facts));
}

function noChange(message: string): ToolOutput {
  return { data: { status: "no_change", message } };
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** Turns a missing grant or column into a plain "apply the migration" refusal. */
async function needsMigration<T>(work: () => Promise<T>, message = COLLECTION_ADMIN_NOT_READY): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (pgErrorCode(error) === "42501" || isMissingRelation(error)) throw new ToolRefusal(message);
    throw error;
  }
}

const personField = z.string().min(3).max(254).describe("The person's email (or their user id from list_users).");

// ---------------------------------------------------------------------------
// People and sign-in
// ---------------------------------------------------------------------------

async function findPerson(raw: string): Promise<AppUserRow> {
  const person = await getAppUser(raw);
  if (!person) throw new ToolRefusal("No ALMDAM account has that email or id. They need to sign in once first, or use invite_user.");
  return person;
}

function limitWords(limit: AiLevelLimit | null): string {
  return limit ? AI_LEVEL_LABEL[limit] : "Same as role";
}

async function liveConnectionCount(userId: string): Promise<number> {
  const rows = await listUserConnections(userId);
  return rows.filter((row) => !row.revoked_at).length;
}

async function planChange(ctx: ToolContext, person: AppUserRow, next: { role?: AppRole; active?: boolean }) {
  const [admins, flags] = await Promise.all([countActiveAdmins(), getFeatureFlags()]);
  const plan = planUserChange({
    callerUserId: ctx.principal.userId,
    target: { id: person.id, email: person.email, role: person.role, active: person.active },
    role: next.role,
    active: next.active,
    activeAdminCount: admins,
    guestEnabled: guestRoleEnabled(flags),
    bootstrapEmails: bootstrapEmails(),
  });
  if (!plan.ok) throw new ToolRefusal(plan.reason);
  return plan;
}

/** Role and sign-in changes share one flow: plan, confirm, save through Settings' own function. */
async function userAccessTool(
  ctx: ToolContext,
  tool: "change_user_role" | "deactivate_user" | "reactivate_user",
  args: Record<string, unknown> & { user: string },
  next: { role?: AppRole; active?: boolean },
): Promise<ToolOutput> {
  const person = await findPerson(args.user);
  const plan = await planChange(ctx, person, next);
  if (plan.unchanged) {
    return noChange(
      next.active === undefined
        ? `${person.email} is already ${ROLE_WORDS[person.role]}.`
        : `${person.email} is already ${person.active ? "active" : "deactivated"}.`,
    );
  }
  const connections = await liveConnectionCount(person.id);
  const preview = await confirmFirst(ctx, tool, args, {
    person: person.email,
    changes: plan.changes,
    effects: plan.effects,
    ...(connections > 0 ? { their_ai_connections: connections } : {}),
  });
  if (preview) return preview;
  // Checked again now: someone may have changed the admins since the preview.
  const fresh = await planChange(ctx, await findPerson(person.id), next);
  const result = await changeUserAccess({ id: person.id, role: fresh.next.role, active: fresh.next.active, actor: actor(ctx) });
  if (!result.ok) throw new ToolRefusal(result.error);
  return {
    data: {
      status: "saved",
      person: person.email,
      role: ROLE_WORDS[fresh.next.role],
      active: fresh.next.active,
      changes: fresh.changes,
      page_url: url(ctx, "/settings/users"),
    },
  };
}

const PEOPLE_TOOLS: readonly AnyToolSpec[] = [
  adminTool("list_users", {
    title: "List people and invites",
    description: [
      "Everyone with an ALMDAM account (email, role, active, last sign-in, and any AI limit set for them), emails pre-approved with a role, and the email domains that may sign in. Same as Settings, Users & access.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {
      query: z.string().max(200).optional().describe("Part of an email."),
      role: z.enum(APP_ROLES).optional().describe("Only this role."),
      status: z.enum(["active", "deactivated", "all"]).optional().describe("Default all."),
    },
    run: async (args, ctx) => {
      const [users, invites, domains, overrides, flags] = await Promise.all([
        listAppUsers(),
        listInvites(),
        db().query<{ domain: string }>(`select domain from asset_library.allowed_domains order by domain`),
        listAiOverrides(),
        getFeatureFlags(),
      ]);
      const q = (args.query ?? "").trim().toLowerCase();
      const bootstrap = bootstrapEmails();
      const overrideBy = new Map(overrides.map((row) => [row.user_id, row.max_level]));
      const shown = users.filter(
        (user) =>
          (!q || user.email.includes(q)) &&
          (!args.role || user.role === args.role) &&
          (args.status === "active" ? user.active : args.status === "deactivated" ? !user.active : true),
      );
      return {
        data: {
          total: shown.length,
          active_admins: users.filter((user) => user.role === "admin" && user.active).length,
          guest_role_on: guestRoleEnabled(flags),
          people: shown.slice(0, 500).map((user) => ({
            id: user.id,
            email: user.email,
            role: ROLE_WORDS[user.role],
            active: user.active,
            last_sign_in_at: user.last_sign_in_at,
            ...(overrideBy.has(user.id) ? { ai_limit: limitWords(overrideBy.get(user.id) ?? null) } : {}),
            ...(isBootstrapEmail(user.email, bootstrap) ? { bootstrap_admin: true } : {}),
            ...(user.id === ctx.principal.userId ? { you: true } : {}),
          })),
          ...(shown.length > 500 ? { note: "Only the first 500 are listed. Use query or role to narrow it." } : {}),
          invites: invites
            .filter((invite) => !q || invite.email.includes(q))
            .map((invite) => ({ email: invite.email, role: ROLE_WORDS[invite.role], invited_by: invite.invited_by, created_at: invite.created_at })),
          sign_in_domains: domains.rows.map((row) => row.domain),
          page_url: url(ctx, "/settings/users"),
        },
      };
    },
  }),

  adminTool("get_user", {
    title: "Look at one person",
    description: [
      "One person's role, whether they can sign in, last sign-in, their AI limit (and what it works out to), and their live AI connections (names and levels only, never keys). Also says if the email is only pre-approved.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { user: personField },
    run: async (args, ctx) => {
      const person = await getAppUser(args.user);
      if (!person) {
        const email = normalizeAuthEmail(args.user);
        const invite = email ? await findInvite(email) : null;
        if (invite) {
          return {
            data: {
              email: invite.email,
              account: "Not yet. This email is pre-approved and gets its role the first time it signs in.",
              invited_role: ROLE_WORDS[invite.role],
              invited_by: invite.invited_by,
            },
          };
        }
        throw new ToolRefusal("No ALMDAM account or invite has that email or id.");
      }
      const [roleLimits, override, connections, grants] = await Promise.all([
        getAiRoleLimits(),
        getAiOverride(person.id),
        listUserConnections(person.id),
        loadGrantRows(person.id),
      ]);
      const live = connections.filter((row) => !row.revoked_at);
      const capabilities = effectiveCapabilities(person.role, grants);
      const changes = grantsThatCount(person.role, grants);
      return {
        data: {
          id: person.id,
          email: person.email,
          role: ROLE_WORDS[person.role],
          can_do: ROLE_CAN[person.role],
          access_grants:
            changes.length === 0
              ? "None: exactly their role's defaults."
              : changes.map((change) => `${change.effect === "add" ? "Added" : "Taken away"}: ${CAPABILITY_INFO[change.capability].label}`),
          can_use_now: capabilities.map((capability) => CAPABILITY_INFO[capability].label),
          active: person.active,
          last_sign_in_at: person.last_sign_in_at,
          created_at: person.created_at,
          ...(isBootstrapEmail(person.email, bootstrapEmails()) ? { bootstrap_admin: "Always becomes Admin when signing in (BOOTSTRAP_ADMIN_EMAILS)." } : {}),
          ...(person.id === ctx.principal.userId ? { you: "This is the person this AI app acts for. It cannot change them." } : {}),
          ai: {
            limit: override ? AI_LEVEL_LABEL[override] : `Same as role (${AI_LEVEL_LABEL[roleLimits[person.role]]})`,
            works_out_to: AI_LEVEL_LABEL[personLimit({ role: person.role, roleLimits, override, capabilities })],
            most_they_can_hold: AI_LEVEL_LABEL[personCeiling(person.role, capabilities)],
            connections: live.map((row) => ({
              name: row.name,
              kind: row.kind === "pat" ? "Personal key" : "Connected app",
              levels: levelsLabel(row.levels),
              last_used_at: row.last_used_at,
              created_at: row.created_at,
            })),
          },
          page_url: url(ctx, "/settings/users"),
        },
      };
    },
  }),

  adminTool("invite_user", {
    title: "Pre-approve an email",
    description: [
      "Lets an email sign in to ALMDAM with the role you pick (Pre-approve email in Settings, Users). Only for someone without an account; change an existing person with change_user_role. No email is sent: tell them to open ALMDAM's address and choose “First time here? Set a password” (sign-in is email and password only).",
      "Guest can be picked only while the Guest role is on. A second invite for the same email replaces the first.",
      ASKS,
      `Side effects: that email can sign in. cancel_invite undoes it until they sign in. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      email: z.string().min(3).max(254).describe("Their email."),
      role: z.enum(APP_ROLES).describe("Role they get the first time they sign in."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const email = normalizeAuthEmail(args.email);
      if (!email) throw new ToolRefusal("That is not a valid email address.");
      const refusal = inviteRoleRefusal(args.role, guestRoleEnabled(ctx.flags));
      if (refusal) throw new ToolRefusal(refusal);
      if (await findAppUserByEmail(email)) {
        throw new ToolRefusal("That person already has an account. Use change_user_role instead.");
      }
      const existing = await findInvite(email);
      if (existing && existing.role === args.role) return noChange(`${email} is already pre-approved as ${ROLE_WORDS[args.role]}.`);
      const preview = await confirmFirst(ctx, "invite_user", args as Record<string, unknown>, {
        email,
        role: ROLE_WORDS[args.role],
        can_do: ROLE_CAN[args.role],
        ...(existing ? { replaces: `The pending invite as ${ROLE_WORDS[existing.role]}.` } : {}),
        note: `No email is sent. Tell them to open ${ctx.origin}/login and choose “First time here? Set a password”.`,
      });
      if (preview) return preview;
      const result = await createInvite({ email, role: args.role, actor: actor(ctx) });
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "invited", email, role: ROLE_WORDS[args.role], sign_in_at: ctx.origin } };
    },
  }),

  adminTool("cancel_invite", {
    title: "Cancel an invite",
    description: [
      "Removes a pre-approved email, so it can no longer sign in unless its domain is allowed. People who already signed in keep their account; use deactivate_user for them.",
      ASKS,
      `Side effects: that email loses its pre-approval. invite_user adds it back. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { email: z.string().min(3).max(254), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const email = normalizeAuthEmail(args.email);
      if (!email) throw new ToolRefusal("That is not a valid email address.");
      const invite = await findInvite(email);
      if (!invite) return noChange(`${email} has no pending invite.`);
      const domains = await db().query<{ domain: string }>(`select domain from asset_library.allowed_domains`);
      const domainAllowed = domains.rows.some((row) => email.endsWith(`@${row.domain}`));
      const preview = await confirmFirst(ctx, "cancel_invite", args as Record<string, unknown>, {
        email,
        invited_as: ROLE_WORDS[invite.role],
        effects: domainAllowed
          ? "Their domain is allowed, so they can still sign in, as a Viewer."
          : "They can no longer sign in.",
      });
      if (preview) return preview;
      const result = await removeInvite({ email, actor: actor(ctx) });
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "cancelled", email } };
    },
  }),

  adminTool("change_user_role", {
    title: "Change someone's role",
    description: [
      "Changes one person's ALMDAM role, the same as Settings, Users. The last active admin can never be demoted, Guest can be given only while the Guest role is on, and an AI app can never change the person who connected it.",
      "Their AI apps can never do more than their new role.",
      ASKS,
      `Side effects: changes what they can do at once. Change it back to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { user: personField, role: z.enum(APP_ROLES), confirm_token: confirmTokenField },
    run: (args, ctx) => userAccessTool(ctx, "change_user_role", args as Record<string, unknown> & { user: string }, { role: args.role }),
  }),

  adminTool("deactivate_user", {
    title: "Deactivate someone",
    description: [
      "Stops one person from signing in (the Active switch in Settings, Users). Every AI app and personal key they connected stops working at once. The last active admin can never be deactivated, and an AI app can never deactivate the person who connected it.",
      ASKS,
      `Side effects: they are refused on their next request. reactivate_user undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { user: personField, confirm_token: confirmTokenField },
    run: (args, ctx) => userAccessTool(ctx, "deactivate_user", args as Record<string, unknown> & { user: string }, { active: false }),
  }),

  adminTool("reactivate_user", {
    title: "Reactivate someone",
    description: [
      "Lets a deactivated person sign in again with their role.",
      ASKS,
      `Side effects: they can sign in again. deactivate_user undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: { user: personField, confirm_token: confirmTokenField },
    run: (args, ctx) => userAccessTool(ctx, "reactivate_user", args as Record<string, unknown> & { user: string }, { active: true }),
  }),

  adminTool("set_person_ai_limit", {
    title: "Set one person's AI limit",
    description: [
      `The most this person's AI apps may do: none, read, contribute, review, or admin, or "role" to follow their role's limit again (Settings, Integrations, What AI apps may do). Never more than their role can do. An AI app can never change the limit of the person who connected it.`,
      ASKS,
      `Side effects: applies to their AI apps on the next call. Set it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      user: personField,
      limit: z.enum(["none", "read", "contribute", "review", "admin", "role"]),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const person = await findPerson(args.user);
      const choice = parsePersonLimit(args.limit);
      if (!choice) throw new ToolRefusal("Pick none, read, contribute, review, admin, or role.");
      const capabilities = effectiveCapabilities(person.role, await loadGrantRows(person.id));
      const refusal = personLimitRefusal({ callerUserId: ctx.principal.userId, targetUserId: person.id, role: person.role, choice, capabilities });
      if (refusal) throw new ToolRefusal(refusal);
      const next: AiLevelLimit | null = choice === "role" ? null : choice;
      const [roleLimits, current, connections] = await Promise.all([
        getAiRoleLimits(),
        getAiOverride(person.id),
        liveConnectionCount(person.id),
      ]);
      if (current === next) return noChange(`${person.email}'s AI limit is already ${limitWords(next)}.`);
      const preview = await confirmFirst(ctx, "set_person_ai_limit", args as Record<string, unknown>, {
        person: person.email,
        role: ROLE_WORDS[person.role],
        from: limitWords(current),
        to: limitWords(next),
        works_out_to: AI_LEVEL_LABEL[personLimit({ role: person.role, roleLimits, override: next, capabilities })],
        ...(connections > 0 ? { their_ai_connections: connections, effects: "Their AI apps get the new limit on their next call." } : {}),
      });
      if (preview) return preview;
      await saveAiOverrideWithAudit({ person: { id: person.id, email: person.email }, next, actor: actor(ctx) });
      return { data: { status: "saved", person: person.email, ai_limit: limitWords(next) } };
    },
  }),

  adminTool("add_sign_in_domain", {
    title: "Allow a sign-in domain",
    description: [
      "Lets anyone with an email at this exact domain sign in as a Viewer (Allowed domains in Settings, Users). Subdomains are not included unless listed.",
      ASKS,
      `Side effects: new people at that domain can sign in. remove_sign_in_domain undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: { domain: z.string().min(3).max(253).describe("Like autumnhc.net."), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const domain = normalizeDomain(args.domain);
      if (!domain) throw new ToolRefusal("Enter a domain like autumnhc.net.");
      const { rows } = await db().query(`select 1 from asset_library.allowed_domains where domain = $1`, [domain]);
      if (rows.length > 0) return noChange(`${domain} is already allowed.`);
      const preview = await confirmFirst(ctx, "add_sign_in_domain", args as Record<string, unknown>, {
        domain,
        effects: `Anyone with an email ending in @${domain} can sign in as a Viewer: browse and download approved files.`,
      });
      if (preview) return preview;
      const result = await addAllowedDomain({ domain, actor: actor(ctx) });
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "added", domain } };
    },
  }),

  adminTool("remove_sign_in_domain", {
    title: "Remove a sign-in domain",
    description: [
      "Stops new people at this domain from signing in. People who already have an account keep it (deactivate them one by one if needed), and pre-approved emails still work.",
      ASKS,
      `Side effects: new sign-ins from that domain are refused. add_sign_in_domain undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { domain: z.string().min(3).max(253), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const domain = normalizeDomain(args.domain);
      if (!domain) throw new ToolRefusal("That domain is not valid.");
      const { rows } = await db().query(`select 1 from asset_library.allowed_domains where domain = $1`, [domain]);
      if (rows.length === 0) return noChange(`${domain} is not an allowed domain.`);
      const people = (await listAppUsers()).filter((user) => user.email.endsWith(`@${domain}`) && user.active).length;
      const preview = await confirmFirst(ctx, "remove_sign_in_domain", args as Record<string, unknown>, {
        domain,
        effects: `New people at @${domain} can no longer sign in.`,
        ...(people > 0 ? { people_who_keep_access: people } : {}),
      });
      if (preview) return preview;
      const result = await removeAllowedDomain({ domain, actor: actor(ctx) });
      if (!result.ok) throw new ToolRefusal(result.error);
      return { data: { status: "removed", domain } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Roles and AI limits
// ---------------------------------------------------------------------------

const ROLE_TOOLS: readonly AnyToolSpec[] = [
  adminTool("list_role_limits", {
    title: "List roles and their limits",
    description: [
      "Every role: what it can do in ALMDAM, how many people have it, the most an AI app may do for it (and the choices), plus who can still download and share expired files. Same as Settings, Integrations and Compliance.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: {},
    run: async (_args, ctx) => {
      const [users, roleLimits, bypass, overrides] = await Promise.all([
        listAppUsers(),
        getAiRoleLimits(),
        getExpiryBypassRole(),
        listAiOverrides(),
      ]);
      return {
        data: {
          roles: APP_ROLES.map((role) => ({
            role: ROLE_WORDS[role],
            key: role,
            can_do: ROLE_CAN[role],
            active_people: users.filter((user) => user.role === role && user.active).length,
            most_an_ai_app_may_do: AI_LEVEL_LABEL[roleLimits[role]],
            ai_choices: role === "guest" ? ["none"] : limitChoicesForRole(role),
            ...(role === ctx.principal.role ? { your_role: "An AI app cannot change the AI limit for its own person's role." } : {}),
          })),
          people_with_their_own_ai_limit: overrides.length,
          expired_files_usable_by: `${ROLE_WORDS[bypass]} and higher`,
          how_to_change: "set_ai_role_limit for a role, set_person_ai_limit for one person, update_setting asset_expiry_bypass_role for expired files.",
          page_url: url(ctx, "/settings/integrations#ai-connector-access"),
        },
      };
    },
  }),

  adminTool("set_ai_role_limit", {
    title: "Set the AI limit for a role",
    description: [
      "The most an AI app may do for everyone with one role, from the same choices as Settings, Integrations (never more than the role itself can do). Guests can never connect. An AI app cannot change the limit for the role of the person who connected it.",
      ASKS,
      `Side effects: applies to every AI app of people with that role on their next call. Set it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      role: z.enum(AI_LIMIT_ROLES as unknown as [string, ...string[]]),
      limit: z.enum(["none", "read", "contribute", "review", "admin"]),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const refusal = roleLimitRefusal({ callerRole: ctx.principal.role, role: args.role, limit: args.limit });
      if (refusal) throw new ToolRefusal(refusal);
      const role = args.role as (typeof AI_LIMIT_ROLES)[number];
      const limit = args.limit as AiLevelLimit;
      const [roleLimits, users, connections] = await Promise.all([getAiRoleLimits(), listAppUsers(), listAllLiveConnections()]);
      const from = roleLimits[role];
      if (from === limit) return noChange(`${ROLE_WORDS[role]}s are already limited to ${AI_LEVEL_LABEL[limit]}.`);
      const affected = connections.filter((row) => row.role === role).length;
      const preview = await confirmFirst(ctx, "set_ai_role_limit", args as Record<string, unknown>, {
        role: ROLE_WORDS[role],
        from: AI_LEVEL_LABEL[from],
        to: AI_LEVEL_LABEL[limit],
        people_with_this_role: users.filter((user) => user.role === role && user.active).length,
        live_ai_connections_affected: affected,
        note: "People with their own AI limit (set_person_ai_limit) keep it.",
      });
      if (preview) return preview;
      await saveAiRoleLimitsWithAudit([{ role, from, to: limit }], actor(ctx));
      return { data: { status: "saved", role: ROLE_WORDS[role], most_an_ai_app_may_do: AI_LEVEL_LABEL[limit] } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Settings and feature switches
// ---------------------------------------------------------------------------

const AI_SETTING_DEFAULTS: Record<string, string | boolean> = {
  asset_expiry_bypass_role: DEFAULT_EXPIRY_BYPASS_ROLE,
  ai_require_zdr: true,
  ai_skip_core_variants: true,
  ai_vision_model: DEFAULT_VISION_MODEL,
  ai_embedding_model: DEFAULT_EMBEDDING_MODEL,
};

/** Current values of the settings that are not switches. */
async function settingValues(): Promise<Record<string, string | boolean>> {
  const [bypass, ai] = await Promise.all([getExpiryBypassRole(), getAiSettings()]);
  return {
    asset_expiry_bypass_role: bypass,
    ai_require_zdr: ai.requireZdr,
    ai_skip_core_variants: ai.skipCoreVariants,
    ai_vision_model: ai.visionModel,
    ai_embedding_model: ai.embeddingModel,
  };
}

async function currentSettingValue(key: string, kind: SettingKind): Promise<SettingValue> {
  if (kind === "flag" && isFeatureFlagKey(key)) return (await getFeatureFlags())[key];
  return (await settingValues())[key];
}

async function lastChanged(key: string): Promise<{ by: string | null; at: string } | null> {
  try {
    const { rows } = await db().query<{ updated_at: string; updated_by_email: string | null }>(
      `select updated_at::text as updated_at, updated_by_email from asset_library.app_settings where key = $1`,
      [key],
    );
    return rows[0] ? { by: rows[0].updated_by_email, at: rows[0].updated_at } : null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

const SECTION_IDS = SETTINGS_SECTIONS.map((section) => section.id) as [SettingsSectionId, ...SettingsSectionId[]];

const SETTINGS_TOOLS: readonly AnyToolSpec[] = [
  adminTool("list_settings", {
    title: "List settings",
    description: [
      "Every ALMDAM setting, grouped like the Settings pages, with plain labels, what each does, its current value and default, what happens when it is off, and whether an AI app may change it. Lists (people, domains, download sizes) say which tool manages them.",
      "Secrets (webhooks, API keys, tokens) are never shown, only whether each one is set.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { section: z.enum(SECTION_IDS).optional().describe("Only one Settings page.") },
    run: async (args, ctx) => {
      const [values, roleLimits] = await Promise.all([settingValues(), getAiRoleLimits()]);
      const groups = settingsCatalog({ flags: ctx.flags, values, defaults: AI_SETTING_DEFAULTS });
      const label = args.section ? sectionById(args.section).label : null;
      return {
        data: {
          sections: label ? groups.filter((group) => group.section === label) : groups,
          ...(label
            ? {}
            : {
                ai_limits_by_role: Object.fromEntries(AI_LIMIT_ROLES.map((role) => [ROLE_WORDS[role], AI_LEVEL_LABEL[roleLimits[role]]])),
                secrets: secretStatuses(process.env),
              }),
          how_to_change: "update_setting with the key and true or false (or the value). Every change asks to confirm first.",
          page_url: url(ctx, args.section ? sectionById(args.section).path : "/settings/general"),
        },
      };
    },
  }),

  adminTool("get_setting", {
    title: "Look at one setting",
    description: [
      "One setting by key (from list_settings): what it does, its value and default, what happens when it is off, what it depends on, and who changed it last.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { key: z.string().min(1).max(80) },
    run: async (args, ctx) => {
      const writable = writableSetting(args.key);
      const entry = settingById(args.key.trim());
      if (!writable.ok) {
        if (entry && !entry.hidden && (entry.kind === "panel" || entry.kind === "status" || entry.kind === "link")) {
          return {
            data: {
              key: entry.id,
              label: entry.label,
              description: entry.description,
              kind: entry.kind === "panel" ? "list" : entry.kind === "status" ? "status" : "page",
              how: entry.kind === "panel" ? (PANEL_TOOLS[entry.id] ?? "Change it in ALMDAM.") : writable.reason,
              ...(entry.kind === "status" ? { secrets: secretStatuses(process.env) } : {}),
              page_url: url(ctx, sectionById(entry.section).path),
            },
          };
        }
        throw new ToolRefusal(writable.reason);
      }
      const value = await currentSettingValue(writable.entry.id, writable.kind);
      const parent = parentFlagOff(writable.entry, ctx.flags);
      const changed = await lastChanged(writable.entry.id);
      const def = writable.kind === "flag" ? writable.entry.defaultValue : AI_SETTING_DEFAULTS[writable.entry.id];
      return {
        data: {
          key: writable.entry.id,
          label: writable.entry.label,
          section: sectionById(writable.entry.section).label,
          description: writable.entry.description,
          value: settingValueWords(writable.kind, value),
          ...(def !== undefined ? { default: settingValueWords(writable.kind, def) } : {}),
          ...(writable.entry.offNote ? { when_off: writable.entry.offNote } : {}),
          ...(writable.entry.parent ? { depends_on: settingById(writable.entry.parent)?.label } : {}),
          ...(parent ? { locked_because: `${parent.label} is off. Turn it on first.` } : {}),
          ...(writable.kind === "expiry_bypass_role" ? { choices: ["viewer", "contributor", "approver", "admin"] } : {}),
          ...(writable.kind === "ai_model" ? { format: "provider/model, for example anthropic/claude-haiku-5.5" } : {}),
          ...(changed ? { last_changed: changed } : {}),
          page_url: url(ctx, sectionById(writable.entry.section).path),
        },
      };
    },
  }),

  adminTool("update_setting", {
    title: "Change a setting",
    description: [
      "Turns a feature on or off, or sets one value, the same way the Settings pages save it: switches (true or false), asset_expiry_bypass_role (viewer, contributor, approver, or admin), ai_require_zdr and ai_skip_core_variants (true or false), and ai_vision_model or ai_embedding_model (provider/model).",
      "A switch under another switch cannot change while its parent is off. Secrets and keys cannot be set by an AI app. AI limits use set_ai_role_limit.",
      "Turning ai_connector_enabled off stops every AI app at once, including this one; only an admin in ALMDAM can turn it back on.",
      ASKS,
      `Side effects: changes ALMDAM for everyone at once. Change it back to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      key: z.string().min(1).max(80).describe("Setting key from list_settings."),
      value: z.union([z.boolean(), z.string().max(120)]).describe("true or false for switches; the value for others."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const writable = writableSetting(args.key);
      if (!writable.ok) throw new ToolRefusal(writable.reason);
      const { entry, kind } = writable;
      const parsed = parseSettingValue(kind, args.value);
      if (!parsed.ok) throw new ToolRefusal(parsed.reason);
      const before = await getFeatureFlags();
      const parent = parentFlagOff(entry, before);
      if (parent) throw new ToolRefusal(`${entry.label} is locked while ${parent.label} is off. Turn on ${parent.label} first.`);
      const current = await currentSettingValue(entry.id, kind);
      if (current === parsed.value) return noChange(`${entry.label} is already ${settingValueWords(kind, current)}.`);
      const cutsOffAi = entry.id === "ai_connector_enabled" && parsed.value === false;
      const preview = await confirmFirst(
        ctx,
        "update_setting",
        args as Record<string, unknown>,
        {
          setting: entry.label,
          key: entry.id,
          section: sectionById(entry.section).label,
          from: settingValueWords(kind, current),
          to: settingValueWords(kind, parsed.value),
          effects: settingChangeEffects(entry, kind, parsed.value),
        },
        { cutsOffAi },
      );
      if (preview) return preview;

      const who = actor(ctx);
      if (kind === "flag" && isFeatureFlagKey(entry.id)) {
        const key: FeatureFlagKey = entry.id;
        // The same picker the section form uses: only a key that section owns can change.
        const picked = pickSubmittedFlags(
          { section: entry.section, keys: [key], values: { [key]: parsed.value === true ? "on" : null } },
          before,
        );
        if (!picked.ok) throw new ToolRefusal(picked.error);
        await saveFlagChangesWithAudit({ before, next: picked.next, changed: picked.changed, actor: who });
      } else if (kind === "expiry_bypass_role" && typeof parsed.value === "string" && isAppRole(parsed.value)) {
        await saveExpiryBypassRoleWithAudit(parsed.value, who);
      } else if ((kind === "ai_boolean" || kind === "ai_model") && isAiSettingKey(entry.id)) {
        await saveAiSettingsWithAudit({ [entry.id]: parsed.value }, who);
      } else {
        throw new ToolRefusal("That setting cannot be changed here.");
      }
      return {
        data: {
          status: "saved",
          setting: entry.label,
          value: settingValueWords(kind, parsed.value),
          ...(cutsOffAi && aiConnectorEnabled(before)
            ? { note: "AI apps are now off. This connection stops working on its next call. An admin can turn them back on in ALMDAM, Settings, Integrations." }
            : {}),
        },
      };
    },
  }),
];

// ---------------------------------------------------------------------------
// Collections (any collection)
// ---------------------------------------------------------------------------

async function collectionFor(id: string, opts: { allowArchived?: boolean } = {}): Promise<Collection> {
  const collection = await getCollection(id);
  if (!collection) throw new ToolRefusal("No collection has that id.");
  const refusal = collectionChangeRefusal(collection, opts);
  if (refusal) throw new ToolRefusal(refusal);
  return collection;
}

function collectionView(ctx: ToolContext, collection: Collection) {
  return {
    id: collection.id,
    name: collection.name,
    description: collection.description,
    featured: collection.featured,
    files: collection.asset_count,
    ...(collection.created_by_email ? { owner: collection.created_by_email } : {}),
    ...(collection.archived_at ? { archived_at: collection.archived_at } : {}),
    page_url: url(ctx, `/collections/${collection.id}`),
  };
}

async function ownerFor(raw: string | undefined, ctx: ToolContext): Promise<{ id: string; email: string }> {
  if (!raw) return { id: ctx.principal.userId, email: ctx.principal.email };
  const email = normalizeAuthEmail(raw);
  const person = email ? await findAppUserByEmail(email) : null;
  if (!person || !person.active) throw new ToolRefusal("The owner must be an active ALMDAM account. Check the email with list_users.");
  return { id: person.id, email: person.email };
}

async function coverCheck(coverId: string | null | undefined): Promise<string | null> {
  if (!coverId) return null;
  const asset = await getAsset(coverId);
  if (!asset) throw new ToolRefusal("No file has that cover id.");
  return asset.filename;
}

function auditCollection(
  ctx: ToolContext,
  action: "collection.create" | "collection.edit" | "collection.reorder",
  collectionId: string,
): void {
  logAudit({
    actorUserId: ctx.principal.userId,
    actorEmail: ctx.principal.email,
    action,
    entityType: "collection",
    entityId: collectionId,
    summary: buildAuditSummary({ action, actorEmail: ctx.principal.email }),
  });
}

const collectionIdField = z.string().uuid().describe("Collection id from list_collections.");
const assetIdsField = z.array(z.string().uuid()).min(1).max(MAX_FILES).describe(`File ids, up to ${MAX_FILES}.`);

const COLLECTION_TOOLS: readonly AnyToolSpec[] = [
  adminTool("create_collection", {
    title: "Create a collection",
    description: [
      "Makes a new collection (New collection on the Collections page). Featured collections are marked Featured on the Collections list. The owner defaults to the person you act for; owner_email makes someone else the owner (their AI apps can then add files to it).",
      ASKS,
      `Side effects: approvers and admins see it on Collections. delete_collection removes it. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: {
      name: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      featured: z.boolean().optional().describe("Mark it Featured on the Collections list. Default false."),
      cover_asset_id: z.string().uuid().optional().describe("A file to use as the cover. Only an approved file shows as the cover."),
      owner_email: z.string().max(254).optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const parsed = parseCollectionBody(
        { name: args.name, description: args.description ?? null, cover_asset_id: args.cover_asset_id ?? null, featured: args.featured ?? false },
        false,
      );
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const [owner, cover] = await Promise.all([ownerFor(args.owner_email, ctx), coverCheck(args.cover_asset_id)]);
      const input = completeCollectionInput(parsed.input);
      const preview = await confirmFirst(ctx, "create_collection", args as Record<string, unknown>, {
        name: input.name,
        description: input.description,
        featured: input.featured,
        ...(cover ? { cover: cover } : {}),
        owner: owner.email,
      });
      if (preview) return preview;
      const collection = await createCollection(input, owner);
      auditCollection(ctx, "collection.create", collection.id);
      return { data: { status: "created", collection: collectionView(ctx, collection), next: "add_files_to_collection adds files." } };
    },
  }),

  adminTool("update_collection", {
    title: "Edit a collection",
    description: [
      "Changes a collection's name, description, cover, or whether it is featured (Collections, Edit). Leave a field out to keep it; send null to clear the description or cover.",
      ASKS,
      `Side effects: changes what people see. Edit it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      collection_id: collectionIdField,
      name: z.string().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
      featured: z.boolean().optional(),
      cover_asset_id: z.string().uuid().nullable().optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id);
      const body: Record<string, unknown> = {};
      if (args.name !== undefined) body.name = args.name;
      if (args.description !== undefined) body.description = args.description;
      if (args.featured !== undefined) body.featured = args.featured;
      if (args.cover_asset_id !== undefined) body.cover_asset_id = args.cover_asset_id;
      if (Object.keys(body).length === 0) throw new ToolRefusal("Send at least one of name, description, featured, or cover_asset_id.");
      const parsed = parseCollectionBody(body, true);
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const cover = await coverCheck(parsed.input.cover_asset_id);
      const changes: string[] = [];
      if (parsed.input.name !== undefined && parsed.input.name !== collection.name) changes.push(`Name: “${collection.name}” → “${parsed.input.name}”`);
      if (parsed.input.description !== undefined && parsed.input.description !== collection.description) {
        changes.push(parsed.input.description ? "Description: replaced" : "Description: cleared");
      }
      if (parsed.input.featured !== undefined && parsed.input.featured !== collection.featured) {
        changes.push(parsed.input.featured ? "Featured" : "No longer featured");
      }
      if (parsed.input.cover_asset_id !== undefined && parsed.input.cover_asset_id !== collection.cover_asset_id) {
        changes.push(cover ? `Cover: ${cover}` : "Cover: picked automatically");
      }
      if (changes.length === 0) return noChange("Nothing would change.");
      const preview = await confirmFirst(ctx, "update_collection", args as Record<string, unknown>, { collection: collection.name, changes });
      if (preview) return preview;
      const updated = await updateCollection(collection.id, parsed.input);
      if (!updated) throw new ToolRefusal("No collection has that id.");
      auditCollection(ctx, "collection.edit", collection.id);
      return { data: { status: "saved", collection: collectionView(ctx, updated), changes } };
    },
  }),

  adminTool("add_files_to_collection", {
    title: "Add files to any collection",
    description: [
      `Adds approved or restricted files (up to ${MAX_FILES}) to any collection, like Add to collection. Files already in it are left alone; pending, rejected, and archived files stay out. Expired files follow the same rule as the Library.`,
      "Approved files then show on the collection's live share and gallery links.",
      ASKS,
      `Side effects: changes the collection. Returns an undo_id for undo_bulk_change (15 minutes). ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: { collection_id: collectionIdField, asset_ids: assetIdsField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id);
      const ids = unique(args.asset_ids);
      const [assets, members] = await Promise.all([loadBulkAssets(ids), listCollectionAssetIds(collection.id)]);
      const already = new Set(members);
      const allowed: string[] = [];
      const leftOut: { id: string; filename?: string; reason: string }[] = [];
      for (const id of ids) {
        const asset = assets.get(id);
        if (!asset) leftOut.push({ id, reason: "No file has that id." });
        else if (already.has(id)) leftOut.push({ id, filename: asset.filename, reason: "Already in the collection." });
        else if (!collectionAddAllowed(asset.status)) leftOut.push({ id, filename: asset.filename, reason: "Only approved or restricted files can go in a collection." });
        else allowed.push(id);
      }
      if (allowed.length === 0) throw new ToolRefusal(`Nothing to add. ${leftOut.map((row) => `${row.filename ?? row.id}: ${row.reason}`).join(" ")}`);
      const liveLinks = await countOpenCollectionLinks(collection.id);
      const preview = await confirmFirst(
        ctx,
        "add_files_to_collection",
        args as Record<string, unknown>,
        {
          collection: collection.name,
          files: allowed.length,
          file_names: allowed.slice(0, PREVIEW_NAMES).map((id) => assets.get(id)?.filename),
          ...(liveLinks > 0 ? { live_links: liveLinks, warning: `Approved files you add show on its ${liveLinks} live share or gallery link(s).` } : {}),
          ...(leftOut.length > 0 ? { left_out: leftOut } : {}),
        },
      );
      if (preview) return preview;
      const result = await bulkAddToCollection(allowed, collection.id, bulkActor(ctx));
      if ("error" in result && "status" in result) throw new ToolRefusal(result.error);
      return {
        data: {
          added: result.ok.length,
          failed: [...leftOut, ...result.failed],
          collection: collection.name,
          ...(result.batch_id ? { undo_id: result.batch_id, undo_until: new Date(Date.now() + UNDO_WINDOW_MS).toISOString() } : {}),
        },
      };
    },
  }),

  adminTool("remove_files_from_collection", {
    title: "Remove files from a collection",
    description: [
      `Takes files (up to ${MAX_FILES}) out of a collection, like Remove on Collections, Edit. The files stay in the library; they stop showing on the collection's share and gallery links.`,
      ASKS,
      `Side effects: changes the collection. add_files_to_collection puts them back. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { collection_id: collectionIdField, asset_ids: assetIdsField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id);
      const ids = unique(args.asset_ids);
      const [members, assets] = await Promise.all([listCollectionAssetIds(collection.id), loadBulkAssets(ids)]);
      const inside = new Set(members);
      const remove = ids.filter((id) => inside.has(id));
      const notIn = ids.filter((id) => !inside.has(id));
      if (remove.length === 0) return noChange("None of those files are in the collection.");
      const preview = await confirmFirst(ctx, "remove_files_from_collection", args as Record<string, unknown>, {
        collection: collection.name,
        files: remove.length,
        file_names: remove.slice(0, PREVIEW_NAMES).map((id) => assets.get(id)?.filename ?? id),
        ...(notIn.length > 0 ? { not_in_collection: notIn } : {}),
      });
      if (preview) return preview;
      for (const id of remove) await removeAssetFromCollection(collection.id, id);
      logAudit(
        remove.map((assetId) => ({
          actorUserId: ctx.principal.userId,
          actorEmail: ctx.principal.email,
          action: "collection.remove_assets",
          entityType: "collection" as const,
          entityId: collection.id,
          assetId,
          summary: buildAuditSummary({ action: "collection.remove_assets", actorEmail: ctx.principal.email, count: 1 }),
        })),
      );
      return { data: { status: "removed", removed: remove.length, collection: collection.name } };
    },
  }),

  adminTool("reorder_collection", {
    title: "Reorder a collection",
    description: [
      "Puts a collection's files in a new order (drag to reorder on Collections, Edit). List the file ids in the order you want; files you leave out keep their order after them.",
      ASKS,
      `Side effects: changes the order people see. Reorder again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      collection_id: collectionIdField,
      asset_ids: z.array(z.string().uuid()).min(1).max(500).describe("File ids in the new order."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id);
      const members = await listCollectionAssetIds(collection.id);
      const inside = new Set(members);
      const ordered = unique(args.asset_ids).filter((id) => inside.has(id));
      if (ordered.length === 0) throw new ToolRefusal("None of those files are in the collection.");
      const assets = await loadBulkAssets(ordered.slice(0, PREVIEW_NAMES));
      const preview = await confirmFirst(ctx, "reorder_collection", args as Record<string, unknown>, {
        collection: collection.name,
        new_first_files: ordered.slice(0, PREVIEW_NAMES).map((id, index) => `${index + 1}. ${assets.get(id)?.filename ?? id}`),
        files_in_collection: members.length,
      });
      if (preview) return preview;
      await reorderCollectionAssets(collection.id, ordered);
      auditCollection(ctx, "collection.reorder", collection.id);
      return { data: { status: "reordered", collection: collection.name } };
    },
  }),

  adminTool("change_collection_owner", {
    title: "Change a collection's owner",
    description: [
      "Records someone else as the person who made a collection. Owners' AI apps (Contribute level) can add files to their own collections.",
      ASKS,
      `Side effects: changes who counts as the owner. Change it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: { collection_id: collectionIdField, owner_email: z.string().min(3).max(254), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id, { allowArchived: true });
      const owner = await ownerFor(args.owner_email, ctx);
      if ((collection.created_by_email ?? "").toLowerCase() === owner.email) return noChange(`${owner.email} already owns it.`);
      const preview = await confirmFirst(ctx, "change_collection_owner", args as Record<string, unknown>, {
        collection: collection.name,
        from: collection.created_by_email ?? "Nobody recorded",
        to: owner.email,
      });
      if (preview) return preview;
      const changed = await needsMigration(() => changeCollectionOwner({ id: collection.id, owner, actor: actor(ctx) }), "Collection owners need the 20261015120100_collection_owner.sql migration.");
      if (!changed) throw new ToolRefusal("No collection has that id.");
      return { data: { status: "saved", collection: collection.name, owner: owner.email } };
    },
  }),

  adminTool("archive_collection", {
    title: "Archive or unarchive a collection",
    description: [
      "archived: true hides a collection from Collections and Add to collection, and turns off its live share and gallery links. archived: false shows it again; links that were turned off stay off (make new ones).",
      "The files stay in the library either way.",
      ASKS,
      `Side effects: people with its links can no longer open them. ${RECORDED}`,
    ].join("\n"),
    annotations: OUTSIDE_LINKS,
    input: { collection_id: collectionIdField, archived: z.boolean(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id, { allowArchived: true });
      if (args.archived && collection.archived_at) return noChange("That collection is already archived.");
      if (!args.archived && !collection.archived_at) return noChange("That collection is not archived.");
      const links = args.archived ? await collectionLinkState(collection.id) : null;
      const preview = await confirmFirst(ctx, "archive_collection", args as Record<string, unknown>, {
        collection: collection.name,
        action: args.archived ? "Archive" : "Unarchive",
        files: collection.asset_count,
        ...(links
          ? {
              links_turned_off: links.galleryIds.length + links.shareIds.length,
              ...(collection.featured ? { featured: "It is no longer shown as Featured." } : {}),
              ...(links.uploadLinks > 0 ? { upload_links: `${links.uploadLinks} upload link(s) still add files to it.` } : {}),
            }
          : { note: "Links turned off when it was archived stay off." }),
      });
      if (preview) return preview;
      const done = await needsMigration(() => archiveCollection({ id: collection.id, archived: args.archived, actor: actor(ctx) }));
      if (!done) throw new ToolRefusal("No collection has that id.");
      return {
        data: {
          status: args.archived ? "archived" : "unarchived",
          collection: collectionView(ctx, done.collection),
          ...(args.archived ? { links_turned_off: done.revoked.gallery + done.revoked.share } : {}),
        },
      };
    },
  }),

  adminTool("delete_collection", {
    title: "Delete a collection",
    description: [
      "Deletes a collection for good. Its share and gallery links stop working, and upload links stop adding files to it. The files stay in the library. A collection that holds the files sent for a request cannot be deleted here.",
      ASKS,
      `Side effects: cannot be undone. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...REMOVES, openWorldHint: true },
    input: { collection_id: collectionIdField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const collection = await collectionFor(args.collection_id, { allowArchived: true });
      const links = await collectionLinkState(collection.id);
      const preview = await confirmFirst(ctx, "delete_collection", args as Record<string, unknown>, {
        collection: collection.name,
        files_that_stay_in_the_library: collection.asset_count,
        live_links_that_stop: links.galleryIds.length + links.shareIds.length,
        ...(links.uploadLinks > 0 ? { upload_links_that_stop_adding: links.uploadLinks } : {}),
        ...(collection.featured ? { featured: "It is no longer shown as Featured." } : {}),
        can_undo: false,
      });
      if (preview) return preview;
      const deleted = await needsMigration(() => removeCollection({ id: collection.id, actor: actor(ctx) }));
      if (!deleted) throw new ToolRefusal("No collection has that id.");
      return { data: { status: "deleted", collection: deleted.name } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Core kits
// ---------------------------------------------------------------------------

async function kitFor(id: string): Promise<CoreKitDetail> {
  const kit = await getCoreKitDetail(id);
  if (!kit) throw new ToolRefusal("No Core kit has that id.");
  return kit;
}

function kitError(error: unknown): never {
  if (error instanceof CoreKitError) throw new ToolRefusal(error.message);
  throw error;
}

function auditKit(ctx: ToolContext, action: "core.create" | "core.edit" | "core.delete" | "core.add_file" | "core.remove_file", kitId: string, assetId?: string | null, detail?: string): void {
  logAudit({
    actorUserId: ctx.principal.userId,
    actorEmail: ctx.principal.email,
    action,
    entityType: "core_kit",
    entityId: kitId,
    assetId: assetId ?? null,
    summary: buildAuditSummary({ action, actorEmail: ctx.principal.email, detail: detail ?? null }),
  });
}

function kitView(ctx: ToolContext, kit: { id: string; name: string; description: string | null; tintable: boolean }) {
  return {
    id: kit.id,
    name: kit.name,
    section: coreSectionTitle(coreSectionId(kit.name)),
    description: kit.description,
    tintable: kit.tintable,
    page_url: url(ctx, `/branding/${kit.id}`),
  };
}

const kitFilesField = z
  .array(
    z.object({
      asset_id: z.string().uuid(),
      label: z.string().min(1).max(64).describe("Variant label, like multicolor, black, white, orange, master_svg, or your own."),
    }),
  )
  .min(1)
  .max(60);
const sectionField = z.enum(CORE_SECTION_CHOICES).optional().describe("Corporate, facility, or other. Sections are the name's prefix (Corporate · …).");

/** Filenames and statuses for previews; flags files that are not approved. */
async function kitFilesPreview(ids: readonly string[]) {
  const assets = await loadBulkAssets(unique(ids));
  return ids.slice(0, PREVIEW_NAMES).map((id) => {
    const asset = assets.get(id);
    if (!asset) return { id, problem: "No file has that id." };
    return {
      file: asset.filename,
      status: STATUS_WORDS[asset.status] ?? asset.status,
      ...(asset.status !== "approved" ? { problem: "Only approved files can be added to a Core kit." } : {}),
    };
  });
}

const CORE_TOOLS: readonly AnyToolSpec[] = [
  adminTool("create_core_kit", {
    title: "Create a Branding kit",
    description: [
      "Makes a Branding kit from library files (Kit name in the Branding box on a file page or in Review). Files must be approved, unexpired, with no ended photo release, and not already in another kit. Give each file a variant label. tintable with an SVG master lets people download it in brand colors.",
      ASKS,
      `Side effects: everyone who can open Branding sees the kit. delete_core_kit removes it. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: {
      name: z.string().min(1).max(160),
      section: sectionField,
      description: z.string().max(2000).optional(),
      files: kitFilesField,
      cover_asset_id: z.string().uuid().optional(),
      tintable: z.boolean().optional(),
      master_svg_asset_id: z.string().uuid().optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const name = args.section ? coreKitNameInSection(args.name, args.section) : args.name.trim();
      const parsed = parseCoreKitBody(
        {
          name,
          description: args.description ?? null,
          cover_asset_id: args.cover_asset_id ?? null,
          tintable: args.tintable ?? false,
          master_svg_asset_id: args.master_svg_asset_id ?? null,
          variants: args.files,
        },
        false,
      );
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const input = completeCoreKitInput(parsed.input);
      const preview = await confirmFirst(ctx, "create_core_kit", args as Record<string, unknown>, {
        name: input.name,
        section: coreSectionTitle(coreSectionId(input.name)),
        files: await kitFilesPreview(input.variants.map((variant) => variant.asset_id)),
        tintable: input.tintable,
      });
      if (preview) return preview;
      const kit = await createCoreKit(input).catch(kitError);
      auditKit(ctx, "core.create", kit.id);
      return { data: { status: "created", kit: kitView(ctx, kit) } };
    },
  }),

  adminTool("update_core_kit", {
    title: "Edit a Branding kit",
    description: [
      "Changes a Branding kit's name, section, description, cover, colors (tintable and the SVG master), or its whole file list (Kit settings on the kit's brand page). Leave a field out to keep it. files replaces the list: new files must be approved; files already in the kit may stay.",
      ASKS,
      `Side effects: changes what people download. Edit it again to undo it. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: {
      kit_id: z.string().uuid(),
      name: z.string().min(1).max(160).optional(),
      section: sectionField,
      description: z.string().max(2000).nullable().optional(),
      files: kitFilesField.optional(),
      cover_asset_id: z.string().uuid().nullable().optional(),
      tintable: z.boolean().optional(),
      master_svg_asset_id: z.string().uuid().nullable().optional(),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const kit = await kitFor(args.kit_id);
      const body: Record<string, unknown> = {};
      const baseName = args.name ?? kit.name;
      if (args.name !== undefined || args.section !== undefined) {
        body.name = args.section ? coreKitNameInSection(baseName, args.section) : baseName;
      }
      if (args.description !== undefined) body.description = args.description;
      if (args.cover_asset_id !== undefined) body.cover_asset_id = args.cover_asset_id;
      if (args.tintable !== undefined) body.tintable = args.tintable;
      if (args.master_svg_asset_id !== undefined) body.master_svg_asset_id = args.master_svg_asset_id;
      if (args.files !== undefined) body.variants = args.files;
      if (Object.keys(body).length === 0) throw new ToolRefusal("Send at least one thing to change.");
      const parsed = parseCoreKitBody(body, true);
      if ("error" in parsed) throw new ToolRefusal(parsed.error);
      const changes: string[] = [];
      if (parsed.input.name && parsed.input.name !== kit.name) changes.push(`Name: “${kit.name}” → “${parsed.input.name}”`);
      if (parsed.input.description !== undefined && parsed.input.description !== kit.description) changes.push("Description changed");
      if (parsed.input.cover_asset_id !== undefined && parsed.input.cover_asset_id !== kit.cover_asset_id) changes.push("Cover changed");
      if (parsed.input.tintable !== undefined && parsed.input.tintable !== kit.tintable) {
        changes.push(parsed.input.tintable ? "Brand-color downloads on" : "Brand-color downloads off");
      }
      if (parsed.input.master_svg_asset_id !== undefined && parsed.input.master_svg_asset_id !== kit.master_svg_asset_id) changes.push("SVG master changed");
      const before = new Set(kit.variants.map((variant) => variant.id));
      const after = new Set((parsed.input.variants ?? []).map((variant) => variant.asset_id));
      if (parsed.input.variants) {
        const added = [...after].filter((id) => !before.has(id));
        const removed = kit.variants.filter((variant) => !after.has(variant.id));
        if (added.length > 0) changes.push(`Adds ${added.length} file(s)`);
        if (removed.length > 0) changes.push(`Removes ${removed.length} file(s): ${removed.slice(0, PREVIEW_NAMES).map((variant) => variant.filename).join(", ")}`);
        if (added.length === 0 && removed.length === 0) changes.push("Same files, new labels or order");
      }
      if (changes.length === 0) return noChange("Nothing would change.");
      const newFiles = parsed.input.variants ? [...after].filter((id) => !before.has(id)) : [];
      const preview = await confirmFirst(ctx, "update_core_kit", args as Record<string, unknown>, {
        kit: kit.name,
        changes,
        ...(newFiles.length > 0 ? { new_files: await kitFilesPreview(newFiles) } : {}),
      });
      if (preview) return preview;
      const updated = await updateCoreKit(kit.id, parsed.input).catch(kitError);
      if (!updated) throw new ToolRefusal("No Core kit has that id.");
      auditKit(ctx, "core.edit", kit.id);
      return { data: { status: "saved", kit: kitView(ctx, updated), changes } };
    },
  }),

  adminTool("add_core_kit_file", {
    title: "Add a file to a Branding kit",
    description: [
      "Adds one library file to a Branding kit with a variant label. The file must be approved, unexpired, with no ended photo release, and not in another kit. An SVG labeled master_svg becomes the color master.",
      ASKS,
      `Side effects: people can download it from the kit. remove_core_kit_file undoes it. ${RECORDED}`,
    ].join("\n"),
    annotations: SETS,
    input: {
      kit_id: z.string().uuid(),
      asset_id: z.string().uuid(),
      label: z.string().min(1).max(64),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const kit = await kitFor(args.kit_id);
      const label = sanitizeLabel(args.label);
      if (!label) throw new ToolRefusal("A variant label is required.");
      if (kit.variants.some((variant) => variant.id === args.asset_id)) return noChange("That file is already in this kit.");
      const preview = await confirmFirst(ctx, "add_core_kit_file", args as Record<string, unknown>, {
        kit: kit.name,
        file: (await kitFilesPreview([args.asset_id]))[0],
        label,
      });
      if (preview) return preview;
      await attachVariant(kit.id, args.asset_id, label).catch(kitError);
      auditKit(ctx, "core.add_file", kit.id, args.asset_id);
      return { data: { status: "added", kit: kit.name, label } };
    },
  }),

  adminTool("remove_core_kit_file", {
    title: "Remove a file from a Branding kit",
    description: [
      "Takes one file out of a Branding kit. A kit keeps at least one file (delete the kit instead). The file stays in the library.",
      ASKS,
      `Side effects: people can no longer download it from the kit. add_core_kit_file puts it back. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { kit_id: z.string().uuid(), asset_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const kit = await kitFor(args.kit_id);
      const variant = kit.variants.find((item) => item.id === args.asset_id);
      if (!variant) return noChange("That file is not in this kit.");
      if (kit.variants.length <= 1) throw new ToolRefusal("A kit needs at least one file. Use delete_core_kit to remove the whole kit.");
      const preview = await confirmFirst(ctx, "remove_core_kit_file", args as Record<string, unknown>, {
        kit: kit.name,
        file: variant.filename,
        label: variant.label,
        ...(kit.master_svg_asset_id === variant.id ? { warning: "It is the kit's SVG color master; another SVG takes over if there is one." } : {}),
      });
      if (preview) return preview;
      await removeVariant(kit.id, variant.id).catch(kitError);
      auditKit(ctx, "core.remove_file", kit.id, variant.id);
      return { data: { status: "removed", kit: kit.name, file: variant.filename } };
    },
  }),

  adminTool("delete_core_kit", {
    title: "Delete a Branding kit",
    description: [
      "Deletes a Branding kit for good. Its files stay: files from the Branding logo import stay out of the Library; other approved files show in the Library again as normal files.",
      ASKS,
      `Side effects: cannot be undone. ${RECORDED}`,
    ].join("\n"),
    annotations: REMOVES,
    input: { kit_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const kit = await kitFor(args.kit_id);
      const imported = kit.variants.filter((variant) => variant.uploaded_by === "core-folder-import").length;
      const preview = await confirmFirst(ctx, "delete_core_kit", args as Record<string, unknown>, {
        kit: kit.name,
        section: coreSectionTitle(coreSectionId(kit.name)),
        files: kit.variants.length,
        effects: [
          "The kit and its download page are removed.",
          ...(imported > 0 ? [`${imported} file(s) from the Core folder import stay hidden from the Library.`] : []),
          ...(kit.variants.length - imported > 0 ? [`${kit.variants.length - imported} other file(s) show in the Library again if approved.`] : []),
        ],
        can_undo: false,
      });
      if (preview) return preview;
      const deleted = await needsMigration(() => deleteCoreKit(kit.id), "Deleting Core kits needs the 20261016120000_ai_admin_tools.sql migration.");
      if (!deleted) throw new ToolRefusal("No Core kit has that id.");
      auditKit(ctx, "core.delete", kit.id, null, coreKitDisplayName(deleted.name).slice(0, 80));
      return { data: { status: "deleted", kit: deleted.name, files_kept: deleted.files } };
    },
  }),

  adminTool("import_core_kits", {
    title: "Import Branding kits from Dropbox",
    description: [
      "Copies logos from a Dropbox folder (and its subfolders) into Branding kits, the same way Admin → Import branding logos does: kit names and variants come from the folder layout, files already imported are skipped, and files already in the library are added to their kit. Uses ALMDAM's server Dropbox connection.",
      `The first call lists the folder and shows the plan (up to ${CORE_IMPORT_PATH_CAP} files). After you confirm, it runs in the background and returns a job_id right away: follow it with get_core_import_status. Run it again later to pick up new or changed files.`,
      ASKS,
      `Side effects: adds Branding files and kits. Imported files stay until someone removes them. ${RECORDED}`,
    ].join("\n"),
    annotations: { ...WRITE, idempotentHint: true, openWorldHint: true },
    input: {
      folder: z.string().min(1).max(1024).describe("Dropbox folder path, like /Brand/Core Logos."),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const folder = args.folder.trim();
      if (folder.includes("..")) throw new ToolRefusal("That folder path is not valid.");
      let plan;
      try {
        plan = await planCoreImportFromDropbox(folder);
      } catch (error) {
        throw new ToolRefusal(error instanceof Error && error.message ? error.message : "Could not list that Dropbox folder.");
      }
      if (plan.files.length === 0) throw new ToolRefusal(`No logo files were found to import in that folder (${plan.skipped} skipped).`);
      const preview = await confirmFirst(ctx, "import_core_kits", args as Record<string, unknown>, {
        folder,
        kits: plan.kitCount,
        files: plan.files.length,
        skipped: plan.skipped,
        kit_names: plan.kitNames.slice(0, PREVIEW_NAMES),
        ...(plan.truncated ? { note: `The folder has more files than one import takes (${CORE_IMPORT_PATH_CAP}). Import subfolders separately.` } : {}),
        how_it_runs: "In the background. Files already imported are skipped. Follow it with get_core_import_status.",
      });
      if (preview) return preview;
      const job = await needsMigration(
        () => createCoreImportJob({ connectionId: ctx.principal.connectionId, userId: ctx.principal.userId, email: ctx.principal.email, plan }),
        "Core imports from AI apps need the 20261016120000_ai_admin_tools.sql migration.",
      );
      after(() => runCoreImportJob(job.id).catch(() => undefined));
      return {
        data: {
          status: "started",
          job_id: job.id,
          files: job.total,
          next: "Call get_core_import_status with this job_id every minute or so until it is done.",
        },
      };
    },
  }),

  adminTool("get_core_import_status", {
    title: "Check a Branding import",
    description: [
      "Progress of a Branding import started with import_core_kits: files done of total, how many were added, added to a kit, already in a kit, or failed, and the first failures. Without job_id, lists the latest imports. Checking also restarts an import that stalled.",
      `Side effects: may restart a stalled import. ${RECORDED}`,
    ].join("\n"),
    // Reads, but may resume a stalled import, so it is not marked read-only.
    annotations: SETS,
    input: { job_id: z.string().uuid().optional() },
    run: async (args, ctx) => {
      const view = (job: AiJobRow) => {
        const progress = readCoreImportProgress(job.progress);
        return {
          job_id: job.id,
          status: job.status,
          done: job.next_index,
          total: job.total,
          added: progress.uploaded,
          added_to_a_kit: progress.attached,
          already_in_a_kit: progress.duplicate,
          failed: progress.failed,
          ...(progress.failures.length > 0 ? { failures: progress.failures } : {}),
          ...(job.error ? { [job.status === "failed" ? "error" : "last_problem"]: job.error } : {}),
          started_by: job.user_email,
          started_at: job.created_at,
          ...(job.finished_at ? { finished_at: job.finished_at } : {}),
        };
      };
      if (!args.job_id) {
        const jobs = await needsMigration(() => listRecentAiJobs(10), "Core imports from AI apps need the 20261016120000_ai_admin_tools.sql migration.");
        return { data: { imports: jobs.filter((job) => job.kind === "core_import").map(view), core_page: url(ctx, "/branding") } };
      }
      const job = await needsMigration(() => getAiJob(args.job_id ?? ""), "Core imports from AI apps need the 20261016120000_ai_admin_tools.sql migration.");
      if (!job || job.kind !== "core_import") throw new ToolRefusal("No Core import has that job id.");
      const stalled = coreImportStalled(job, Date.now());
      if (stalled) after(() => runCoreImportJob(job.id).catch(() => undefined));
      return { data: { ...view(job), ...(stalled ? { resumed: true } : {}), core_page: url(ctx, "/branding") } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Files: archive, delete, Undo
// ---------------------------------------------------------------------------

const UNDO_WORDS: Record<string, string> = {
  "bulk.add_tags": "tags that were added",
  "bulk.remove_tags": "tags that were removed",
  "bulk.archive": "files that were archived",
  "bulk.add_to_collection": "files that were added to a collection",
};

const FILE_TOOLS: readonly AnyToolSpec[] = [
  adminTool("archive_assets", {
    title: "Archive files",
    description: [
      `Takes files (up to ${MAX_FILES}) out of the library, downloads, share links, and collection galleries, like Archive in the Library's bulk bar. Their approval and restriction are cleared. Approvers can still open them.`,
      ASKS,
      `Side effects: returns an undo_id; undo_bulk_change brings them back within 15 minutes. ${RECORDED}`,
    ].join("\n"),
    annotations: REPLACES,
    input: { asset_ids: assetIdsField, confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const ids = unique(args.asset_ids);
      const assets = await loadBulkAssets(ids);
      const ready = ids.filter((id) => assets.get(id) && assets.get(id)?.status !== "archived");
      const leftOut = ids
        .filter((id) => !ready.includes(id))
        .map((id) => ({ id, ...(assets.get(id) ? { filename: assets.get(id)?.filename, reason: "Already archived." } : { reason: "No file has that id." }) }));
      if (ready.length === 0) throw new ToolRefusal("None of those files can be archived.");
      const preview = await confirmFirst(ctx, "archive_assets", args as Record<string, unknown>, {
        files: ready.length,
        file_names: ready.slice(0, PREVIEW_NAMES).map((id) => {
          const asset = assets.get(id);
          return `${asset?.filename} (${STATUS_WORDS[asset?.status ?? ""] ?? asset?.status})`;
        }),
        ...(leftOut.length > 0 ? { left_out: leftOut } : {}),
        effects: "They leave the library, downloads, and share links. Undo works for 15 minutes.",
      });
      if (preview) return preview;
      const result = await bulkArchive(ready, bulkActor(ctx));
      return {
        data: {
          archived: result.ok.length,
          failed: [...leftOut, ...result.failed],
          ...(result.batch_id ? { undo_id: result.batch_id, undo_until: new Date(Date.now() + UNDO_WINDOW_MS).toISOString() } : {}),
        },
      };
    },
  }),

  adminTool("delete_assets", {
    title: "Delete files",
    description: [
      `Deletes every stored copy of files (up to ${DELETE_MAX_FILES}) for good: the originals in Cloudflare R2 (with every preview, size, and watermarked copy ALMDAM made from them) or Supabase Storage, for every version, the same copies the rejected-file cleanup removes. A file that is not rejected is archived first. The library record, its history, photo-release links, and content fingerprint stay, so the same file uploaded again is flagged as a duplicate.`,
      "Left alone: a rejected file an approver chose to keep (stop keeping it first with keep_rejected_file), Branding kit files (remove them from the kit first), and files already deleted.",
      ASKS,
      `Side effects: cannot be undone. ${RECORDED}`,
    ].join("\n"),
    annotations: REMOVES,
    input: {
      asset_ids: z.array(z.string().uuid()).min(1).max(DELETE_MAX_FILES).describe(`File ids, up to ${DELETE_MAX_FILES}.`),
      confirm_token: confirmTokenField,
    },
    run: async (args, ctx) => {
      const ids = unique(args.asset_ids);
      const candidates = await loadDeleteCandidates(ids);
      const ready: { id: string; filename: string; status: string; becomes: string; copies: string[]; versions: number }[] = [];
      const leftOut: { id: string; filename?: string; reason: string }[] = [];
      for (const id of ids) {
        const info = candidates.get(id);
        if (!info) {
          leftOut.push({ id, reason: "No file has that id." });
          continue;
        }
        const plan = planAssetDelete(info);
        if (!plan.ok) leftOut.push({ id, filename: info.filename, reason: plan.reason });
        else {
          ready.push({
            id,
            filename: info.filename,
            status: STATUS_WORDS[info.status] ?? info.status,
            becomes: plan.nextStatus === "archived" ? "Archived, with no stored copies" : "Rejected, with no stored copies",
            copies: purgeTargetSummary(plan.targets),
            versions: info.versions,
          });
        }
      }
      if (ready.length === 0) {
        throw new ToolRefusal(`Nothing can be deleted. ${leftOut.map((row) => `${row.filename ?? row.id}: ${row.reason}`).join(" ")}`);
      }
      const preview = await confirmFirst(ctx, "delete_assets", args as Record<string, unknown>, {
        files: ready.length,
        details: ready.slice(0, PREVIEW_NAMES).map((row) => ({
          file: row.filename,
          status: row.status,
          becomes: row.becomes,
          stored_copies_deleted: row.copies,
          ...(row.versions > 0 ? { older_versions: row.versions } : {}),
        })),
        ...(leftOut.length > 0 ? { left_out: leftOut } : {}),
        stays: "The library record, its Activity, photo-release links, and its content fingerprint.",
        can_undo: false,
      });
      if (preview) return preview;
      const deleted: { id: string; filename: string; status: string }[] = [];
      const failed = [...leftOut];
      for (const row of ready) {
        const outcome = await deleteAssetStoredCopies(row.id, actor(ctx));
        if (outcome.ok) deleted.push({ id: row.id, filename: row.filename, status: STATUS_WORDS[outcome.status] ?? outcome.status });
        else failed.push({ id: row.id, filename: row.filename, reason: outcome.reason });
      }
      return {
        assetId: ready.length === 1 ? ready[0].id : null,
        data: { deleted: deleted.length, files: deleted, ...(failed.length > 0 ? { not_deleted: failed } : {}) },
      };
    },
  }),

  adminTool("undo_bulk_change", {
    title: "Undo a bulk change",
    description: [
      "Reverses a bulk change made in the last 15 minutes, by anyone: archiving files, adding or removing tags, or adding files to a collection (Undo on the bulk toast). Give the undo_id a tool returned, or a batch id from the Activity log.",
      ASKS,
      `Side effects: reverses that change for every file in it that has not changed since. ${RECORDED}`,
    ].join("\n"),
    annotations: WRITE,
    input: { undo_id: z.string().uuid(), confirm_token: confirmTokenField },
    run: async (args, ctx) => {
      const { rows } = await db().query<{ action: string; files: number; actor_email: string | null; occurred_at: string; undone: boolean }>(
        `select min(action) as action, count(*)::int as files, min(actor_email) as actor_email,
                min(occurred_at)::text as occurred_at,
                exists (select 1 from asset_library.audit_log u where u.action = 'bulk.undo' and u.after->>'undoes_batch' = $1) as undone
           from asset_library.audit_log
          where batch_id = $1::uuid and action = any($2::text[])`,
        [args.undo_id, [...UNDOABLE_ACTIONS]],
      );
      const batch = rows[0];
      if (!batch || !batch.action || batch.files === 0) throw new ToolRefusal("That change was not found, or it cannot be undone.");
      if (batch.undone) throw new ToolRefusal("That change was already undone.");
      const age = Date.now() - new Date(batch.occurred_at).getTime();
      if (age > UNDO_WINDOW_MS) throw new ToolRefusal("Undo is only available for 15 minutes.");
      const preview = await confirmFirst(ctx, "undo_bulk_change", args as Record<string, unknown>, {
        reverses: UNDO_WORDS[batch.action] ?? batch.action,
        files: batch.files,
        made_by: batch.actor_email,
        made_at: batch.occurred_at,
      });
      if (preview) return preview;
      const outcome = await undoBulkBatch({
        batchId: args.undo_id,
        requesterEmail: ctx.principal.email,
        requesterId: ctx.principal.userId,
        requesterIsAdmin: true,
      });
      if (outcome.status !== 200) throw new ToolRefusal(outcome.error ?? "That change could not be undone.");
      return { data: { status: "undone", files: outcome.result.ok.length, ...(outcome.result.failed.length > 0 ? { not_undone: outcome.result.failed } : {}) } };
    },
  }),
];

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

const rangeField = z.enum(ANALYTICS_RANGES).optional().describe('"30" or "90" days, or "all". Default 30.');
const inactiveField = z
  .enum(INACTIVE_WINDOWS.map(String) as [string, ...string[]])
  .optional()
  .describe("People who have not signed in for this many days (30, 60, or 90). Default 30.");
const staleField = z.enum(["oldest", "newest"]).optional().describe("Sort for files nobody downloaded in 180 days.");

const ANALYTICS_TOOLS: readonly AnyToolSpec[] = [
  adminTool("get_analytics", {
    title: "Read analytics",
    description: [
      "The Analytics page's numbers: downloads, active people, and searches (with the period before), downloads by day or week, top downloads, files never downloaded, stale files, facilities, Branding kits, top and zero-result searches, inactive people, downloads by person, share-link downloads, and download sizes. Same ranges as the page.",
      "For a full list, use export_analytics; never paste long lists into the chat.",
      READS,
    ].join("\n"),
    annotations: READ_ONLY,
    input: { range: rangeField, inactive: inactiveField, stale: staleField },
    run: async (args, ctx) => {
      const query = parseAnalyticsQuery({ range: args.range, inactive: args.inactive, stale: args.stale });
      const snapshot = await loadAnalytics(query);
      if ("unavailable" in snapshot) throw new ToolRefusal("Analytics is not in the database yet.");
      const file = (row: { id: string; title: string }) => ({ id: row.id, title: row.title, page_url: url(ctx, `/assets/${row.id}`) });
      return {
        data: {
          range: query.range === "all" ? "All time" : `Last ${query.range} days`,
          headline: {
            downloads: snapshot.headline.downloads,
            active_people: snapshot.headline.activePeople,
            searches: snapshot.headline.searches,
            searches_with_no_results: snapshot.headline.zeroSearches,
          },
          downloads_over_time: snapshot.series,
          top_downloads: snapshot.topDownloads.map((row) => ({ ...file(row), downloads: row.downloads, last_download: row.lastDownload })),
          never_downloaded: snapshot.neverDownloaded.map((row) => ({ ...file(row), approved_at: row.approvedAt, age_days: row.ageDays })),
          stale_files: snapshot.staleAssets.map((row) => ({ ...file(row), last_download: row.lastDownload, age_days: row.ageDays })),
          facilities: snapshot.facilities.map((row) => ({ facility: row.name, downloads: row.downloads, approved_files: row.approvedCount })),
          core_kits: snapshot.coreKits.map((row) => ({ kit: row.name, downloads: row.downloads })),
          top_searches: snapshot.topSearches,
          searches_with_no_results: snapshot.zeroSearches,
          inactive_people: snapshot.inactiveUsers,
          active_people: snapshot.activeUserCount,
          downloads_by_person: snapshot.downloadsByUser,
          share_link_downloads: snapshot.shareDownloads,
          download_sizes: snapshot.presetUsage,
          page_url: url(ctx, `/analytics?range=${query.range}`),
        },
      };
    },
  }),

  adminTool("export_analytics", {
    title: "Export an analytics report",
    description: [
      `A link to download one Analytics report as CSV (${ANALYTICS_REPORTS.join(", ")}), the same file as Export on the Analytics page. The link works for 10 minutes and checks again that the person is an admin with Analytics on. The rows never go through the chat.`,
      "Counts toward 500 download links a day per connection. Do not post the link anywhere public.",
      `Side effects: none until the link is opened. ${RECORDED}`,
    ].join("\n"),
    annotations: READ_ONLY,
    extraBucket: "download_link",
    input: { report: z.enum(ANALYTICS_REPORTS), range: rangeField, inactive: inactiveField, stale: staleField },
    run: async (args, ctx) => {
      const key = downloadTicketKey(process.env.CRON_SECRET);
      if (!key) throw new ToolRefusal("Download links for AI apps are not set up on this server yet. Ask an admin.");
      const query = parseAnalyticsQuery({ range: args.range, inactive: args.inactive, stale: args.stale });
      const e = ticketExpiry();
      const ticket = signDownloadTicket(
        { v: 1, k: "analytics", c: ctx.principal.connectionId, a: args.report, range: query.range, inactive: String(query.inactive), stale: query.stale, e },
        key,
      );
      return {
        data: {
          url: url(ctx, `/api/mcp/download/${ticket}`),
          expires_at: new Date(e * 1000).toISOString(),
          report: args.report,
          range: query.range,
          note: "Open this link in a browser to download the CSV. It works for 10 minutes and is tied to your account.",
        },
      };
    },
  }),
];

export const ADMIN_TOOLS: readonly AnyToolSpec[] = [
  ...PEOPLE_TOOLS,
  ...ROLE_TOOLS,
  ...SETTINGS_TOOLS,
  ...COLLECTION_TOOLS,
  ...CORE_TOOLS,
  ...FILE_TOOLS,
  ...ANALYTICS_TOOLS,
  // Phase 5: AI usage and tool switches, download sizes, maintenance.
  ...ADMIN_OPS_TOOLS,
];

/** Collections an admin archived, for list_collections. */
export async function archivedCollectionsFor(ctx: ToolContext) {
  return (await listArchivedCollections()).map((collection) => collectionView(ctx, collection));
}
