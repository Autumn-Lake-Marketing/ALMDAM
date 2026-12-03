/**
 * AI connector levels. Pure: no database, cookies, or network.
 *
 * A person can connect an AI app, but the app can never do more than that person.
 * Levels are cumulative: Contribute includes Read, Review includes Contribute, Admin is everything.
 * What a connection may do right now is the smallest of:
 *   - the levels the person ticked when they connected (`granted`),
 *   - the admin's limit for that person (an override), or else the limit for their role,
 *   - what their ALMDAM role can do at all (Read needs Viewer, Contribute needs Contributor, ...).
 * Guests never get a connector.
 */

import { APP_ROLES, hasRole, isAppRole, type AppRole } from "./auth-rules";
import type { Capability } from "./access-grant-rules";

export const AI_LEVELS = ["read", "contribute", "review", "admin"] as const;
export type AiLevel = (typeof AI_LEVELS)[number];

/** "none" is a limit, not a level: that role or person cannot connect an AI. */
export type AiLevelLimit = AiLevel | "none";
export const AI_LEVEL_LIMITS: readonly AiLevelLimit[] = ["none", ...AI_LEVELS];

/** Minimum ALMDAM role for each level. Enforced on every call, whatever the admin limits say. */
export const AI_LEVEL_MIN_ROLE: Record<AiLevel, AppRole> = {
  read: "viewer",
  contribute: "contributor",
  review: "approver",
  admin: "admin",
};

/** OAuth scope strings. */
export const AI_LEVEL_SCOPE: Record<AiLevel, string> = {
  read: "almdam:read",
  contribute: "almdam:contribute",
  review: "almdam:review",
  admin: "almdam:admin",
};

/**
 * Levels that have tools and can be granted at connect or on a personal key. Every level is built
 * now (Admin came in phase 4). A connection keeps the levels it was granted: one made before a
 * level existed must connect again (or make a new key) to get it.
 */
export const AI_LEVELS_AVAILABLE: readonly AiLevel[] = ["read", "contribute", "review", "admin"];

/** Roles whose limit an admin can set. Guests are always "none". */
export const AI_LIMIT_ROLES = APP_ROLES.filter((role) => role !== "guest") as Exclude<AppRole, "guest">[];

/** Defaults when no setting is stored. Guest and Viewer: none. Contributor: Read + Contribute. Approver: + Review. Admin: everything. */
export const DEFAULT_AI_ROLE_LIMITS: Record<AppRole, AiLevelLimit> = {
  guest: "none",
  viewer: "none",
  contributor: "contribute",
  approver: "review",
  admin: "admin",
};

/** app_settings key for a role's limit (jsonb string). */
export function aiRoleLimitKey(role: Exclude<AppRole, "guest">): string {
  return `ai_max_level_${role}`;
}

export const AI_ROLE_LIMIT_KEYS = AI_LIMIT_ROLES.map(aiRoleLimitKey);

export const AI_LEVEL_LABEL: Record<AiLevelLimit, string> = {
  none: "No AI access",
  read: "Read",
  contribute: "Read + Contribute",
  review: "Read + Contribute + Review",
  admin: "Everything (Admin)",
};

/** One plain sentence per level, for the consent screen and settings. */
export const AI_LEVEL_DESCRIPTION: Record<AiLevel, string> = {
  read: "Search the library, look at file details, and get short-lived download links. It cannot change anything.",
  contribute: "Upload files, edit tags and details, and make requests.",
  review: "Approve, restrict, or reject files, check privacy, set expiry, and manage links and photo releases. Risky changes ask you to confirm first.",
  admin: "Manage people, invites, roles, settings, collections, and Core kits, delete files, and read analytics. Every change asks you to confirm first.",
};

const RANK: Record<AiLevelLimit, number> = { none: 0, read: 1, contribute: 2, review: 3, admin: 4 };

export function isAiLevel(value: unknown): value is AiLevel {
  return typeof value === "string" && (AI_LEVELS as readonly string[]).includes(value);
}

export function isAiLevelLimit(value: unknown): value is AiLevelLimit {
  return value === "none" || isAiLevel(value);
}

export function levelRank(level: AiLevelLimit): number {
  return RANK[level];
}

/** Every level up to and including `top`. "none" is empty. */
export function levelsUpTo(top: AiLevelLimit): AiLevel[] {
  return AI_LEVELS.filter((level) => RANK[level] <= RANK[top]);
}

/** Highest level in a set, or "none". */
export function highestLevel(levels: readonly string[]): AiLevelLimit {
  let top: AiLevelLimit = "none";
  for (const raw of levels) {
    if (isAiLevel(raw) && RANK[raw] > RANK[top]) top = raw;
  }
  return top;
}

/** Cumulative set from whatever was ticked: ticking Review also gives Read and Contribute. */
export function normalizeLevels(levels: readonly string[]): AiLevel[] {
  return levelsUpTo(highestLevel(levels));
}

/** Highest level the role can hold at all, ignoring admin limits. */
export function roleCeiling(role: AppRole): AiLevelLimit {
  let top: AiLevelLimit = "none";
  for (const level of AI_LEVELS) {
    if (hasRole(role, AI_LEVEL_MIN_ROLE[level])) top = level;
  }
  return role === "guest" ? "none" : top;
}

/**
 * The highest level each grantable capability has AI tools at (lib/mcp-tool-rules.ts). A person
 * given a capability by an access grant can hold that level, so an admin can let their AI app use
 * it; every tool still checks the capability on each call.
 */
