import "server-only";

import { buildAuditSummary, logAudit } from "./audit";
import { isAppRole, LAST_ADMIN_ERROR, lastAdminChangeBlocked, type AppRole } from "./auth-rules";
import {
  CAPABILITIES,
  CAPABILITY_INFO,
  GRANT_STATE_WORD,
  LAST_FULL_ADMIN_ERROR,
  ROLE_DEFAULT_REVOKES_ALLOWED,
  effectiveCapabilities,
  grantChangeRefusal,
  grantsThatCount,
  isCapability,
  isGrantState,
  lastFullAdminBlocked,
  planAccessChange,
  stateFor,
  type AccessGrant,
  type Capability,
  type GrantState,
} from "./access-grant-rules";
import type { PoolClient } from "pg";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

/**
 * Per-person access grants: reading them for permission checks, and the one code path that saves
 * them (Admin → Access). Rules live in lib/access-grant-rules.ts.
 *
 * Before 20261024120000_access_grants.sql is applied there are no grant tables: everyone reads as
 * having no grants (their role's defaults, as before), and saving says to apply the migration.
 */

export type GrantRow = { capability: string; effect: string };

export const GRANTS_MIGRATION_MESSAGE =
  "Access grants are not in the database yet. Apply the access grants migration (20261024120000_access_grants.sql), then try again.";

/** Whether the access grant tables exist (the migration has been applied). */
export async function accessGrantsReady(): Promise<boolean> {
  try {
    await db().query(`select 1 from asset_library.user_access_grants limit 1`);
    await db().query(`select 1 from asset_library.access_grant_events limit 1`);
    return true;
  } catch (error) {
    if (isMissingRelation(error)) return false;
    throw error;
  }
}

