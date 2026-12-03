/**
 * Pure rules for the AI connector's Admin tools (phase 4). No database, cookies, or network.
 *
 * - People: the same last-admin and Guest rules as Settings → Users, plus one rule only AI apps
 *   have: an AI app never changes the role, active state, or AI limit of the person who connected
 *   it (no self-promotion, no self-lockout).
 * - Limits: the same choices Settings → Integrations offers (`limitChoicesForRole`).
 * - Settings: which keys an AI app may change, how values are read, and what changes. Secrets
 *   (webhooks, API keys, tokens) are never settings an AI can read or write: they only show as
 *   "set" or "not set".
 * - Deleting files: the same stored-copy targets the rejected-file cleanup deletes, with the same
 *   Keep rule, and Core kit files left alone.
 */

import {
  LAST_ADMIN_ERROR,
  isAppRole,
  isBootstrapEmail,
  lastAdminChangeBlocked,
  rolesForAssignment,
  type AppRole,
} from "./auth-rules";
import {
  AI_LEVEL_LABEL,
  AI_LIMIT_ROLES,
  isAiLevelLimit,
  limitChoicesForRole,
  roleCeiling,
  type AiLevelLimit,
  limitChoicesForPerson,
  personCeiling,
} from "./ai-levels";
import type { Capability } from "./access-grant-rules";
import { isModelId, isAiSettingKey } from "./ai-settings";
import { isFeatureFlagKey, type FeatureFlagKey, type FeatureFlags } from "./feature-flags";
import { collectPurgeTargets, parsePurgedAt, type PurgeFileRef, type PurgeTarget } from "./rejected-purge";
import { SETTINGS, SETTINGS_SECTIONS, settingById, type SettingEntry } from "./settings-registry";

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export const ROLE_WORDS: Record<AppRole, string> = {
  guest: "Guest",
  viewer: "Viewer",
  contributor: "Contributor",
  approver: "Approver",
  admin: "Admin",
};

/** What each role can do, in one line, for previews and list_role_limits. */
export const ROLE_CAN: Record<AppRole, string> = {
  guest: "Browse the Library with watermarked previews. No downloads.",
  viewer: "Browse and download approved files and Core kits.",
  contributor: "Also upload files, import from Dropbox, and tag files.",
  approver: "Also review files, manage links, collections, and photo releases.",
  admin: "Also change settings, people, and roles.",
};

export const SELF_CHANGE_MESSAGE =
  "An AI app cannot change the role, sign-in, or AI limit of the person who connected it. Make that change yourself in ALMDAM, Settings, Users & access.";

/** Refusal when an AI app would change the person it acts for. */
export function selfChangeRefusal(callerUserId: string, targetUserId: string | null | undefined): string | null {
  if (!targetUserId) return null;
  return callerUserId.trim().toLowerCase() === targetUserId.trim().toLowerCase() ? SELF_CHANGE_MESSAGE : null;
}

export type UserState = { id: string; email: string; role: AppRole; active: boolean };

export type UserChange =
  | { ok: false; reason: string }
  | { ok: true; unchanged: boolean; next: { role: AppRole; active: boolean }; changes: string[]; effects: string[] };

/**
 * One role or sign-in change for one person, checked the way Settings → Users checks it, plus
 * the self-change rule. `activeAdminCount` is the count right now (the save re-checks it inside a
 * transaction, as the Settings action does).
 */
