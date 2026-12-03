import "server-only";

import { buildAuditSummary, logAudit } from "./audit";
import {
  LAST_ADMIN_ERROR,
  isAppRole,
  lastAdminChangeBlocked,
  normalizeAuthEmail,
  normalizeDomain,
  type AppRole,
} from "./auth-rules";
import { db } from "./db";
import { getFeatureFlags, guestRoleEnabled } from "./feature-flags";
import { LAST_FULL_ADMIN_ERROR, lastFullAdminBlocked } from "./access-grant-rules";
import { countFullAdmins, countRemovals } from "./access-grants";
import { isMissingRelation } from "./pg-errors";

/**
 * People, invites, and sign-in domains: the one code path behind Settings → Users & access and
 * the AI connector's Admin tools. Every rule lives here (last active admin, Guest toggle, an
 * invite only for someone without an account), and so does the Activity row.
 */

export type AdminActor = { id: string; email: string };

export type AppUserRow = {
  id: string;
  email: string;
  role: AppRole;
  active: boolean;
  last_sign_in_at: string | null;
  created_at: string | null;
};

export type InviteRow = { email: string; role: AppRole; invited_by: string | null; created_at: string | null };

export type AdminResult = { ok: true; message: string } | { ok: false; error: string };

export async function listAppUsers(): Promise<AppUserRow[]> {
  const { rows } = await db().query<AppUserRow>(
    `select id::text as id, email, role::text as role, active,
            last_sign_in_at::text as last_sign_in_at, created_at::text as created_at
       from asset_library.app_users
      order by email`,
  );
  return rows.filter((row) => isAppRole(row.role));
}

export async function getAppUser(idOrEmail: string): Promise<AppUserRow | null> {
  const value = idOrEmail.trim();
  const email = normalizeAuthEmail(value);
  const { rows } = await db().query<AppUserRow>(
    `select id::text as id, email, role::text as role, active,
            last_sign_in_at::text as last_sign_in_at, created_at::text as created_at
       from asset_library.app_users
      where ${email ? "email = $1" : "id::text = $1"}`,
    [email ?? value.toLowerCase()],
  );
  const row = rows[0];
  return row && isAppRole(row.role) ? row : null;
}

export async function listInvites(): Promise<InviteRow[]> {
  const { rows } = await db().query<InviteRow>(
    `select email, role::text as role, invited_by, created_at::text as created_at
       from asset_library.user_invites
      order by email`,
  );
  return rows.filter((row) => isAppRole(row.role));
}

export async function findInvite(email: string): Promise<InviteRow | null> {
  const { rows } = await db().query<InviteRow>(
    `select email, role::text as role, invited_by, created_at::text as created_at
       from asset_library.user_invites
      where email = $1`,
    [email],
  );
  const row = rows[0];
  return row && isAppRole(row.role) ? row : null;
}

/**
 * Role and sign-in for one person, as Settings → Users saves them. In one transaction it locks the
 * active admins and the person, then refuses to demote or deactivate the last active admin, or the
 * last active admin with full admin rights (no access grant taken away; lib/access-grant-rules.ts).
 * Writes user.role_change / user.deactivate / user.reactivate to Activity.
 */
