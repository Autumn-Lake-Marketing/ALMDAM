/**
 * Per-person access grants (access grants phase 4, A1–A5). Pure: no database, cookies, or network.
 *
 * A role still decides what someone can do by default. On top of that, an admin can give one person
 * a capability their role does not include ("add"), or take away one it does ("remove"), without
 * changing the role. What a person can do right now is their role's defaults plus their additions,
 * minus their removals. The server works this out again on every request (lib/auth.ts), and every
 * check below a page or route that a capability covers asks for the capability, not the role.
 *
 * Roles are not a ladder for these capabilities: a Viewer can be given View Collections without
 * also getting Upload, and an Approver can lose Upload and keep the Review queue.
 *
 * The Review queue and Approve uploads are Approver-and-Admin only (decisions of Oct 25, 2026,
 * item 9): they can be taken away from an Approver or Admin but never given to anyone else, and
 * old additions stored for a Viewer or Contributor no longer count. To have someone below Approver
 * look at a file, an Approver or Admin asks them to review that one file (lib/review-request-rules.ts);
 * while that request is open the file id is in their `reviewFiles`.
 *
 * What is not grantable stays tied to the role: Settings, users, and these grants themselves
 * (admins only), downloads (Guests download only files shared with them, lib/guest-share-rules.ts), Branding, photo releases, outside links, and the
 * rest of the inventory in CLAUDE.md under "Access grants".
 */

import { APP_ROLES, hasRole, type AppRole } from "./auth-rules";
import { guestFileStamp, isSharedWithGuest, type GuestFileGrant } from "./guest-share-rules";

/**
 * A5 (assumed; the product owner has not confirmed): grants may also REMOVE a capability a role
 * gives by default. This one constant is the switch. Set it to false and:
 *   - removals stop counting at once (everyone keeps their role's defaults; stored rows stay),
 *   - saving a removal is refused on the server,
 *   - the Admin → Access page only offers additions.
 * Every change is logged either way (asset_library.access_grant_events, append-only).
 */
export const ROLE_DEFAULT_REVOKES_ALLOWED = true;