export const CAPABILITY_AI_LEVEL: Record<Capability, AiLevelLimit> = {
  upload: "contribute",
  edit_tags: "contribute",
  collections: "review",
  review_queue: "review",
  approve_uploads: "review",
  requests: "review",
  ai_description: "none",
};

/**
 * Highest level this person can hold at all: their role's ceiling, raised by capabilities an access
 * grant gave them. A removal never lowers it (the role's other tools stay). Guests: none.
 */
export function personCeiling(role: AppRole, capabilities?: readonly Capability[]): AiLevelLimit {
  let top = roleCeiling(role);
  if (role === "guest" || !capabilities) return top;
  for (const capability of capabilities) {
    const level = CAPABILITY_AI_LEVEL[capability] ?? "none";
    if (RANK[level] > RANK[top]) top = level;
  }
  return top;
}

/** Limits an admin may pick for a role: none up to that role's ceiling. */
export function limitChoicesForRole(role: AppRole): AiLevelLimit[] {
  const ceiling = roleCeiling(role);
  return AI_LEVEL_LIMITS.filter((limit) => RANK[limit] <= RANK[ceiling]);
}

/** Limits an admin may pick for one person: none up to what their role and access grants allow. */
export function limitChoicesForPerson(role: AppRole, capabilities?: readonly Capability[]): AiLevelLimit[] {
  if (role === "guest") return ["none"];
  const ceiling = personCeiling(role, capabilities);
  return AI_LEVEL_LIMITS.filter((limit) => RANK[limit] <= RANK[ceiling]);
}

function minLimit(a: AiLevelLimit, b: AiLevelLimit): AiLevelLimit {
  return RANK[a] <= RANK[b] ? a : b;
}

/** Stored role limits, with defaults for missing or bad values. Guest is always none. */
export function roleLimitsFromSettings(rows: readonly { key: string; value: unknown }[]): Record<AppRole, AiLevelLimit> {
  const limits: Record<AppRole, AiLevelLimit> = { ...DEFAULT_AI_ROLE_LIMITS };
  for (const role of AI_LIMIT_ROLES) {
    const row = rows.find((item) => item.key === aiRoleLimitKey(role));
    const value = unwrapString(row?.value);
    if (isAiLevelLimit(value)) limits[role] = value;
  }
  limits.guest = "none";
  return limits;
}

function unwrapString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return value;
    }
  }
  return trimmed;
}

/**
 * Highest level this person may grant or use: their override if an admin set one, else their
 * role's limit, never above what the person can do (their role, raised by capabilities an access
 * grant gave them; missing `capabilities` means the role alone). Guests and unknown roles get none.
 */
export function personLimit(input: {
  role: string;
  roleLimits: Record<AppRole, AiLevelLimit>;
  override?: AiLevelLimit | null;
  capabilities?: readonly Capability[];
}): AiLevelLimit {
  if (!isAppRole(input.role) || input.role === "guest") return "none";
  const chosen = input.override ?? input.roleLimits[input.role] ?? "none";
  return minLimit(chosen, personCeiling(input.role, input.capabilities));
}

/** Levels a connection may use on this call. Empty means refuse. */
export function effectiveLevels(input: {
  granted: readonly string[];
  role: string;
  active: boolean;
  roleLimits: Record<AppRole, AiLevelLimit>;
  override?: AiLevelLimit | null;
  capabilities?: readonly Capability[];
}): AiLevel[] {
  if (!input.active) return [];
  const limit = personLimit(input);
  const granted = normalizeLevels(input.granted);
  return granted.filter((level) => RANK[level] <= RANK[limit]);
}

/** Levels the consent screen and personal-key form may offer: under the person's limit, and built today. */
export function grantableLevels(limit: AiLevelLimit, available: readonly AiLevel[] = AI_LEVELS_AVAILABLE): AiLevel[] {
  return levelsUpTo(limit).filter((level) => available.includes(level));
}

/**
 * What a connect form or personal key actually grants: the ticked levels made cumulative, then cut
 * to what may be granted. Read is always part of a grant; an empty result means nothing can be granted.
 */
export function levelsToGrant(ticked: readonly string[], grantable: readonly AiLevel[]): AiLevel[] {
  const wanted = normalizeLevels(ticked.length > 0 ? ticked : ["read"]);
  const out = wanted.filter((level) => grantable.includes(level));
  return out.includes("read") ? out : [];
}

/** Space-separated OAuth scope string for a level set. */
export function scopeString(levels: readonly AiLevel[]): string {
  return levels.map((level) => AI_LEVEL_SCOPE[level]).join(" ");
}

/** Levels named in an OAuth scope string. Unknown scopes are ignored. */
export function levelsFromScope(scope: string | null | undefined): AiLevel[] {
  const parts = (scope ?? "").split(/\s+/).filter(Boolean);
  const out: AiLevel[] = [];
  for (const level of AI_LEVELS) {
    if (parts.includes(AI_LEVEL_SCOPE[level]) && !out.includes(level)) out.push(level);
  }
  return out;
}

export function hasLevel(levels: readonly AiLevel[], needed: AiLevel): boolean {
  return levels.includes(needed);
}

/** Plain label for a granted set: "Read", "Read + Contribute", ... */
export function levelsLabel(levels: readonly string[]): string {
  return AI_LEVEL_LABEL[highestLevel(levels)];
}
