import "server-only";

import type { PoolClient } from "pg";
import { db } from "./db";
import { buildAuditSummary, logAudit } from "./audit";
import { isAppRole, type AppRole } from "./auth-rules";
import { effectiveCapabilities } from "./access-grant-rules";
import { isMissingRelation } from "./pg-errors";
import { canOpenFile } from "./mcp-vision-rules";
import { notifyGuestShared } from "./guest-shares";
import {
  COLLECTION_ACCESS_NOT_READY,
  accessChangeWords,
  collectionListScope,
  collectionRights,
  facilityChangeRefusal,
  memberChangeRefusal,
  mergeCollectionGrants,
  reachesCollections,
  storedVisibility,
  type CollectionAccessor,
  type CollectionGrant,
  type CollectionLevel,
  type CollectionRef,
  type CollectionRights,
  type CollectionVisibility,
} from "./collection-access-rules";

/**
 * The database side of per-collection access (rules in lib/collection-access-rules.ts): the
 * collections one person was added to (read with the person on every request, lib/auth.ts and
 * lib/ai-access.ts), the list filter every collection list uses, and the admin changes on
 * Collections → Edit → Access. Before 20261028120000_collection_access.sql is applied nobody has
 * grants, every collection reads "everyone", and saving says to apply the migration.
 */

export class CollectionAccessNotReadyError extends Error {
  constructor() {
    super(COLLECTION_ACCESS_NOT_READY);
    this.name = "CollectionAccessNotReadyError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Collections this person was added to, directly or through their profile facility (never for
 * Guests: they are added one by one), the stronger level winning. Archived collections and request
 * deliveries never count. [] before the migration.
 */
/** Set when the access tables are missing (migration not applied); retried after a minute. */
let grantsMissingAt = 0;

export async function loadCollectionGrants(userId: string): Promise<CollectionGrant[]> {
  if (!UUID_RE.test(userId)) return [];
  if (Date.now() - grantsMissingAt < 60_000) return [];
  try {
    const { rows } = await db().query<{ collection_id: string; level: string }>(
      `select m.collection_id::text as collection_id, m.level
         from asset_library.collection_members m
         join asset_library.collections c on c.id = m.collection_id
        where m.user_id = $1::uuid
          and m.level in ('viewer', 'full')
          and c.request_id is null
          and (to_jsonb(c)->>'archived_at') is null
       union all
       select fa.collection_id::text as collection_id, fa.level
         from asset_library.collection_facility_access fa
         join asset_library.app_users u on u.id = $1::uuid
         join asset_library.collections c on c.id = fa.collection_id
        where fa.level = 'viewer'
          and u.role <> 'guest'
          and (to_jsonb(u)->>'facility_id') is not null
          and (to_jsonb(u)->>'facility_id')::uuid = fa.facility_id
          and c.request_id is null
          and (to_jsonb(c)->>'archived_at') is null`,
      [userId],
    );
    return mergeCollectionGrants(rows);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    grantsMissingAt = Date.now();
    return [];
  }
}

/** A collection's "Who can see this", read without failing before the migration. */
export const COLLECTION_VISIBILITY_SQL = (alias: string): string =>
  `coalesce(to_jsonb(${alias})->>'visibility', 'everyone')`;

/**
 * SQL condition for "this person may see collection `alias`" (lib/collection-access-rules.ts,
 * collectionListScope). Archived collections and request deliveries are left to the caller's own
 * filters. Pushes its parameters onto `params`.
 */
export function collectionScopeSql(access: CollectionAccessor, params: unknown[], alias = "c"): string {
  const scope = collectionListScope(access);
  if (scope.all) return "true";
  const parts: string[] = [];
  if (scope.everyone) parts.push(`${COLLECTION_VISIBILITY_SQL(alias)} = 'everyone'`);
  if (scope.ids.length > 0) {
    params.push(scope.ids);
    parts.push(`${alias}.id = any($${params.length}::uuid[])`);
  }
  return parts.length > 0 ? `(${parts.join(" or ")})` : "false";
}

export { collectionRights, reachesCollections };

/**
 * The files of a collection this person may see listed: the ones they could open on the file page
 * (pending and rejected need the Review queue or a review request, archived needs Approver). Being
 * added to a collection never shows more than that; restricted files stay listed and masked.
 */
export function openableCollectionFiles<T extends { id: string; status: string }>(access: CollectionAccessor, files: readonly T[]): T[] {
  return files.filter((file) => canOpenFile(file.status, access, file.id));
}
export type { CollectionRights };

/** Rights on one collection by id (null when there is no such collection). */
export async function collectionRightsById(
  access: CollectionAccessor,
  collectionId: string,
): Promise<{ collection: CollectionRef & { name: string }; rights: CollectionRights } | null> {
  if (!UUID_RE.test(collectionId)) return null;
  const { rows } = await db().query<{ id: string; name: string; visibility: string; archived_at: string | null; request_id: string | null }>(
    `select c.id::text as id, c.name, ${COLLECTION_VISIBILITY_SQL("c")} as visibility,
            to_jsonb(c)->>'archived_at' as archived_at, to_jsonb(c)->>'request_id' as request_id
       from asset_library.collections c
      where c.id = $1::uuid`,
    [collectionId],
  );
  const row = rows[0];
  if (!row) return null;
  const collection = { ...row, visibility: storedVisibility(row.visibility) };
  return { collection, rights: collectionRights(access, collection) };
}

/**
 * Outside upload links send approved files into collections, which is adding files. Every
 * collection a link newly sends files to must be one this person may add files to; ones the link
 * already had (`keep`) may stay. Plain reason, or null.
 */
export async function uploadLinkCollectionsRefusal(
  access: CollectionAccessor,
  requested: readonly string[],
  keep: readonly string[] = [],
): Promise<string | null> {
  const fresh = [...new Set(requested)].filter((id) => !keep.includes(id));
  for (const id of fresh) {
    const found = await collectionRightsById(access, id);
    if (!found || !found.rights.see) return "One of those collections was not found.";
    if (!found.rights.addFiles) {
      return `You cannot add files to “${found.collection.name}”. Ask an admin for Full access to it.`;
    }
  }
  return null;
}

/** Which of these collection ids this person may see (one query). */
export async function visibleCollectionIds(access: CollectionAccessor, ids: readonly string[]): Promise<Set<string>> {
  const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)))];
  if (wanted.length === 0) return new Set();
  const { rows } = await db().query<{ id: string; visibility: string; archived_at: string | null; request_id: string | null }>(
    `select c.id::text as id, ${COLLECTION_VISIBILITY_SQL("c")} as visibility,
            to_jsonb(c)->>'archived_at' as archived_at, to_jsonb(c)->>'request_id' as request_id
       from asset_library.collections c
      where c.id = any($1::uuid[])`,
    [wanted],
  );
  return new Set(rows.filter((row) => collectionRights(access, row).see).map((row) => row.id));
}

