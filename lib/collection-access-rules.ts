/**
 * Per-collection access. Pure: no database, cookies, or network.
 *
 * View Collections (lib/access-grant-rules.ts) stays the general switch: people who have it see
 * every collection set to "everyone" and can do there what they always could. On top of that an
 * admin can add one person (or everyone at a facility) to one collection:
 *
 *   viewer   open the collection and download its files,
 *   full     also add and remove files, rename it, change its description and cover, and make,
 *            copy, and revoke its share and gallery links. That collection only.
 *
 * Being added works without View Collections: the person then sees only the collections they were
 * added to. Each collection says who can see it: "everyone" (everyone with View Collections, the
 * default, plus anyone added) or "members" (only people and facilities added to it). Admins who
 * have View Collections see and change every collection.
 *
 * Guests (batch 10-27b, item 3) can be added one by one, never through a facility. For a Guest the
 * collection's files show clean (restricted and expired ones stay watermarked) and Viewer means no
 * downloads, Full access means downloads too; a Guest never changes a collection or its links.
 *
 * Featuring, archiving, deleting, the owner, and who has access stay with admins. Archived
 * collections are for admins only. A request delivery is not a collection anyone is added to: it
 * follows View Collections only and is changed from its request.
 *
 * The server works this out on every request (lib/collection-access.ts loads the person's grants
 * with their role) and every page, route, and AI tool that opens or changes a collection asks
 * {@link collectionRights}. Outside share links (/s, /c) are not affected: the link is the key.
 */

import { canDownload, hasRole, type AppRole } from "./auth-rules";
import { can, type Access } from "./access-grant-rules";

export const COLLECTION_LEVELS = ["viewer", "full"] as const;
export type CollectionLevel = (typeof COLLECTION_LEVELS)[number];

export function isCollectionLevel(value: unknown): value is CollectionLevel {
  return typeof value === "string" && (COLLECTION_LEVELS as readonly string[]).includes(value);
}

export const COLLECTION_VISIBILITIES = ["everyone", "members"] as const;
export type CollectionVisibility = (typeof COLLECTION_VISIBILITIES)[number];

export function isCollectionVisibility(value: unknown): value is CollectionVisibility {
  return typeof value === "string" && (COLLECTION_VISIBILITIES as readonly string[]).includes(value);
}

/** Reads a stored value; anything else (or nothing, before the migration) is "everyone". */
export function storedVisibility(value: unknown): CollectionVisibility {
  return value === "members" ? "members" : "everyone";
}

export const COLLECTION_LEVEL_LABEL: Record<CollectionLevel, string> = {
  viewer: "Viewer",
  full: "Full access",
};

export const COLLECTION_LEVEL_HINT: Record<CollectionLevel, string> = {
  viewer: "Open this collection and download its files.",
  full: "Also add and remove files, rename it, change the description, and make, copy, or revoke its links.",
};

/** What each level means for a Guest (they never change a collection or make links). */
export const COLLECTION_GUEST_LEVEL_HINT: Record<CollectionLevel, string> = {
  viewer: "Sees its files clean. No downloads.",
  full: "Sees its files clean and can download them.",
};

export const VISIBILITY_LABEL: Record<CollectionVisibility, string> = {
  everyone: "Everyone with View Collections",
  members: "Only people added to it",
};

/** One collection a person was added to, directly or through their facility (the stronger level wins). */
export type CollectionGrant = { collectionId: string; level: CollectionLevel };

/** Who is asking: their role, capabilities, and the collections they were added to. */
export type CollectionAccessor = Access & { collectionGrants?: readonly CollectionGrant[] };

/** What decides a collection's rights. `visibility` missing (before the migration) reads as everyone. */
export type CollectionRef = {
  id: string;
  visibility?: CollectionVisibility | string | null;
  archived_at?: string | null;
  request_id?: string | null;
};