export const CAPABILITIES = [
  "upload",
  "collections",
  "review_queue",
  "approve_uploads",
  "requests",
  "edit_tags",
  "ai_description",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export type CapabilityInfo = {
  label: string;
  /** One plain sentence for the Access page. */
  description: string;
  /** Roles at or above this have it by default. */
  defaultMinRole: AppRole;
  /** Other capabilities it is useless without (shown as a hint, never added automatically). */
  needs?: readonly Capability[];
  /**
   * Only roles that have it by default can have it: it can be taken away, never added. Stored
   * additions are ignored (Review queue and Approve uploads, decisions of Oct 25, 2026).
   */
  defaultRolesOnly?: boolean;
};

export const CAPABILITY_INFO: Record<Capability, CapabilityInfo> = {
  upload: {
    label: "Upload files",
    description: "Upload new files and new versions, and import from Dropbox. Uploads wait for review.",
    defaultMinRole: "contributor",
  },
  collections: {
    label: "View Collections",
    description: "See every collection open to everyone with View Collections, make collections, and manage their share and gallery links. Without it, a person sees only the collections an admin added them to.",
    defaultMinRole: "approver",
  },
  review_queue: {
    label: "Use the Review queue",
    description: "Open the Review tab and files waiting for review, fill the privacy checklist, and send back, reject, or restrict files.",
    defaultMinRole: "approver",
    defaultRolesOnly: true,
  },
  approve_uploads: {
    label: "Approve uploads",
    description: "Approve files waiting for review, and lift a restriction, so they show in the Library.",
    defaultMinRole: "approver",
    needs: ["review_queue"],
    defaultRolesOnly: true,
  },
  requests: {
    label: "See Requests",
    description: "Open the Requests tab with everyone's requests, assign, decline, and fulfil them, and manage request links.",
    defaultMinRole: "approver",
  },
  edit_tags: {
    label: "Edit tags",
    description: "Change tags and facilities on files after upload (Edit labels, bulk add or remove tags, removing an AI tag).",
    defaultMinRole: "approver",
  },
  ai_description: {
    label: "See AI descriptions",
    description: "Read the AI's written description of a picture on the file page and on Review. Everyone else sees the AI tags there.",
    // Approvers and Admins (the people who review files) by default since Oct 27, 2026, item 3; an
    // admin can still take it away from one person or give it to someone else.
    defaultMinRole: "approver",
  },
};

export function isCapability(value: unknown): value is Capability {
  return typeof value === "string" && (CAPABILITIES as readonly string[]).includes(value);
}

/** A stored change for one person: "add" gives the capability, "remove" takes a role default away. */
export type GrantEffect = "add" | "remove";
export type AccessGrant = { capability: Capability; effect: GrantEffect };

/** What a saved row may say. "default" means the person follows their role again. */
export const GRANT_STATES = ["default", "add", "remove"] as const;
export type GrantState = (typeof GRANT_STATES)[number];

export function isGrantState(value: unknown): value is GrantState {
  return typeof value === "string" && (GRANT_STATES as readonly string[]).includes(value);
}

/**
 * Who someone is for permission checks: their role and what they can do right now. `reviewFiles`
 * are the files they were asked to review (open review requests; lib/review-request-rules.ts): each
 * opens for them as for someone with the Review queue, and nothing else does.
 */
export type Access = {
  role: AppRole;
  capabilities: readonly Capability[];
  reviewFiles?: readonly string[];
  /** Guests only: files shared with them directly or through a collection (lib/guest-share-rules.ts). */
  guestFiles?: readonly GuestFileGrant[];
};

export function roleHasByDefault(role: AppRole, capability: Capability): boolean {
  return role !== "guest" && hasRole(role, CAPABILITY_INFO[capability].defaultMinRole);
}

export function roleDefaults(role: AppRole): Capability[] {
  return CAPABILITIES.filter((capability) => roleHasByDefault(role, capability));
}

/** Whether an admin may give this capability to someone with this role (an "add"). */
export function canBeAdded(role: AppRole, capability: Capability): boolean {
  if (role === "guest" || roleHasByDefault(role, capability)) return false;
  return !CAPABILITY_INFO[capability].defaultRolesOnly;
}

/** The capabilities Admin → Access offers for this role (role defaults, plus what may be added). */
export function offeredCapabilities(role: AppRole): Capability[] {
  return CAPABILITIES.filter((capability) => roleHasByDefault(role, capability) || canBeAdded(role, capability));
}

/**
 * Stored rows → the grants that count. Unknown capabilities and "default" rows drop out. Guests are
 * view-only, so additions never apply to them (change the role instead), and Approver-only
 * capabilities (Review queue, Approve uploads) are never added to anyone. Removals count only while
 * {@link ROLE_DEFAULT_REVOKES_ALLOWED} is on.
 */
export function grantsThatCount(
  role: AppRole,
  rows: readonly { capability: string; effect: string }[],
  revokesAllowed: boolean = ROLE_DEFAULT_REVOKES_ALLOWED,
): AccessGrant[] {
  const out: AccessGrant[] = [];
  for (const row of rows) {
    if (!isCapability(row.capability)) continue;
    if (row.effect === "add" && canBeAdded(role, row.capability)) {
      out.push({ capability: row.capability, effect: "add" });
    } else if (row.effect === "remove" && revokesAllowed && roleHasByDefault(role, row.capability)) {
      out.push({ capability: row.capability, effect: "remove" });
    }
  }
  return out;
}

/** Role defaults plus additions minus removals, in {@link CAPABILITIES} order. */
export function effectiveCapabilities(
  role: AppRole,
  rows: readonly { capability: string; effect: string }[] = [],
  revokesAllowed: boolean = ROLE_DEFAULT_REVOKES_ALLOWED,
): Capability[] {
  const have = new Set(roleDefaults(role));
  for (const grant of grantsThatCount(role, rows, revokesAllowed)) {
    if (grant.effect === "add") have.add(grant.capability);
    else have.delete(grant.capability);
  }
  return CAPABILITIES.filter((capability) => have.has(capability));
}

/** Access for someone with no grants at all (scripts, tests, and anything without a person). */
export function roleAccess(role: AppRole): Access {
  return { role, capabilities: roleDefaults(role) };
}

export function accessFor(role: AppRole, rows: readonly { capability: string; effect: string }[] = []): Access {
  return { role, capabilities: effectiveCapabilities(role, rows) };
}

/** The one capability check. */
export function can(access: Access, capability: Capability): boolean {
  return access.capabilities.includes(capability);
}

/** This person was asked to review this file and the request is still open. */
export function hasReviewRequest(access: Access, assetId: string | null | undefined): boolean {
  return Boolean(assetId && access.reviewFiles?.includes(assetId));
}

/**
 * Approving (and lifting a restriction) happens from the Review queue (PATCH /api/review/[id]), so
 * it needs both. Approve uploads without the Review queue does nothing; the Access page says so.
 */
export const APPROVE_CAPABILITIES = ["review_queue", "approve_uploads"] as const satisfies readonly Capability[];

export function canApproveUploads(access: Access): boolean {
  return APPROVE_CAPABILITIES.every((capability) => can(access, capability));
}

/**
 * The role whose rules decide how pictures are shown to this person (clean, or with a mark). Files
 * that are not approved yet are marked for everyone below Approver. Only Approvers and Admins have
 * the Review queue, so this is the role itself; see pictureRoleFor for a file someone was asked to
 * review. It never lowers a role.
 */
export function pictureRole(access: Access): AppRole {
  if (can(access, "review_queue") && !hasRole(access.role, "approver")) return "approver";
  return access.role;
}

/**
 * The picture role for one file: someone asked to review it (open request) sees it as an Approver
 * does, clean, so they can judge it. A Guest sees a file shared with them (directly or through a
 * collection, batch 10-27b item 3) as a Viewer does: clean, except restricted and expired files,
 * which stay watermarked. Every other file follows pictureRole.
 */
export function pictureRoleFor(access: Access, assetId: string | null | undefined): AppRole {
  if (hasReviewRequest(access, assetId) && !hasRole(access.role, "approver") && access.role !== "guest") return "approver";
  if (isSharedWithGuest(access, assetId)) return "viewer";
  return pictureRole(access);
}

/** A short stamp of everything that decides what this person sees (role, active, capabilities). */
export function accessStampSource(input: {
  role: AppRole;
  active: boolean;
  capabilities: readonly Capability[];
  reviewFiles?: readonly string[];
  guestFiles?: readonly GuestFileGrant[];
}): string {
  const files = input.reviewFiles && input.reviewFiles.length > 0 ? `|${[...input.reviewFiles].sort().join(",")}` : "";
  const shared = guestFileStamp(input.guestFiles);
  return `${input.role}|${input.active ? 1 : 0}|${[...input.capabilities].sort().join(",")}${files}${shared ? `|g:${shared}` : ""}`;
}

// ---------------------------------------------------------------------------
// Saving a change (Admin → Access)
// ---------------------------------------------------------------------------

/** The stored state that gives `wanted` (on or off) for this role: "default" when the role agrees. */
export function stateFor(role: AppRole, capability: Capability, wanted: boolean): GrantState {
  const byDefault = roleHasByDefault(role, capability);
  if (wanted === byDefault) return "default";
  return wanted ? "add" : "remove";
}

/** Plain reason a change cannot be saved, or null. */
export function grantChangeRefusal(input: {
  role: AppRole;
  capability: Capability;
  next: GrantState;
  revokesAllowed?: boolean;
}): string | null {
  const revokesAllowed = input.revokesAllowed ?? ROLE_DEFAULT_REVOKES_ALLOWED;
  const label = CAPABILITY_INFO[input.capability].label;
  if (input.next === "add") {
    if (input.role === "guest") return "Guests can only browse. Change their role before giving them more.";
    if (roleHasByDefault(input.role, input.capability)) return `${label} is already part of this person's role.`;
    if (CAPABILITY_INFO[input.capability].defaultRolesOnly) return APPROVER_ONLY_MESSAGE(label);
  }
  if (input.next === "remove") {
    if (!revokesAllowed) return "Taking away what a role includes is turned off. Change the person's role instead.";
    if (!roleHasByDefault(input.role, input.capability)) return `${label} is not part of this person's role, so there is nothing to take away.`;
  }
  return null;
}

/** Why an Approver-only capability cannot be given to someone below Approver. */
export const APPROVER_ONLY_MESSAGE = (label: string): string =>
  `${label} is for Approvers and Admins only. To have this person check a file, ask them to review that file from the file page or Review.`;

/**
 * An admin with full admin rights: active, role Admin, and nothing their role includes taken away.
 * At least one must always remain, so nobody can lock every admin out.
 */
export function isFullAdmin(input: { role: AppRole; active: boolean; removals: number }): boolean {
  return input.role === "admin" && input.active && input.removals === 0;
}

export const LAST_FULL_ADMIN_ERROR =
  "At least one active admin must keep every admin right. Give another admin full rights first.";

/**
 * True when a change would leave no active admin with full rights: the target is one now, would not
 * be one after, and is the last one (`fullAdmins` counts them before the change, target included).
 * A change to someone who is not a full admin is never blocked by this rule.
 */
export function lastFullAdminBlocked(input: {
  targetIsFullAdmin: boolean;
  staysFullAdmin: boolean;
  fullAdmins: number;
}): boolean {
  return input.targetIsFullAdmin && !input.staysFullAdmin && input.fullAdmins <= 1;
}

/** A change, in words (the save message and Activity): "Added", "Taken away", "Back to role default". */
export const GRANT_STATE_WORD: Record<GrantState, string> = {
  default: "Back to role default",
  add: "Added",
  remove: "Taken away",
};

/** A stored state, in words (the change log's from → to columns). */
export const GRANT_STATE_LABEL: Record<GrantState, string> = {
  default: "Role default",
  add: "Added",
  remove: "Taken away",
};

export const ROLE_WORD: Record<AppRole, string> = {
  guest: "Guest",
  viewer: "Viewer",
  contributor: "Contributor",
  approver: "Approver",
  admin: "Admin",
};

/** For each role, its defaults (the Access page's legend and the docs). */
export function roleDefaultTable(): Record<AppRole, Capability[]> {
  return Object.fromEntries(APP_ROLES.map((role) => [role, roleDefaults(role)])) as Record<AppRole, Capability[]>;
}

// ---------------------------------------------------------------------------
// Changing a role or access with a confirmation (decisions of Oct 25, 2026, item 6)
// ---------------------------------------------------------------------------

/**
 * Rights that come with a role only and cannot be kept or given one by one. The confirmation lists
 * the ones a role change adds or takes away, for information.
 */
export const ROLE_ONLY_RIGHTS: readonly { label: string; minRole: AppRole }[] = [
  { label: "Download files and use Branding", minRole: "viewer" },
  { label: "Add files to Branding and collections", minRole: "contributor" },
  { label: "Photo releases, outside upload links, embeds, expiry dates, archive, and Re-run AI tags", minRole: "approver" },
  { label: "Settings, people, access, Activity, and Analytics", minRole: "admin" },
];

export function roleOnlyRightsChange(from: AppRole, to: AppRole): { lose: string[]; gain: string[] } {
  const lose: string[] = [];
  const gain: string[] = [];
  for (const right of ROLE_ONLY_RIGHTS) {
    const had = from !== "guest" ? hasRole(from, right.minRole) : false;
    const has = to !== "guest" ? hasRole(to, right.minRole) : false;
    if (had && !has) lose.push(right.label);
    if (has && !had) gain.push(right.label);
  }
  return { lose, gain };
}

export type AccessChangeChoice = {
  capability: Capability;
  /** Ticked when the confirmation opens. */
  ticked: true;
  /** Why this one cannot be unticked, or null. */
  locked: string | null;
};

export type AccessChangePlan = {
  fromRole: AppRole;
  toRole: AppRole;
  /** What the person can do now. */
  before: Capability[];
  /** What the new role and the ticks on the page would give, before the confirmation. */
  proposed: Capability[];
  /** Rights they will lose: ticked; untick to let them keep it. */
  lose: AccessChangeChoice[];
  /** Rights they will gain: ticked; untick to not give it. */
  gain: AccessChangeChoice[];
  /** What they will be able to do after saving, with the confirmation's choices applied. */
  final: Capability[];
  /** The stored state per capability that gives `final` with the new role. */
  states: Record<Capability, GrantState>;
};

/** Whether someone with this role can have the capability at all (role default, or it can be added). */
export function canHave(role: AppRole, capability: Capability): boolean {
  return roleHasByDefault(role, capability) || canBeAdded(role, capability);
}

/**
 * Plans a change of role and access. `ticked` is what the page asked for (the new role's defaults
 * when only the role changed); capabilities the new role cannot have are dropped, and defaults that
 * cannot be taken away stay. `keep` are lose-list rights the admin unticked (kept), `decline` are
 * gain-list rights the admin unticked (not given). Only rights on those lists count: anything else
 * in `keep` or `decline` is ignored, and so are choices the rules lock. The server runs this again
 * from the database before saving.
 */
export function planAccessChange(input: {
  fromRole: AppRole;
  fromRows: readonly { capability: string; effect: string }[];
  toRole: AppRole;
  ticked?: readonly Capability[] | null;
  keep?: readonly string[];
  decline?: readonly string[];
  revokesAllowed?: boolean;
}): AccessChangePlan {
  const revokesAllowed = input.revokesAllowed ?? ROLE_DEFAULT_REVOKES_ALLOWED;
  const { fromRole, toRole } = input;
  const before = effectiveCapabilities(fromRole, input.fromRows, revokesAllowed);
  const wanted = new Set<Capability>(input.ticked ?? roleDefaults(toRole));
  const proposed = CAPABILITIES.filter((capability) => {
    if (toRole === "guest") return false;
    const byDefault = roleHasByDefault(toRole, capability);
    if (byDefault && !revokesAllowed) return true;
    return wanted.has(capability) && canHave(toRole, capability);
  });
  const lose: AccessChangeChoice[] = before
    .filter((capability) => !proposed.includes(capability))
    .map((capability) => ({
      capability,
      ticked: true,
      locked:
        toRole === "guest"
          ? "Guests can only browse."
          : canHave(toRole, capability)
            ? null
            : CAPABILITY_INFO[capability].defaultRolesOnly
              ? `Approvers and Admins only. Ask them to review single files instead.`
              : `Not available to a ${ROLE_WORD[toRole]}.`,
    }));
  const gain: AccessChangeChoice[] = proposed
    .filter((capability) => !before.includes(capability))
    .map((capability) => ({
      capability,
      ticked: true,
      locked:
        roleHasByDefault(toRole, capability) && !revokesAllowed
          ? `Part of the ${ROLE_WORD[toRole]} role; taking it away is turned off.`
          : null,
    }));
  const keep = new Set(input.keep ?? []);
  const decline = new Set(input.decline ?? []);
  const final = new Set<Capability>(proposed);
  for (const choice of lose) if (!choice.locked && keep.has(choice.capability)) final.add(choice.capability);
  for (const choice of gain) if (!choice.locked && decline.has(choice.capability)) final.delete(choice.capability);
  const finalList = CAPABILITIES.filter((capability) => final.has(capability));
  const states = Object.fromEntries(
    CAPABILITIES.map((capability) => [capability, stateFor(toRole, capability, final.has(capability))]),
  ) as Record<Capability, GrantState>;
  return { fromRole, toRole, before, proposed, lose, gain, final: finalList, states };
}