/**
 * An upload link's collections as this person may see them: the names of the ones they may see,
 * and how many others the link also sends files to (never their names).
 */
export async function linkCollectionsFor<T extends { id: string }>(
  access: CollectionAccessor,
  collections: readonly T[],
): Promise<{ shown: T[]; hidden: number }> {
  const visible = await visibleCollectionIds(access, collections.map((collection) => collection.id));
  const shown = collections.filter((collection) => visible.has(collection.id));
  return { shown, hidden: collections.length - shown.length };
}

/**
 * Saving an upload link's collections: the ones this person cannot see stay on the link (they
 * never saw them, so leaving them out of the list does not remove them).
 */
export async function keepHiddenLinkCollections(
  access: CollectionAccessor,
  submitted: readonly string[],
  existing: readonly string[],
): Promise<string[]> {
  const visible = await visibleCollectionIds(access, existing);
  const kept = existing.filter((id) => !visible.has(id));
  return [...new Set([...submitted, ...kept])];
}

// ---------------------------------------------------------------------------
// Who has access (Collections → Edit → Access, admins)
// ---------------------------------------------------------------------------

export type CollectionMemberRow = {
  userId: string;
  email: string;
  displayName: string | null;
  role: AppRole;
  active: boolean;
  level: CollectionLevel;
  /** False for a Guest or a deactivated account: the row is kept but gives nothing until removed or the role changes. */
  counts: boolean;
  updatedAt: string;
  updatedBy: string;
};

export type CollectionFacilityRow = {
  facilityId: string;
  name: string;
  /** Active people (not Guests) whose profile facility this is. */
  people: number;
  updatedAt: string;
  updatedBy: string;
};