export async function changeUserAccess(input: {
  id: string;
  role: AppRole;
  active: boolean;
  actor: AdminActor;
}): Promise<AdminResult> {
  const { id, role, active, actor } = input;
  if (!isAppRole(role)) return { ok: false, error: "Pick a role." };
  if (role === "guest" && !guestRoleEnabled(await getFeatureFlags())) {
    const current = await db().query<{ role: string }>(
      `select role::text as role from asset_library.app_users where id::text = $1`,
      [id],
    );
    if (current.rows[0]?.role !== "guest") return { ok: false, error: "The Guest role is turned off." };
  }

  const client = await db().connect();
  let message: string | null = null;
  let target: { role: string; active: boolean; email: string } | undefined;
  try {
    await client.query("begin");
    await client.query(`select id from asset_library.app_users where role = 'admin' and active for update`);
    const { rows } = await client.query<{ role: string; active: boolean; email: string }>(
      `select role::text as role, active, email from asset_library.app_users where id::text = $1 for update`,
      [id],
    );
    target = rows[0];
    if (!target || !isAppRole(target.role)) {
      message = "That user was not found.";
    } else {
      const { rows: countRows } = await client.query<{ n: number }>(
        `select count(*)::int as n from asset_library.app_users where role = 'admin' and active`,
      );
      if (
        lastAdminChangeBlocked({
          target: { role: target.role, active: target.active },
          next: { role, active },
          activeAdminCount: countRows[0]?.n ?? 0,
        })
      ) {
        message = LAST_ADMIN_ERROR;
      } else if (target.role === "admin" && target.active && !(role === "admin" && active)) {
        // Grants are read inside a savepoint: before the access grants migration there are none.
        await client.query("savepoint full_admins");
        try {
          const removals = await countRemovals(client, id, target.role);
          const fullAdmins = await countFullAdmins(client);
          await client.query("release savepoint full_admins");
          if (lastFullAdminBlocked({ targetIsFullAdmin: removals === 0, staysFullAdmin: false, fullAdmins })) {
            message = LAST_FULL_ADMIN_ERROR;
          }
        } catch (error) {
          if (!isMissingRelation(error)) throw error;
          await client.query("rollback to savepoint full_admins");
        }
      }
    }
    if (message) {
      await client.query("rollback");
    } else {
      await client.query(`update asset_library.app_users set role = $1, active = $2 where id::text = $3`, [role, active, id]);
      await client.query("commit");
    }
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  if (message || !target) return { ok: false, error: message ?? "That user was not found." };

  if (target.role !== role) {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "user.role_change",
      entityType: "user",
      entityId: id,
      before: { role: target.role },
      after: { role },
      summary: buildAuditSummary({ action: "user.role_change", actorEmail: actor.email, detail: `${target.email} ${target.role} → ${role}` }),
    });
  }
  if (target.active !== active) {
    const action = active ? "user.reactivate" : "user.deactivate";
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action,
      entityType: "user",
      entityId: id,
      summary: buildAuditSummary({ action, actorEmail: actor.email, detail: target.email }),
    });
  }
  return { ok: true, message: "Saved" };
}

/** Pre-approve an email with a role (Settings → Users → Pre-approve email). */
export async function createInvite(input: { email: string; role: AppRole; actor: AdminActor }): Promise<AdminResult> {
  const email = normalizeAuthEmail(input.email);
  if (!email) return { ok: false, error: "Enter an email address." };
  if (!isAppRole(input.role)) return { ok: false, error: "Pick a role." };
  if (input.role === "guest" && !guestRoleEnabled(await getFeatureFlags())) {
    return { ok: false, error: "The Guest role is turned off." };
  }
  const existing = await db().query(`select 1 from asset_library.app_users where email = $1`, [email]);
  if ((existing.rowCount ?? 0) > 0) {
    return { ok: false, error: "That person already has an account. Change their role in the users list." };
  }
  await db().query(
    `insert into asset_library.user_invites (email, role, invited_by)
     values ($1, $2, $3)
     on conflict (email) do update
       set role = excluded.role, invited_by = excluded.invited_by`,
    [email, input.role, input.actor.email],
  );
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "invite.create",
    entityType: "user",
    entityId: email,
    after: { role: input.role },
    summary: buildAuditSummary({ action: "invite.create", actorEmail: input.actor.email, detail: `${email} as ${input.role}` }),
  });
  return { ok: true, message: "Email pre-approved" };
}

export async function removeInvite(input: { email: string; actor: AdminActor }): Promise<AdminResult> {
  const email = normalizeAuthEmail(input.email);
  if (!email) return { ok: false, error: "That invite is not valid." };
  await db().query(`delete from asset_library.user_invites where email = $1`, [email]);
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "invite.delete",
    entityType: "user",
    entityId: email,
    summary: buildAuditSummary({ action: "invite.delete", actorEmail: input.actor.email, detail: email }),
  });
  return { ok: true, message: "Removed" };
}

export async function addAllowedDomain(input: { domain: string; actor: AdminActor }): Promise<AdminResult> {
  const domain = normalizeDomain(input.domain);
  if (!domain) return { ok: false, error: "Enter a domain like autumnhc.net." };
  const inserted = await db().query(
    `insert into asset_library.allowed_domains (domain) values ($1) on conflict (domain) do nothing`,
    [domain],
  );
  if ((inserted.rowCount ?? 0) === 0) return { ok: true, message: "That domain is already allowed." };
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "domain.add",
    entityType: "setting",
    entityId: domain,
    summary: buildAuditSummary({ action: "domain.add", actorEmail: input.actor.email, detail: domain }),
  });
  return { ok: true, message: "Domain added" };
}