export function planUserChange(input: {
  callerUserId: string;
  target: UserState;
  role?: AppRole;
  active?: boolean;
  activeAdminCount: number;
  guestEnabled: boolean;
  bootstrapEmails: readonly string[];
}): UserChange {
  const self = selfChangeRefusal(input.callerUserId, input.target.id);
  if (self) return { ok: false, reason: self };
  const next = { role: input.role ?? input.target.role, active: input.active ?? input.target.active };
  if (!rolesForAssignment({ guestEnabled: input.guestEnabled, current: input.target.role }).includes(next.role)) {
    return { ok: false, reason: "The Guest role is turned off." };
  }
  if (
    lastAdminChangeBlocked({
      target: { role: input.target.role, active: input.target.active },
      next,
      activeAdminCount: input.activeAdminCount,
    })
  ) {
    return { ok: false, reason: LAST_ADMIN_ERROR };
  }
  const changes: string[] = [];
  const effects: string[] = [];
  if (next.role !== input.target.role) {
    changes.push(`Role: ${ROLE_WORDS[input.target.role]} → ${ROLE_WORDS[next.role]}`);
    effects.push(`As ${ROLE_WORDS[next.role]}: ${ROLE_CAN[next.role]}`);
    if (roleCeiling(next.role) !== roleCeiling(input.target.role)) {
      effects.push(`Their AI apps can now do at most: ${AI_LEVEL_LABEL[roleCeiling(next.role)]}.`);
    }
    if (input.target.role === "admin" && next.role !== "admin" && isBootstrapEmail(input.target.email, input.bootstrapEmails)) {
      effects.push("This email is a bootstrap admin (BOOTSTRAP_ADMIN_EMAILS), so they become Admin again the next time they sign in.");
    }
  }
  if (next.active !== input.target.active) {
    changes.push(next.active ? "Sign-in: turned back on" : "Sign-in: turned off (deactivated)");
    effects.push(
      next.active
        ? `They can sign in again as ${ROLE_WORDS[next.role]}. AI apps they connected before work again if those connections were not disconnected.`
        : "They are signed out of ALMDAM on their next request and cannot sign in. Every AI app and personal key they connected stops working at once. Their files, collections, and Activity stay.",
    );
  }
  return { ok: true, unchanged: changes.length === 0, next, changes, effects };
}

/** Roles an admin may pick on an invite. Same list Settings → Users offers. */
export function inviteRoleRefusal(role: AppRole, guestEnabled: boolean): string | null {
  return rolesForAssignment({ guestEnabled }).includes(role) ? null : "The Guest role is turned off.";
}

// ---------------------------------------------------------------------------
// AI limits
// ---------------------------------------------------------------------------

/** "role" means "follow the role's limit" (clears a person's override). */
export type PersonLimitChoice = AiLevelLimit | "role";

export function parsePersonLimit(raw: unknown): PersonLimitChoice | null {
  if (raw === "role") return "role";
  return isAiLevelLimit(raw) ? raw : null;
}

/**
 * A person's AI limit as Settings → Integrations saves it, checked against what they can do at all
 * (their role, raised by capabilities an access grant gave them). The UI caps the effective limit
 * there; an AI app may not even ask for more.
 */
export function personLimitRefusal(input: {
  callerUserId: string;
  targetUserId: string;
  role: AppRole;
  choice: PersonLimitChoice;
  capabilities?: readonly Capability[];
}): string | null {
  const self = selfChangeRefusal(input.callerUserId, input.targetUserId);
  if (self) return self;
  if (input.choice === "role") return null;
  if (input.role === "guest" && input.choice !== "none") return "Guests can never connect an AI app.";
  if (!limitChoicesForPerson(input.role, input.capabilities).includes(input.choice)) {
    return `That is more than this ${ROLE_WORDS[input.role]} can do. The most is ${AI_LEVEL_LABEL[personCeiling(input.role, input.capabilities)]}.`;
  }
  return null;
}

export const OWN_ROLE_LIMIT_MESSAGE =
  "An AI app cannot change the AI limit for the role of the person who connected it, because that changes what this connection may do. Change it yourself in ALMDAM, Settings, Integrations.";