export type CollectionAccessEvent = {
  at: string;
  actor: string;
  words: string;
};

export type CollectionAccessState = {
  ready: boolean;
  visibility: CollectionVisibility;
  members: CollectionMemberRow[];
  facilities: CollectionFacilityRow[];
  /** Active people who see it through View Collections (only while it is open to everyone), not counting admins. */
  general: { count: number; names: string[] };
  /** Active admins with View Collections: they see every collection. */
  admins: number;
  events: CollectionAccessEvent[];
};

const GENERAL_NAMES_MAX = 60;

type PersonRow = { id: string; email: string; role: string; active: boolean; display_name: string | null; grants: { capability: string; effect: string }[] | null };

async function activePeopleWithGrants(): Promise<PersonRow[]> {
  try {
    const { rows } = await db().query<PersonRow>(
      `select u.id::text as id, u.email, u.role::text as role, u.active, to_jsonb(u)->>'display_name' as display_name,
              coalesce((select json_agg(json_build_object('capability', g.capability, 'effect', g.effect))
                          from asset_library.user_access_grants g
                         where g.user_id = u.id and g.effect <> 'default'), '[]'::json) as grants
         from asset_library.app_users u
        where u.active`,
    );
    return rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    const { rows } = await db().query<PersonRow>(
      `select u.id::text as id, u.email, u.role::text as role, u.active, to_jsonb(u)->>'display_name' as display_name, null as grants
         from asset_library.app_users u
        where u.active`,
    );
    return rows;
  }
}

function nameOf(row: { email: string; display_name: string | null }): string {
  const name = row.display_name?.trim();
  return name || row.email.split("@")[0] || row.email;
}

/** Everything the Access panel shows for one collection. */
export async function getCollectionAccessState(collectionId: string): Promise<CollectionAccessState | null> {
  if (!UUID_RE.test(collectionId)) return null;
  const { rows: found } = await db().query<{ visibility: string }>(
    `select ${COLLECTION_VISIBILITY_SQL("c")} as visibility from asset_library.collections c where c.id = $1::uuid`,
    [collectionId],
  );
  if (!found[0]) return null;
  const visibility = storedVisibility(found[0].visibility);
  const people = await activePeopleWithGrants();
  let admins = 0;
  const general: string[] = [];
  for (const row of people) {
    if (!isAppRole(row.role) || row.role === "guest") continue;
    const capabilities = effectiveCapabilities(row.role, row.grants ?? []);
    if (!capabilities.includes("collections")) continue;
    if (row.role === "admin") admins += 1;
    else if (visibility === "everyone") general.push(nameOf(row));
  }
  general.sort((a, b) => a.localeCompare(b));
  const empty: CollectionAccessState = {
    ready: false,
    visibility,
    members: [],
    facilities: [],
    general: { count: general.length, names: general.slice(0, GENERAL_NAMES_MAX) },
    admins,
    events: [],
  };
  try {
    const [members, facilities, events] = await Promise.all([
      db().query<{ user_id: string; email: string; display_name: string | null; role: string; active: boolean; level: string; updated_at: string; updated_by_email: string }>(
        `select m.user_id::text as user_id, u.email, to_jsonb(u)->>'display_name' as display_name,
                u.role::text as role, u.active, m.level, m.updated_at::text as updated_at, m.updated_by_email
           from asset_library.collection_members m
           join asset_library.app_users u on u.id = m.user_id
          where m.collection_id = $1::uuid and m.level in ('viewer', 'full')
          order by lower(coalesce(to_jsonb(u)->>'display_name', u.email)), u.email`,
        [collectionId],
      ),
      db().query<{ facility_id: string; name: string; people: number; updated_at: string; updated_by_email: string }>(
        `select fa.facility_id::text as facility_id, f.name,
                (select count(*)::int from asset_library.app_users u
                  where u.active and u.role <> 'guest'
                    and (to_jsonb(u)->>'facility_id') is not null
                    and (to_jsonb(u)->>'facility_id')::uuid = fa.facility_id) as people,
                fa.updated_at::text as updated_at, fa.updated_by_email
           from asset_library.collection_facility_access fa
           join asset_library.facilities f on f.id = fa.facility_id
          where fa.collection_id = $1::uuid and fa.level = 'viewer'
          order by lower(f.name)`,
        [collectionId],
      ),
      db().query<{ occurred_at: string; actor_email: string; change: "visibility" | "person" | "facility"; subject: string | null; previous_value: string; value: string }>(
        `select e.occurred_at::text as occurred_at, e.actor_email, e.change,
                coalesce(nullif(to_jsonb(u)->>'display_name', ''), e.subject_email, f.name) as subject,
                e.previous_value, e.value
           from asset_library.collection_access_events e
           left join asset_library.app_users u on u.id = e.subject_user_id
           left join asset_library.facilities f on f.id = e.subject_facility_id
          where e.collection_id = $1::uuid
          order by e.occurred_at desc, e.id desc
          limit 12`,
        [collectionId],
      ),
    ]);
    return {
      ...empty,
      ready: true,
      members: members.rows
        .filter((row) => isAppRole(row.role))
        .map((row) => ({
          userId: row.user_id,
          email: row.email,
          displayName: row.display_name?.trim() || null,
          role: row.role as AppRole,
          active: Boolean(row.active),
          level: row.level === "full" ? "full" : "viewer",
          counts: Boolean(row.active),
          updatedAt: row.updated_at,
          updatedBy: row.updated_by_email,
        })),
      facilities: facilities.rows.map((row) => ({
        facilityId: row.facility_id,
        name: row.name,
        people: Number(row.people) || 0,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by_email,
      })),
      events: events.rows.map((row) => ({
        at: row.occurred_at,
        actor: row.actor_email,
        words: accessChangeWords({ kind: row.change, subject: row.subject, from: row.previous_value, to: row.value }),
      })),
    };
  } catch (error) {
    if (isMissingRelation(error)) return empty;
    throw error;
  }
}