/** Grant rows that are not "default", for one person. [] before the migration. */
export async function loadGrantRows(userId: string): Promise<GrantRow[]> {
  try {
    const { rows } = await db().query<GrantRow>(
      `select capability, effect
         from asset_library.user_access_grants
        where user_id = $1 and effect <> 'default'`,
      [userId],
    );
    return rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** Grant rows for many people, keyed by user id. Missing people have none. */
export async function loadGrantRowsFor(userIds: readonly string[]): Promise<Map<string, GrantRow[]>> {
  const out = new Map<string, GrantRow[]>();
  if (userIds.length === 0) return out;
  try {
    const { rows } = await db().query<GrantRow & { user_id: string }>(
      `select user_id::text as user_id, capability, effect
         from asset_library.user_access_grants
        where user_id = any($1::uuid[]) and effect <> 'default'`,
      [userIds],
    );
    for (const row of rows) {
      const list = out.get(row.user_id) ?? [];
      list.push({ capability: row.capability, effect: row.effect });
      out.set(row.user_id, list);
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return out;
}

export type PersonAccess = {
  id: string;
  email: string;
  role: AppRole;
  active: boolean;
  last_sign_in_at: string | null;
  /** The name they go by, when set (Review page fixes, item 11). Read on the Access list. */
  display_name?: string | null;
  /** Stored state per capability ("default" when nothing is stored). */
  states: Record<Capability, GrantState>;
  /** What the person can do right now (role defaults plus grants that count). */
  capabilities: Capability[];
  /** The stored changes that count right now (additions, and removals while they are allowed). */
  changes: AccessGrant[];
};

function statesFrom(rows: readonly GrantRow[]): Record<Capability, GrantState> {
  const states = Object.fromEntries(CAPABILITIES.map((capability) => [capability, "default"])) as Record<Capability, GrantState>;
  for (const row of rows) {
    if (isCapability(row.capability) && isGrantState(row.effect)) states[row.capability] = row.effect;
  }
  return states;
}

type UserRow = { id: string; email: string; role: string; active: boolean; last_sign_in_at: string | null; display_name?: string | null };

function toPerson(row: UserRow, rows: readonly GrantRow[]): PersonAccess | null {
  if (!isAppRole(row.role)) return null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    active: row.active,
    last_sign_in_at: row.last_sign_in_at,
    display_name: row.display_name?.trim() || null,
    states: statesFrom(rows),
    capabilities: effectiveCapabilities(row.role, rows),
    changes: grantsThatCount(row.role, rows),
  };
}

export type PeopleAccessPage = {
  people: PersonAccess[];
  hasMore: boolean;
  /** Everyone (the "Everyone (N)" choice). */
  everyone: number;
  /** People whose access differs from their role (the "Changed from their role (N)" choice). */
  changed: number;
};

const PERSON_COLUMNS = `u.id::text as id, u.email, u.role::text as role, u.active, u.last_sign_in_at::text as last_sign_in_at,
            to_jsonb(u)->>'display_name' as display_name`;

/** `q` (lowercase) found in the email or the display name, as the Access list's search. */
function personMatches(person: { email: string; display_name?: string | null }, q: string): boolean {
  return !q || person.email.includes(q) || (person.display_name ?? "").toLowerCase().includes(q);
}

/**
 * One screen of Admin → Access (Nov 12, 2026 speed list, item 12): people whose email or display
 * name holds `q`, by email, `limit` from `offset`, searched on the server. "Changed from their
 * role" lists everyone with a stored change that counts (a short list, read whole). Each person's
 * grants are read for the people on this screen only.
 */
export async function listPeopleAccessPage(input: {
  q: string;
  changedOnly: boolean;
  offset: number;
  limit: number;
}): Promise<PeopleAccessPage> {
  const q = input.q.trim().toLowerCase();
  const limit = Math.max(1, Math.min(Math.floor(input.limit), 500));
  const offset = Math.max(0, Math.min(Math.floor(input.offset), 100_000));
  // Candidates for "changed": people with any stored addition or removal (grantsThatCount decides).
  let candidateRows: UserRow[] = [];
  try {
    ({ rows: candidateRows } = await db().query<UserRow>(
      `select ${PERSON_COLUMNS}
         from asset_library.app_users u
        where exists (
          select 1 from asset_library.user_access_grants g where g.user_id = u.id and g.effect <> 'default'
        )
        order by u.email`,
    ));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  const candidateGrants = await loadGrantRowsFor(candidateRows.map((row) => row.id));
  const changedPeople = candidateRows
    .map((row) => toPerson(row, candidateGrants.get(row.id) ?? []))
    .filter((person): person is PersonAccess => person !== null && person.changes.length > 0);
  const counted = await db().query<{ n: number }>(`select count(*)::int as n from asset_library.app_users`);
  const everyone = counted.rows[0]?.n ?? 0;
  if (input.changedOnly) {
    const matching = changedPeople.filter((person) => personMatches(person, q));
    return { people: matching.slice(offset, offset + limit), hasMore: matching.length > offset + limit, everyone, changed: changedPeople.length };
  }
  const params: unknown[] = [];
  let where = "";
  if (q) {
    params.push(q);
    where = `where position($1 in lower(u.email)) > 0
               or position($1 in lower(coalesce(to_jsonb(u)->>'display_name', ''))) > 0`;
  }
  const { rows } = await db().query<UserRow>(
    `select ${PERSON_COLUMNS}
       from asset_library.app_users u
       ${where}
      order by u.email, u.id
      limit ${limit + 1}${offset > 0 ? ` offset ${offset}` : ""}`,
    params,
  );
  const page = rows.slice(0, limit);
  const grants = await loadGrantRowsFor(page.map((row) => row.id));
  return {
    people: page.map((row) => toPerson(row, grants.get(row.id) ?? [])).filter((row): row is PersonAccess => row !== null),
    hasMore: rows.length > limit,
    everyone,
    changed: changedPeople.length,
  };
}

export async function getPersonAccess(userId: string): Promise<PersonAccess | null> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const { rows } = await db().query<UserRow>(
    `select id::text as id, email, role::text as role, active, last_sign_in_at::text as last_sign_in_at
       from asset_library.app_users
      where id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) return null;
  return toPerson(row, await loadGrantRows(row.id));
}

/** Active people who can do `capability` right now (notification recipients, request assignees). */
export async function activeUsersWithCapability(capability: Capability): Promise<{ id: string; email: string }[]> {
  const { rows } = await db().query<UserRow>(
    `select id::text as id, email, role::text as role, active, null::text as last_sign_in_at
       from asset_library.app_users
      where active
      order by email`,
  );
  const grants = await loadGrantRowsFor(rows.map((row) => row.id));
  return rows
    .filter((row) => isAppRole(row.role) && effectiveCapabilities(row.role, grants.get(row.id) ?? []).includes(capability))
    .map((row) => ({ id: row.id, email: row.email }));
}

export type GrantEvent = {
  id: string;
  occurred_at: string;
  actor_email: string;
  target_user_id: string;
  target_email: string;
  target_role: string;
  capability: string;
  previous_effect: GrantState;
  effect: GrantState;
};

/** Newest first. One person's changes, or everyone's. [] before the migration. */
export async function listGrantEvents(input: { targetUserId?: string; limit?: number } = {}): Promise<GrantEvent[]> {
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 500);
  try {
    const { rows } = await db().query<GrantEvent>(
      `select id::text as id, occurred_at::text as occurred_at, actor_email, target_user_id::text as target_user_id,
              target_email, target_role, capability, previous_effect, effect
         from asset_library.access_grant_events
        where ($1::uuid is null or target_user_id = $1::uuid)
        order by occurred_at desc, id desc
        limit $2`,
      [input.targetUserId ?? null, limit],
    );
    return rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

export type GrantActor = { id: string; email: string };

export type GrantSaveResult =
  | { ok: true; changed: { capability: Capability; from: GrantState; to: GrantState }[] }
  | { ok: false; error: string; status: 400 | 404 | 409 | 503 };

type Queryable = Pick<PoolClient, "query">;

/**
 * Active admins with every admin right: no removal that counts. With removals switched off every
 * active admin has full rights.
 */
export async function countFullAdmins(client: Queryable): Promise<number> {
  if (!ROLE_DEFAULT_REVOKES_ALLOWED) {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from asset_library.app_users where role = 'admin' and active`,
    );
    return rows[0]?.n ?? 0;
  }
  const { rows } = await client.query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.app_users u
      where u.role = 'admin' and u.active
        and not exists (
          select 1 from asset_library.user_access_grants g
           where g.user_id = u.id and g.effect = 'remove' and g.capability = any($1::text[])
        )`,
    [[...CAPABILITIES]],
  );
  return rows[0]?.n ?? 0;
}

/** Removals that count for one person (inside a transaction). */
export async function countRemovals(client: Queryable, userId: string, role: AppRole): Promise<number> {
  const { rows } = await client.query<GrantRow>(
    `select capability, effect from asset_library.user_access_grants where user_id = $1 and effect = 'remove'`,
    [userId],
  );
  return grantsThatCount(role, rows).filter((grant) => grant.effect === "remove").length;
}

/**
 * Saves what one person should be able to do (`wanted`: capability → on/off; capabilities not
 * named keep their stored state). In one transaction it locks the active admins and the person,
 * refuses changes that are not allowed (Guests, removals while they are switched off, or leaving no
 * active admin with full rights), writes the rows, and appends one access_grant_events row per
 * change. Also writes a user.access_change row to Activity.
 */
export async function saveAccessGrants(input: {
  targetUserId: string;
  wanted: Partial<Record<Capability, boolean>>;
  actor: GrantActor;
}): Promise<GrantSaveResult> {
  const { targetUserId, actor } = input;
  if (!/^[0-9a-f-]{36}$/i.test(targetUserId)) return { ok: false, error: "That person was not found.", status: 404 };
  const client = await db().connect();
  let committed = false;
  let target: { email: string; role: AppRole } | null = null;
  const changed: { capability: Capability; from: GrantState; to: GrantState }[] = [];
  try {
    await client.query("begin");
    await client.query(`select id from asset_library.app_users where role = 'admin' and active order by id for update`);
    const { rows } = await client.query<{ email: string; role: string; active: boolean }>(
      `select email, role::text as role, active from asset_library.app_users where id = $1 for update`,
      [targetUserId],
    );
    const row = rows[0];
    if (!row || !isAppRole(row.role)) {
      await client.query("rollback");
      return { ok: false, error: "That person was not found.", status: 404 };
    }
    target = { email: row.email, role: row.role };
    const role = row.role;
    const stored = await client.query<GrantRow>(
      `select capability, effect from asset_library.user_access_grants where user_id = $1`,
      [targetUserId],
    );
    const before = statesFrom(stored.rows);

    for (const capability of CAPABILITIES) {
      const wanted = input.wanted[capability];
      if (wanted === undefined) continue;
      const next = stateFor(role, capability, wanted);
      if (next === before[capability]) continue;
      const refusal = grantChangeRefusal({ role, capability, next });
      if (refusal) {
        await client.query("rollback");
        return { ok: false, error: refusal, status: 400 };
      }
      changed.push({ capability, from: before[capability], to: next });
    }
    if (changed.length === 0) {
      await client.query("rollback");
      return { ok: true, changed: [] };
    }

    if (role === "admin" && row.active) {
      const removalsBefore = grantsThatCount(role, stored.rows).filter((grant) => grant.effect === "remove").length;
      const afterRows = CAPABILITIES.map((capability) => ({
        capability,
        effect: changed.find((change) => change.capability === capability)?.to ?? before[capability],
      }));
      const removalsAfter = grantsThatCount(role, afterRows).filter((grant) => grant.effect === "remove").length;
      const fullAdmins = await countFullAdmins(client);
      if (lastFullAdminBlocked({ targetIsFullAdmin: removalsBefore === 0, staysFullAdmin: removalsAfter === 0, fullAdmins })) {
        await client.query("rollback");
        return { ok: false, error: LAST_FULL_ADMIN_ERROR, status: 409 };
      }
    }

    for (const change of changed) {
      await client.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_at, updated_by_user_id, updated_by_email)
         values ($1, $2, $3, now(), $4, $5)
         on conflict (user_id, capability) do update
           set effect = excluded.effect, updated_at = now(),
               updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
        [targetUserId, change.capability, change.to, actor.id, actor.email],
      );
      await client.query(
        `insert into asset_library.access_grant_events
           (actor_user_id, actor_email, target_user_id, target_email, target_role, capability, previous_effect, effect)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [actor.id, actor.email, targetUserId, row.email, role, change.capability, change.from, change.to],
      );
    }
    await client.query("commit");
    committed = true;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error)) return { ok: false, error: GRANTS_MIGRATION_MESSAGE, status: 503 };
    throw error;
  } finally {
    client.release();
  }

  if (committed && target && changed.length > 0) {
    const detail = changed
      .map((change) => `${CAPABILITY_INFO[change.capability].label}: ${GRANT_STATE_WORD[change.to].toLowerCase()}`)
      .join("; ");
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "user.access_change",
      entityType: "user",
      entityId: targetUserId,
      before: Object.fromEntries(changed.map((change) => [change.capability, change.from])),
      after: Object.fromEntries(changed.map((change) => [change.capability, change.to])),
      summary: buildAuditSummary({ action: "user.access_change", actorEmail: actor.email, detail: `${target.email}: ${detail}` }),
    });
  }
  return { ok: true, changed };
}