export type CollectionRights = {
  /** How the person reaches it: every collection (admin), added (full or viewer), View Collections (general), or not at all. */
  via: "admin" | "full" | "viewer" | "general" | null;
  /** Open the collection page, its files, and get_collection. */
  see: boolean;
  /** Download its files and the ZIP. Guests only with Full access. */
  download: boolean;
  /** Add files (Library Add to collection, the Edit page picker, AI add_to_collection, upload links). */
  addFiles: boolean;
  /** Remove and reorder files, rename, description, and cover (the Edit page). */
  edit: boolean;
  /** Make, copy, change, and revoke its share and gallery links. */
  share: boolean;
  /** Featured, archive, delete, owner, and who has access: admins only. */
  manage: boolean;
};

export const NO_COLLECTION_RIGHTS: CollectionRights = Object.freeze({
  via: null,
  see: false,
  download: false,
  addFiles: false,
  edit: false,
  share: false,
  manage: false,
});

/** Admins with View Collections see and change every collection, archived ones included. */
export function seesEveryCollection(access: Access): boolean {
  return access.role === "admin" && can(access, "collections");
}

/** Grants that count. A Guest's count too (batch 10-27b item 3); the loader never gives them facility grants. */
export function grantsThatCountFor(access: CollectionAccessor): readonly CollectionGrant[] {
  return access.collectionGrants ?? [];
}

export function grantLevel(access: CollectionAccessor, collectionId: string): CollectionLevel | null {
  return grantsThatCountFor(access).find((grant) => grant.collectionId === collectionId)?.level ?? null;
}

/**
 * Whether the person has any way into Collections: View Collections, or being added to at least
 * one collection. Decides the Collections tab, the Collections page, collection cards in search,
 * and the AI app's collection tools. Each collection is then checked with {@link collectionRights}.
 */
export function reachesCollections(access: CollectionAccessor): boolean {
  return can(access, "collections") || grantsThatCountFor(access).length > 0;
}

/** Everything one person may do with one collection. */
export function collectionRights(access: CollectionAccessor, collection: CollectionRef): CollectionRights {
  const all = seesEveryCollection(access);
  const delivery = Boolean(collection.request_id);
  if (all) {
    return {
      via: "admin",
      see: true,
      download: canDownload(access.role),
      addFiles: !delivery,
      edit: !delivery,
      share: true,
      manage: !delivery,
    };
  }
  // Archived collections are for admins only, like the Archived list on Collections.
  if (collection.archived_at) return NO_COLLECTION_RIGHTS;
  // Nobody is added to a request delivery; it follows View Collections and is changed from its request.
  const grant = delivery ? null : grantLevel(access, collection.id);
  const general = can(access, "collections") && (delivery || storedVisibility(collection.visibility) === "everyone");
  if (access.role === "guest") {
    // A Guest added to a collection opens it (files clean, see lib/guest-share-rules.ts) and, with
    // Full access, downloads them. Never changes it or its links.
    if (!grant) return NO_COLLECTION_RIGHTS;
    return { via: grant, see: true, download: grant === "full", addFiles: false, edit: false, share: false, manage: false };
  }
  if (grant === "full") {
    return { via: "full", see: true, download: canDownload(access.role), addFiles: true, edit: true, share: true, manage: false };
  }
  if (!grant && !general) return NO_COLLECTION_RIGHTS;
  return {
    // A Viewer grant on a collection View Collections already opens gives nothing extra.
    via: general ? "general" : "viewer",
    see: true,
    download: canDownload(access.role),
    // As before: with View Collections, Contributors and up add files from the Library and every
    // holder manages the share and gallery links. Viewer level is open and download only.
    addFiles: general && !delivery && hasRole(access.role, "contributor"),
    edit: false,
    share: general,
    manage: false,
  };
}

/**
 * Whether this person may add files to at least one collection, without asking the database: an
 * admin, Full access somewhere, or View Collections with Contributor and up. Shows Add to
 * collection on cards; the picker lists the real collections and the route checks each one.
 */