export type CollectionPersonOption = { id: string; email: string; name: string; role: AppRole };

/**
 * People an admin can add to a collection, by display name or email: active (Guests included since
 * batch 10-27b item 3) and not already on it. At most `limit`. Used by the Access panel's picker.
 */
export async function searchPeopleForCollection(query: string, collectionId: string, limit = 8): Promise<CollectionPersonOption[]> {
  const text = query.trim().toLowerCase().slice(0, 120);
  if (!text || !UUID_RE.test(collectionId)) return [];
  const sql = (onCollection: string) => `select u.id::text as id, u.email, to_jsonb(u)->>'display_name' as display_name, u.role::text as role
       from asset_library.app_users u
      where u.active
        and (position($1 in lower(u.email)) > 0 or position($1 in lower(coalesce(to_jsonb(u)->>'display_name', ''))) > 0)${onCollection}
      order by (position($1 in lower(coalesce(to_jsonb(u)->>'display_name', ''))) = 1) desc,
               (position($1 in lower(u.email)) = 1) desc,
               lower(coalesce(to_jsonb(u)->>'display_name', u.email)), u.email
      limit $2`;
  const params = [text, Math.max(1, Math.min(20, Math.floor(limit))), collectionId];
  let rows: { id: string; email: string; display_name: string | null; role: string }[];
  try {
    ({ rows } = await db().query<{ id: string; email: string; display_name: string | null; role: string }>(
      sql(`
        and not exists (select 1 from asset_library.collection_members m
                         where m.collection_id = $3::uuid and m.user_id = u.id and m.level in ('viewer', 'full'))`),
      params,
    ));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    ({ rows } = await db().query<{ id: string; email: string; display_name: string | null; role: string }>(sql(" and $3::uuid is not null"), params));
  }
  return rows
    .filter((row) => isAppRole(row.role))
    .map((row) => ({ id: row.id, email: row.email, name: nameOf(row), role: row.role as AppRole }));
}

// ---------------------------------------------------------------------------
// Saving a change (admins). One locked transaction each, with a log row and an Activity row.
// ---------------------------------------------------------------------------

export type CollectionAccessActor = { id: string; email: string };

export type AccessChangeResult = { ok: true; changed: boolean; words: string } | { ok: false; error: string; status: number };