export type RoleAccessSaveResult =
  | {
      ok: true;
      roleChanged: boolean;
      fromRole: AppRole;
      toRole: AppRole;
      changed: { capability: Capability; from: GrantState; to: GrantState }[];
      final: Capability[];
    }
  | { ok: false; error: string; status: 400 | 403 | 404 | 409 | 503 };

export const ACCESS_CHANGED_MESSAGE =
  "This person's access changed since you opened the page. Reload the page and try again.";

/**
 * Admin → Access → one person, with the confirmation (decisions of Oct 25, 2026, item 6): a new
 * role and the access the admin ticked, then the confirmation's choices (rights on the "lose" list
 * kept, rights on the "gain" list not given). Everything is worked out again here from the database
 * (planAccessChange), never taken from the browser's lists: `keep` and `decline` only count for
 * rights on the lists this plan makes, and locked choices are ignored.
 *
 * `expectedBefore` is what the page showed the person can do now; if the database says otherwise
 * the save is refused (409) so an admin never confirms a stale picture.
 *
 * In one transaction it locks the active admins and the person, refuses the Guest role while it is
 * turned off, demoting the last active admin, and leaving no active admin with full rights; then it
 * saves the role and every grant row whose state changes, and appends one access_grant_events row
 * per changed capability (with the new role). Writes user.role_change and user.access_change to
 * Activity. The caller checks that the actor is an admin.
 */