export function mayAddToSomeCollection(access: CollectionAccessor): boolean {
  if (access.role === "guest") return false;
  if (seesEveryCollection(access)) return true;
  if (grantsThatCountFor(access).some((grant) => grant.level === "full")) return true;
  return can(access, "collections") && hasRole(access.role, "contributor");
}

/**
 * The collections a list may show this person, as one rule for SQL (lib/collection-access.ts):
 * every one (admins), else those set to everyone when they have View Collections, plus the ones
 * they were added to. Archived ones and request deliveries are filtered by the list itself.
 */
export function collectionListScope(access: CollectionAccessor): { all: boolean; everyone: boolean; ids: string[] } {
  if (seesEveryCollection(access)) return { all: true, everyone: true, ids: [] };
  return {
    all: false,
    everyone: can(access, "collections"),
    ids: grantsThatCountFor(access).map((grant) => grant.collectionId),
  };
}

/** Rows from the two grant tables → one grant per collection, the stronger level winning. */
export function mergeCollectionGrants(rows: readonly { collection_id: string; level: string }[]): CollectionGrant[] {
  const out = new Map<string, CollectionLevel>();
  for (const row of rows) {
    if (!isCollectionLevel(row.level)) continue;
    const id = String(row.collection_id);
    if (out.get(id) === "full") continue;
    out.set(id, row.level);
  }
  return [...out.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([collectionId, level]) => ({ collectionId, level }));
}

/** For the access stamp: grants in a stable order. */
export function collectionGrantStamp(grants: readonly CollectionGrant[] | undefined): string {
  if (!grants || grants.length === 0) return "";
  return [...grants]
    .map((grant) => `${grant.collectionId}:${grant.level === "full" ? "f" : "v"}`)
    .sort()
    .join(",");
}

// ---------------------------------------------------------------------------
// Changing who has access (admins, Collections → Edit → Access)
// ---------------------------------------------------------------------------

export const COLLECTION_ACCESS_NOT_READY =
  "Per-collection access needs the 20261028120000_collection_access.sql migration. Ask the Director to apply it.";

/** Plain reason a person cannot be added at this level, or null. */
export function memberChangeRefusal(input: {
  target: { role: AppRole; active: boolean } | null;
  level: CollectionLevel | "none";
  collection: { request_id?: string | null } | null;
}): string | null {
  if (!input.collection) return "That collection was not found.";
  if (input.collection.request_id) return "This collection holds files sent for a request. Change it from the request.";
  if (input.level === "none") return null;
  if (!input.target) return "That person was not found.";
  if (!input.target.active) return "That account is deactivated. Reactivate it in Settings → Users first.";
  return null;
}

/** Plain reason a facility cannot be added, or null. */
export function facilityChangeRefusal(input: {
  facility: { id: string } | null;
  collection: { request_id?: string | null } | null;
}): string | null {
  if (!input.collection) return "That collection was not found.";
  if (input.collection.request_id) return "This collection holds files sent for a request. Change it from the request.";
  if (!input.facility) return "That facility was not found.";
  return null;
}

/** What one change is called in Activity and in the panel's history. */
export function accessChangeWords(change: {
  kind: "visibility" | "person" | "facility";
  subject?: string | null;
  from: string;
  to: string;
}): string {
  const word = (value: string): string =>
    value === "everyone" || value === "members"
      ? VISIBILITY_LABEL[value]
      : value === "viewer" || value === "full"
        ? COLLECTION_LEVEL_LABEL[value]
        : "No access";
  if (change.kind === "visibility") return `Who can see this: ${word(change.from)} → ${word(change.to)}`;
  const who = (change.subject ?? "").trim() || (change.kind === "facility" ? "a facility" : "someone");
  if (change.from === "none") return `Added ${who} (${word(change.to)})`;
  if (change.to === "none") return `Removed ${who}`;
  return `${who}: ${word(change.from)} → ${word(change.to)}`;
}