async function inLockedCollection<T>(
  collectionId: string,
  work: (client: PoolClient, collection: { id: string; name: string; request_id: string | null; visibility: CollectionVisibility }) => Promise<T>,
): Promise<T | null> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ id: string; name: string; request_id: string | null; visibility: string }>(
      `select c.id::text as id, c.name, to_jsonb(c)->>'request_id' as request_id, ${COLLECTION_VISIBILITY_SQL("c")} as visibility
         from asset_library.collections c
        where c.id = $1::uuid
        for update`,
      [collectionId],
    );
    if (!rows[0]) {
      await client.query("rollback");
      return null;
    }
    const out = await work(client, { ...rows[0], visibility: storedVisibility(rows[0].visibility) });
    await client.query("commit");
    return out;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error)) throw new CollectionAccessNotReadyError();
    throw error;
  } finally {
    client.release();
  }
}

async function logEvent(
  client: PoolClient,
  input: {
    actor: CollectionAccessActor;
    collectionId: string;
    change: "visibility" | "person" | "facility";
    subjectUserId?: string | null;
    subjectEmail?: string | null;
    subjectFacilityId?: string | null;
    from: string;
    to: string;
  },
): Promise<void> {
  await client.query(
    `insert into asset_library.collection_access_events
       (actor_user_id, actor_email, collection_id, change, subject_user_id, subject_email, subject_facility_id, previous_value, value)
     values ($1::uuid, lower($2), $3::uuid, $4, $5::uuid, $6, $7::uuid, $8, $9)`,
    [
      UUID_RE.test(input.actor.id) ? input.actor.id : null,
      input.actor.email,
      input.collectionId,
      input.change,
      input.subjectUserId ?? null,
      input.subjectEmail ?? null,
      input.subjectFacilityId ?? null,
      input.from,
      input.to,
    ],
  );
}

function auditChange(actor: CollectionAccessActor, collectionId: string, words: string, before: unknown, after: unknown): void {
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "collection.access_change",
    entityType: "collection",
    entityId: collectionId,
    before,
    after,
    summary: buildAuditSummary({ action: "collection.access_change", actorEmail: actor.email, detail: words.slice(0, 160) }),
  });
}

const NOT_FOUND: AccessChangeResult = { ok: false, error: "That collection was not found.", status: 404 };

/** "Who can see this": everyone with View Collections, or only people added to it. */
export async function setCollectionVisibility(input: {
  collectionId: string;
  visibility: CollectionVisibility;
  actor: CollectionAccessActor;
}): Promise<AccessChangeResult> {
  if (!UUID_RE.test(input.collectionId)) return NOT_FOUND;
  const done = await inLockedCollection(input.collectionId, async (client, collection): Promise<AccessChangeResult> => {
    if (collection.request_id) return { ok: false, error: "This collection holds files sent for a request. Change it from the request.", status: 400 };
    // Fails before the migration (no column), which inLockedCollection reports as not ready.
    await client.query(`select visibility from asset_library.collections where id = $1::uuid`, [collection.id]);
    const words = accessChangeWords({ kind: "visibility", from: collection.visibility, to: input.visibility });
    if (collection.visibility === input.visibility) return { ok: true, changed: false, words };
    await client.query(`update asset_library.collections set visibility = $2 where id = $1::uuid`, [collection.id, input.visibility]);
    await logEvent(client, { actor: input.actor, collectionId: collection.id, change: "visibility", from: collection.visibility, to: input.visibility });
    return { ok: true, changed: true, words };
  });
  if (!done) return NOT_FOUND;
  if (done.ok && done.changed) auditChange(input.actor, input.collectionId, done.words, { visibility: done.words }, null);
  return done;
}