/** A role's limit, with the same choices as Settings → Integrations, never the caller's own role. */
export function roleLimitRefusal(input: { callerRole: AppRole; role: string; limit: unknown }): string | null {
  if (!(AI_LIMIT_ROLES as readonly string[]).includes(input.role)) {
    return `Pick one of: ${AI_LIMIT_ROLES.join(", ")}. Guests can never connect an AI app.`;
  }
  const role = input.role as (typeof AI_LIMIT_ROLES)[number];
  if (role === input.callerRole) return OWN_ROLE_LIMIT_MESSAGE;
  if (!isAiLevelLimit(input.limit) || !limitChoicesForRole(role).includes(input.limit)) {
    return `That limit is not available for ${ROLE_WORDS[role]}s. Choose from: ${limitChoicesForRole(role).join(", ")}.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/**
 * Secrets live in Vercel environment variables, never in ALMDAM settings. An AI app only ever
 * sees whether each one is set. Values are never read into a response.
 */
export const SECRET_ENV: readonly { name: string; env: readonly string[]; what: string }[] = [
  { name: "Slack webhook", env: ["SLACK_WEBHOOK_URL"], what: "Lets ALMDAM post alerts to Slack." },
  { name: "Cloudflare R2 keys", env: ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_BUCKET"], what: "Stores big originals." },
  { name: "Cloudinary API secret", env: ["CLOUDINARY_API_SECRET"], what: "Not used since Cloudinary was retired (Nov 2026)." },
  { name: "Dropbox server token", env: ["DROPBOX_ACCESS_TOKEN"], what: "Imports from Dropbox paths without a browser sign-in." },
  { name: "Cron secret", env: ["CRON_SECRET"], what: "Protects the nightly jobs and signs AI download links." },
  { name: "Supabase service key", env: ["SUPABASE_SERVICE_ROLE_KEY"], what: "Reads and writes signed photo-release forms." },
  { name: "AI Gateway key", env: ["AI_GATEWAY_API_KEY"], what: "Optional. Production uses Vercel's own sign-in instead." },
  { name: "Bootstrap admin emails", env: ["BOOTSTRAP_ADMIN_EMAILS"], what: "Emails that always become Admin when they sign in." },
];

export type SecretStatus = { name: string; status: "set" | "not set"; what: string };

/** "set" only when every variable behind it has a value. Never returns a value. */
export function secretStatuses(env: Readonly<Record<string, string | undefined>>): SecretStatus[] {
  return SECRET_ENV.map((row) => ({
    name: row.name,
    status: row.env.every((key) => Boolean(env[key]?.trim())) ? "set" : "not set",
    what: row.what,
  }));
}

export const SECRETS_MESSAGE =
  "Secrets and keys cannot be read or changed by an AI app. They are set in Vercel, not in ALMDAM. list_settings shows only whether each one is set.";

/** Names that look like a key, token, or password. Never read or written through an AI app. */
export function looksSecret(key: string): boolean {
  return /secret|token|password|api[_-]?key|webhook|credential|private/i.test(key);
}

export type SettingKind = "flag" | "expiry_bypass_role" | "ai_boolean" | "ai_model";

export type WritableSetting = { ok: true; kind: SettingKind; entry: SettingEntry } | { ok: false; reason: string };

/** Which settings update_setting may change, and how. Same set Settings shows to admins. */
export function writableSetting(key: string): WritableSetting {
  const id = key.trim();
  if (/^ai_max_level_/.test(id)) {
    return { ok: false, reason: "Use set_ai_role_limit to change the most an AI app may do for a role." };
  }
  // The registry holds no secrets (a switch like "Require password" is a setting, not a secret).
  // Anything else that looks like a key or token is refused with the same words every time.
  const entry = settingById(id);
  if (!id || (!entry && looksSecret(id)) || SECRET_ENV.some((row) => row.env.includes(id.toUpperCase()))) {
    return { ok: false, reason: SECRETS_MESSAGE };
  }
  if (!entry || entry.hidden) return { ok: false, reason: "No setting has that key. Call list_settings to see them." };
  if (entry.readOnly) return { ok: false, reason: `${entry.label} cannot be changed yet.` };
  if (entry.kind === "flag" && isFeatureFlagKey(entry.id)) return { ok: true, kind: "flag", entry };
  if (entry.id === "asset_expiry_bypass_role") return { ok: true, kind: "expiry_bypass_role", entry };
  if (isAiSettingKey(entry.id)) {
    return { ok: true, kind: entry.kind === "boolean" ? "ai_boolean" : "ai_model", entry };
  }
  if (entry.kind === "panel") {
    return { ok: false, reason: `${entry.label} is a list, not one setting. ${PANEL_TOOLS[entry.id] ?? "Change it in ALMDAM."}` };
  }
  return { ok: false, reason: `${entry.label} is not something you switch. ${entry.href ? `It is a page: ${entry.href}.` : ""}`.trim() };
}

/** Where each Settings panel's contents can be changed by an AI app, if anywhere. */
export const PANEL_TOOLS: Record<string, string> = {
  users: "Use list_users, change_user_role, deactivate_user, and reactivate_user.",
  "allowed-domains": "Use add_sign_in_domain and remove_sign_in_domain.",
  invites: "Use invite_user and cancel_invite.",
  "ai-connector-access": "Use list_role_limits, set_ai_role_limit, and set_person_ai_limit.",
  "download-presets": "Change download sizes in ALMDAM, Settings, Library.",
  "ai-search": "Use update_setting with ai_require_zdr, ai_skip_core_variants, ai_vision_model, or ai_embedding_model.",
  "all-features": "Use list_settings and update_setting.",
};

export type SettingValue = boolean | string;

/** The value to save, or why not. Booleans accept true/false and "on"/"off". */
export function parseSettingValue(kind: SettingKind, raw: unknown): { ok: true; value: SettingValue } | { ok: false; reason: string } {
  if (kind === "flag" || kind === "ai_boolean") {
    if (raw === true || raw === "on" || raw === "true") return { ok: true, value: true };
    if (raw === false || raw === "off" || raw === "false") return { ok: true, value: false };
    return { ok: false, reason: "This setting is on or off: send true or false." };
  }
  if (kind === "expiry_bypass_role") {
    const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (isAppRole(value) && value !== "guest") return { ok: true, value };
    return { ok: false, reason: "Pick viewer, contributor, approver, or admin." };
  }
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!isModelId(value)) return { ok: false, reason: "Model ids look like provider/model, for example anthropic/claude-haiku-5.5." };
  return { ok: true, value };
}

/** A child switch cannot change while its parent switch is off (Settings shows it locked). */
export function parentFlagOff(entry: SettingEntry, flags: FeatureFlags): SettingEntry | null {
  if (!entry.parent) return null;
  const parent = settingById(entry.parent);
  if (!parent || parent.kind !== "flag" || !isFeatureFlagKey(parent.id)) return null;
  return flags[parent.id as FeatureFlagKey] ? null : parent;
}

export const AI_CONNECTOR_OFF_WARNING =
  "This turns off AI apps for everyone. Every AI connection and personal key stops working at once, including this one: this AI app cannot turn it back on. An admin must switch it on again in ALMDAM, Settings, Integrations.";

/** Plain words for a value. */
export function settingValueWords(kind: SettingKind, value: SettingValue): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (kind === "expiry_bypass_role") return isAppRole(value) ? ROLE_WORDS[value] : value;
  return value;
}

/** What a change does, in plain words, for the preview. */
export function settingChangeEffects(entry: SettingEntry, kind: SettingKind, next: SettingValue): string[] {
  const out: string[] = [];
  if (entry.id === "ai_connector_enabled" && next === false) out.push(AI_CONNECTOR_OFF_WARNING);
  if (typeof next === "boolean") {
    if (next) out.push(entry.description);
    else if (entry.offNote) out.push(`While off: ${entry.offNote}`);
    const children = SETTINGS.filter((child) => child.parent === entry.id && child.kind === "flag" && !child.hidden);
    if (!next && children.length > 0) {
      out.push(`These switches under it stop applying and are locked until it is on again: ${children.map((child) => child.label).join(", ")}.`);
    }
  } else if (kind === "expiry_bypass_role" && isAppRole(next)) {
    out.push(`${ROLE_WORDS[next]}s and higher can still download expired files and add them to collections. Lower roles cannot.`);
  } else if (kind === "ai_model") {
    out.push("New AI readings and smart-search updates use this model. Files read before keep their old reading.");
  }
  out.push("You can change it back the same way.");
  return out;
}

export type SettingRow = {
  key: string;
  label: string;
  description: string;
  value: string;
  default?: string;
  off_note?: string;
  depends_on?: string;
  locked_because?: string;
  changeable_by_ai: boolean;
};

export type SettingGroup = { section: string; path: string; settings: SettingRow[]; panels: { name: string; how: string }[] };

/**
 * Every setting an admin sees, grouped like Settings, with plain labels and current values.
 * `values` holds every non-flag value by key. Status rows and secrets are not settings and are
 * left out here; see `secretStatuses`.
 */
export function settingsCatalog(input: {
  flags: FeatureFlags;
  values: Readonly<Record<string, string | boolean>>;
  defaults: Readonly<Record<string, string | boolean>>;
}): SettingGroup[] {
  return SETTINGS_SECTIONS.map((section) => {
    const entries = SETTINGS.filter((entry) => entry.section === section.id && !entry.hidden);
    const settings: SettingRow[] = [];
    const panels: { name: string; how: string }[] = [];
    for (const entry of entries) {
      if (entry.kind === "panel") {
        panels.push({ name: entry.label, how: PANEL_TOOLS[entry.id] ?? "Change it in ALMDAM." });
        continue;
      }
      if (entry.kind !== "flag" && entry.kind !== "boolean" && entry.kind !== "string") continue;
      const writable = writableSetting(entry.id);
      const kind: SettingKind | null = writable.ok ? writable.kind : null;
      const raw = entry.kind === "flag" && isFeatureFlagKey(entry.id) ? input.flags[entry.id] : input.values[entry.id];
      const def = entry.kind === "flag" && entry.defaultValue !== undefined ? entry.defaultValue : input.defaults[entry.id];
      const parent = parentFlagOff(entry, input.flags);
      settings.push({
        key: entry.id,
        label: entry.label,
        description: entry.description,
        value: raw === undefined ? "not set" : settingValueWords(kind ?? "flag", raw),
        ...(def !== undefined ? { default: settingValueWords(kind ?? "flag", def) } : {}),
        ...(entry.offNote ? { off_note: entry.offNote } : {}),
        ...(entry.parent && settingById(entry.parent) ? { depends_on: settingById(entry.parent)?.label } : {}),
        ...(parent ? { locked_because: `${parent.label} is off.` } : {}),
        changeable_by_ai: writable.ok && !parent,
      });
    }
    return { section: section.label, path: section.path, settings, panels };
  }).filter((group) => group.settings.length > 0 || group.panels.length > 0);
}

// ---------------------------------------------------------------------------
// Deleting files
// ---------------------------------------------------------------------------

export const DELETE_MAX_FILES = 50;

export type DeleteCandidate = {
  status: string;
  keepRejected: boolean;
  purgedAt: string | Date | null;
  uploadedBy: string | null;
  coreKitName: string | null;
  files: readonly PurgeFileRef[];
};

export type DeletePlan =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** Status after delete: a rejected file stays rejected (as the cleanup leaves it); anything else is archived. */
      nextStatus: "rejected" | "archived";
      targets: PurgeTarget[];
    };

export const CORE_IMPORT_MARKER = "core-folder-import";

/**
 * What deleting one file does. Only the stored copies go (Cloudinary, R2, Supabase Storage, for
 * every version), exactly the copies the rejected-file cleanup deletes; the library row, its
 * content hash, and its Activity stay, so the same file uploaded again is still flagged as a
 * duplicate. A kept rejected file and Core kit files are left alone, as the cleanup leaves them.
 */
export function planAssetDelete(file: DeleteCandidate): DeletePlan {
  if (parsePurgedAt(file.purgedAt)) return { ok: false, reason: "Its stored copies were already deleted." };
  if (file.coreKitName) {
    return { ok: false, reason: `It is in the Core kit “${file.coreKitName}”. Remove it from the kit first (remove_core_kit_file).` };
  }
  if ((file.uploadedBy ?? "") === CORE_IMPORT_MARKER) {
    return { ok: false, reason: "It came from the Core folder import. Core kit files are not deleted this way." };
  }
  if (file.status === "rejected" && file.keepRejected) {
    return { ok: false, reason: "An approver chose to keep this rejected file. Stop keeping it first (keep_rejected_file with keep: false)." };
  }
  const collected = collectPurgeTargets(file.files);
  if (!collected.ok) return { ok: false, reason: "One of its stored copies is in a place ALMDAM cannot delete from. Nothing was changed." };
  return { ok: true, nextStatus: file.status === "rejected" ? "rejected" : "archived", targets: collected.targets };
}

export const PURGE_TARGET_WORDS: Record<PurgeTarget["kind"], string> = {
  r2: "Cloudflare R2 (original and every size made from it)",
  supabase: "Supabase Storage (original)",
};

/** "2 in Cloudflare R2, 1 in Supabase Storage" without keys or paths. */
export function purgeTargetSummary(targets: readonly PurgeTarget[]): string[] {
  const counts = new Map<PurgeTarget["kind"], number>();
  for (const target of targets) counts.set(target.kind, (counts.get(target.kind) ?? 0) + 1);
  return [...counts.entries()].map(([kind, n]) => `${n} in ${PURGE_TARGET_WORDS[kind]}`);
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export type CollectionState = { request_id: string | null; archived_at?: string | null };

export const DELIVERY_COLLECTION_MESSAGE =
  "That collection holds the files sent for a request. Change it from the request in ALMDAM instead.";

/** Request deliveries are never managed as collections, as on the Collections page. */
export function collectionChangeRefusal(collection: CollectionState, opts: { allowArchived?: boolean } = {}): string | null {
  if (collection.request_id) return DELIVERY_COLLECTION_MESSAGE;
  if (!opts.allowArchived && collection.archived_at) {
    return "That collection is archived. Unarchive it first (archive_collection with archived: false).";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Core kits
// ---------------------------------------------------------------------------

export const CORE_SECTION_CHOICES = ["corporate", "facility", "other"] as const;
export type CoreSectionChoice = (typeof CORE_SECTION_CHOICES)[number];

// ---------------------------------------------------------------------------
// Core kit import jobs
// ---------------------------------------------------------------------------

/** Files a Core import job works through per round; the Core import page sends the same chunk. */
export const CORE_IMPORT_FAILURES_KEPT = 20;
/** One runner holds a job this long; a job whose lease ran out is stalled and can be restarted. */
export const CORE_IMPORT_LEASE_S = 240;
/** Work per run, inside the MCP route's 300-second limit. */
export const CORE_IMPORT_BUDGET_MS = 200_000;

export type CoreImportProgress = {
  uploaded: number;
  attached: number;
  duplicate: number;
  failed: number;
  failures: { file: string; reason: string }[];
};

export const EMPTY_CORE_IMPORT_PROGRESS: CoreImportProgress = { uploaded: 0, attached: 0, duplicate: 0, failed: 0, failures: [] };

/** Reads stored progress, tolerating missing or odd fields. */
export function readCoreImportProgress(raw: unknown): CoreImportProgress {
  const row = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const n = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  const failures = Array.isArray(row.failures)
    ? row.failures
        .filter((item): item is { file: string; reason: string } =>
          Boolean(item && typeof item === "object" && typeof (item as { file?: unknown }).file === "string" && typeof (item as { reason?: unknown }).reason === "string"),
        )
        .slice(0, CORE_IMPORT_FAILURES_KEPT)
    : [];
  return { uploaded: n(row.uploaded), attached: n(row.attached), duplicate: n(row.duplicate), failed: n(row.failed), failures };
}

/** Adds one chunk's results (statuses from importCoreChunk) to the running totals. */
export function mergeCoreImportResults(
  progress: CoreImportProgress,
  results: readonly { relPath: string; status: "uploaded" | "attached" | "duplicate" | "failed"; detail: string }[],
): CoreImportProgress {
  const next: CoreImportProgress = { ...progress, failures: [...progress.failures] };
  for (const row of results) {
    next[row.status] += 1;
    if (row.status === "failed" && next.failures.length < CORE_IMPORT_FAILURES_KEPT) {
      next.failures.push({ file: row.relPath, reason: row.detail.slice(0, 200) });
    }
  }
  return next;
}

/** True when a queued or running job has no live runner, so a status check may restart it. */
export function coreImportStalled(job: { status: string; lease_until: string | Date | null }, now: number): boolean {
  if (job.status !== "queued" && job.status !== "running") return false;
  if (!job.lease_until) return true;
  const until = new Date(job.lease_until).getTime();
  return Number.isNaN(until) || until <= now;
}