export async function removeAllowedDomain(input: { domain: string; actor: AdminActor }): Promise<AdminResult> {
  const domain = normalizeDomain(input.domain);
  if (!domain) return { ok: false, error: "That domain is not valid." };
  const removed = await db().query(`delete from asset_library.allowed_domains where domain = $1`, [domain]);
  if ((removed.rowCount ?? 0) > 0) {
    logAudit({
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      action: "domain.remove",
      entityType: "setting",
      entityId: domain,
      summary: buildAuditSummary({ action: "domain.remove", actorEmail: input.actor.email, detail: domain }),
    });
  }
  return { ok: true, message: "Removed" };
}

/** The facility on someone's profile, or null. Null too before 20261025120100 is applied. */
export async function getUserFacility(userId: string): Promise<{ id: string; name: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  try {
    const { rows } = await db().query<{ id: string; name: string }>(
      `select f.id::text as id, f.name
         from asset_library.app_users u
         join asset_library.facilities f on f.id = u.facility_id
        where u.id = $1::uuid`,
      [userId],
    );
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingColumn(error) || isMissingRelation(error)) return null;
    throw error;
  }
}

function isMissingColumn(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && String((error as { code: unknown }).code) === "42703";
}

/** Whether app_users.facility_id exists (20261025120100_user_profile_facility.sql applied). */
export async function profileFacilityReady(): Promise<boolean> {
  try {
    await db().query(`select facility_id from asset_library.app_users limit 1`);
    return true;
  } catch (error) {
    if (isMissingColumn(error)) return false;
    throw error;
  }
}

export const PROFILE_FACILITY_MIGRATION_MESSAGE =
  "Profile facilities are not in the database yet. Apply 20261025120100_user_profile_facility.sql, then try again.";

/**
 * Sets (or clears, with null) the Facility on one person's profile. Admins only: the caller checks
 * the role (Admin → Access). The facility must exist. Writes user.profile_facility to Activity.
 * Ranking and suggestion caches on this server are cleared so the change shows at once here; other
 * servers pick it up within five minutes.
 */
export async function setUserFacility(input: {
  userId: string;
  facilityId: string | null;
  actor: AdminActor;
}): Promise<AdminResult> {
  const { userId, actor } = input;
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return { ok: false, error: "That person was not found." };
  const facilityId = input.facilityId?.trim() || null;
  if (facilityId && !/^[0-9a-f-]{36}$/i.test(facilityId)) return { ok: false, error: "Pick a facility from the list." };
  let before: { email: string; facility: string | null; facilityName: string | null } | null = null;
  let facilityName: string | null = null;
  try {
    const { rows } = await db().query<{ email: string; facility_id: string | null; name: string | null }>(
      `select u.email, u.facility_id::text as facility_id, f.name
         from asset_library.app_users u
         left join asset_library.facilities f on f.id = u.facility_id
        where u.id = $1::uuid`,
      [userId],
    );
    const row = rows[0];
    if (!row) return { ok: false, error: "That person was not found." };
    before = { email: row.email, facility: row.facility_id, facilityName: row.name };
    if (facilityId) {
      const found = await db().query<{ name: string }>(`select name from asset_library.facilities where id = $1::uuid`, [facilityId]);
      if (!found.rows[0]) return { ok: false, error: "Pick a facility from the list." };
      facilityName = found.rows[0].name;
    }
    if ((before.facility ?? null) === facilityId) return { ok: true, message: "No changes." };
    await db().query(`update asset_library.app_users set facility_id = $2::uuid where id = $1::uuid`, [userId, facilityId]);
  } catch (error) {
    if (isMissingColumn(error)) return { ok: false, error: PROFILE_FACILITY_MIGRATION_MESSAGE };
    throw error;
  }
  const { clearRankingCache } = await import("./search-ranking");
  clearRankingCache();
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "user.profile_facility",
    entityType: "user",
    entityId: userId,
    before: { facility: before.facilityName },
    after: { facility: facilityName },
    summary: buildAuditSummary({
      action: "user.profile_facility",
      actorEmail: actor.email,
      detail: `${before.email}: ${facilityName ?? "no facility"}`,
    }),
  });
  return { ok: true, message: facilityName ? `Facility set to ${facilityName}.` : "Facility cleared." };
}