export async function saveRoleAndAccess(input: {
  targetUserId: string;
  role: unknown;
  ticked: readonly string[] | null;
  keep: readonly string[];
  decline: readonly string[];
  expectedBefore?: readonly string[] | null;
  actor: GrantActor;
}): Promise<RoleAccessSaveResult> {
  const { targetUserId, actor } = input;
  if (!/^[0-9a-f-]{36}$/i.test(targetUserId)) return { ok: false, error: "That person was not found.", status: 404 };
  const roleText = typeof input.role === "string" ? input.role : "";
  if (!isAppRole(roleText)) return { ok: false, error: "Pick a role.", status: 400 };
  const toRole: AppRole = roleText;
  const ticked = input.ticked ? input.ticked.filter(isCapability) : null;
  if (toRole === "guest") {
    const { getFeatureFlags, guestRoleEnabled } = await import("./feature-flags");
    if (!guestRoleEnabled(await getFeatureFlags())) {
      const current = await db().query<{ role: string }>(`select role::text as role from asset_library.app_users where id = $1`, [targetUserId]);
      if (current.rows[0] && current.rows[0].role !== "guest") return { ok: false, error: "The Guest role is turned off.", status: 400 };
    }
  }
  const client = await db().connect();
  let result: RoleAccessSaveResult | null = null;
  let target: { email: string; fromRole: AppRole } | null = null;
  try {
    await client.query("begin");
    await client.query(`select id from asset_library.app_users where role = 'admin' and active order by id for update`);
    const { rows } = await client.query<{ email: string; role: string; active: boolean }>(
      `select email, role::text as role, active from asset_library.app_users where id = $1 for update`,
      [targetUserId],
    );
    const row = rows[0];
    if (!row || !isAppRole(row.role)) {
      await client.query("rollback");
      return { ok: false, error: "That person was not found.", status: 404 };
    }
    const fromRole = row.role;
    target = { email: row.email, fromRole };
    const stored = await client.query<GrantRow>(
      `select capability, effect from asset_library.user_access_grants where user_id = $1`,
      [targetUserId],
    );
    const beforeStates = statesFrom(stored.rows);
    const plan = planAccessChange({
      fromRole,
      fromRows: stored.rows,
      toRole,
      ticked,
      keep: input.keep,
      decline: input.decline,
    });
    if (input.expectedBefore) {
      const expected = [...new Set(input.expectedBefore.filter(isCapability))].sort().join(",");
      if (expected !== [...plan.before].sort().join(",")) {
        await client.query("rollback");
        return { ok: false, error: ACCESS_CHANGED_MESSAGE, status: 409 };
      }
    }
    const changed: { capability: Capability; from: GrantState; to: GrantState }[] = [];
    for (const capability of CAPABILITIES) {
      const next = plan.states[capability];
      if (next === beforeStates[capability]) continue;
      // A stored state that the new role cannot use is reset to "default", which is always allowed.
      const refusal = next === "default" ? null : grantChangeRefusal({ role: toRole, capability, next });
      if (refusal) {
        await client.query("rollback");
        return { ok: false, error: refusal, status: 400 };
      }
      changed.push({ capability, from: beforeStates[capability], to: next });
    }
    const roleChanged = fromRole !== toRole;
    if (!roleChanged && changed.length === 0) {
      await client.query("rollback");
      return { ok: true, roleChanged: false, fromRole, toRole, changed: [], final: plan.final };
    }

    // Safeguards: the last active admin keeps the role, and one active admin keeps every right.
    const { rows: adminCount } = await client.query<{ n: number }>(
      `select count(*)::int as n from asset_library.app_users where role = 'admin' and active`,
    );
    if (
      lastAdminChangeBlocked({
        target: { role: fromRole, active: row.active },
        next: { role: toRole, active: row.active },
        activeAdminCount: adminCount[0]?.n ?? 0,
      })
    ) {
      await client.query("rollback");
      return { ok: false, error: LAST_ADMIN_ERROR, status: 409 };
    }
    if (fromRole === "admin" && row.active) {
      const removalsBefore = grantsThatCount(fromRole, stored.rows).filter((grant) => grant.effect === "remove").length;
      const afterRows = CAPABILITIES.map((capability) => ({ capability, effect: plan.states[capability] }));
      const removalsAfter = grantsThatCount(toRole, afterRows).filter((grant) => grant.effect === "remove").length;
      const fullAdmins = await countFullAdmins(client);
      if (
        lastFullAdminBlocked({
          targetIsFullAdmin: removalsBefore === 0,
          staysFullAdmin: toRole === "admin" && removalsAfter === 0,
          fullAdmins,
        })
      ) {
        await client.query("rollback");
        return { ok: false, error: LAST_FULL_ADMIN_ERROR, status: 409 };
      }
    }

    if (roleChanged) {
      await client.query(`update asset_library.app_users set role = $1 where id = $2`, [toRole, targetUserId]);
    }
    for (const change of changed) {
      await client.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_at, updated_by_user_id, updated_by_email)
         values ($1, $2, $3, now(), $4, $5)
         on conflict (user_id, capability) do update
           set effect = excluded.effect, updated_at = now(),
               updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
        [targetUserId, change.capability, change.to, actor.id, actor.email],
      );
      await client.query(
        `insert into asset_library.access_grant_events
           (actor_user_id, actor_email, target_user_id, target_email, target_role, capability, previous_effect, effect)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [actor.id, actor.email, targetUserId, row.email, toRole, change.capability, change.from, change.to],
      );
    }
    await client.query("commit");
    result = { ok: true, roleChanged, fromRole, toRole, changed, final: plan.final };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error)) return { ok: false, error: GRANTS_MIGRATION_MESSAGE, status: 503 };
    throw error;
  } finally {
    client.release();
  }

  if (result.ok && target) {
    if (result.roleChanged) {
      logAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: "user.role_change",
        entityType: "user",
        entityId: targetUserId,
        before: { role: result.fromRole },
        after: { role: result.toRole },
        summary: buildAuditSummary({
          action: "user.role_change",
          actorEmail: actor.email,
          detail: `${target.email} ${result.fromRole} → ${result.toRole}`,
        }),
      });
    }
    if (result.changed.length > 0) {
      const detail = result.changed
        .map((change) => `${CAPABILITY_INFO[change.capability].label}: ${GRANT_STATE_WORD[change.to].toLowerCase()}`)
        .join("; ");
      logAudit({
        actorUserId: actor.id,
        actorEmail: actor.email,
        action: "user.access_change",
        entityType: "user",
        entityId: targetUserId,
        before: Object.fromEntries(result.changed.map((change) => [change.capability, change.from])),
        after: Object.fromEntries(result.changed.map((change) => [change.capability, change.to])),
        summary: buildAuditSummary({ action: "user.access_change", actorEmail: actor.email, detail: `${target.email}: ${detail}` }),
      });
    }
  }
  return result;
}