/** Adds a person to a collection, changes their level, or removes them (`none`). */
export async function setCollectionMember(input: {
  collectionId: string;
  userId: string;
  level: CollectionLevel | "none";
  actor: CollectionAccessActor;
}): Promise<AccessChangeResult> {
  if (!UUID_RE.test(input.collectionId)) return NOT_FOUND;
  if (!UUID_RE.test(input.userId)) return { ok: false, error: "That person was not found.", status: 404 };
  let guestAdded: string | null = null;
  const done = await inLockedCollection(input.collectionId, async (client, collection): Promise<AccessChangeResult> => {
    const { rows: people } = await client.query<{ id: string; email: string; role: string; active: boolean; display_name: string | null }>(
      `select u.id::text as id, u.email, u.role::text as role, u.active, to_jsonb(u)->>'display_name' as display_name
         from asset_library.app_users u where u.id = $1::uuid`,
      [input.userId],
    );
    const person = people[0];
    const target = person && isAppRole(person.role) ? { role: person.role, active: Boolean(person.active) } : null;
    const refusal = memberChangeRefusal({ target, level: input.level, collection });
    if (refusal) return { ok: false, error: refusal, status: target || input.level === "none" ? 400 : 404 };
    if (!person) return { ok: false, error: "That person was not found.", status: 404 };
    const { rows: current } = await client.query<{ level: string }>(
      `select level from asset_library.collection_members where collection_id = $1::uuid and user_id = $2::uuid for update`,
      [collection.id, person.id],
    );
    const from = current[0]?.level ?? "none";
    const subject = person.display_name?.trim() || person.email;
    const words = accessChangeWords({ kind: "person", subject, from, to: input.level });
    if (from === input.level) return { ok: true, changed: false, words };
    await client.query(
      `insert into asset_library.collection_members (collection_id, user_id, level, updated_by_user_id, updated_by_email)
       values ($1::uuid, $2::uuid, $3, $4::uuid, lower($5))
       on conflict (collection_id, user_id) do update
         set level = excluded.level, updated_at = now(),
             updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
      [collection.id, person.id, input.level, UUID_RE.test(input.actor.id) ? input.actor.id : null, input.actor.email],
    );
    await logEvent(client, {
      actor: input.actor,
      collectionId: collection.id,
      change: "person",
      subjectUserId: person.id,
      subjectEmail: person.email,
      from,
      to: input.level,
    });
    if (person.role === "guest" && from === "none" && input.level !== "none") guestAdded = collection.name;
    return { ok: true, changed: true, words };
  });
  if (!done) return NOT_FOUND;
  if (done.ok && done.changed) {
    auditChange(input.actor, input.collectionId, done.words, null, { person: input.userId, level: input.level });
  }
  // A Guest learns from the bell that a collection was shared with them (batch 10-27b item 3).
  if (guestAdded !== null) await notifyGuestShared({ userId: input.userId, kind: "collection", id: input.collectionId, title: guestAdded });
  return done;
}

/** Lets everyone at a facility open a collection as a viewer, or stops it (`none`). */
export async function setCollectionFacility(input: {
  collectionId: string;
  facilityId: string;
  level: "viewer" | "none";
  actor: CollectionAccessActor;
}): Promise<AccessChangeResult> {
  if (!UUID_RE.test(input.collectionId)) return NOT_FOUND;
  if (!UUID_RE.test(input.facilityId)) return { ok: false, error: "That facility was not found.", status: 404 };
  const done = await inLockedCollection(input.collectionId, async (client, collection): Promise<AccessChangeResult> => {
    const { rows: facilities } = await client.query<{ id: string; name: string }>(
      `select id::text as id, name from asset_library.facilities where id = $1::uuid`,
      [input.facilityId],
    );
    const facility = facilities[0] ?? null;
    const refusal = facilityChangeRefusal({ facility, collection });
    if (refusal || !facility) return { ok: false, error: refusal ?? "That facility was not found.", status: facility ? 400 : 404 };
    const { rows: current } = await client.query<{ level: string }>(
      `select level from asset_library.collection_facility_access where collection_id = $1::uuid and facility_id = $2::uuid for update`,
      [collection.id, facility.id],
    );
    const from = current[0]?.level ?? "none";
    const words = accessChangeWords({ kind: "facility", subject: `everyone at ${facility.name}`, from, to: input.level });
    if (from === input.level) return { ok: true, changed: false, words };
    await client.query(
      `insert into asset_library.collection_facility_access (collection_id, facility_id, level, updated_by_user_id, updated_by_email)
       values ($1::uuid, $2::uuid, $3, $4::uuid, lower($5))
       on conflict (collection_id, facility_id) do update
         set level = excluded.level, updated_at = now(),
             updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
      [collection.id, facility.id, input.level, UUID_RE.test(input.actor.id) ? input.actor.id : null, input.actor.email],
    );
    await logEvent(client, { actor: input.actor, collectionId: collection.id, change: "facility", subjectFacilityId: facility.id, from, to: input.level });
    return { ok: true, changed: true, words };
  });
  if (!done) return NOT_FOUND;
  if (done.ok && done.changed) {
    auditChange(input.actor, input.collectionId, done.words, null, { facility: input.facilityId, level: input.level });
  }
  return done;
}
