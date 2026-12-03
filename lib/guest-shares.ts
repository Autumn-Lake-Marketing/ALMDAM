import "server-only";

import type { PoolClient } from "pg";
import { db } from "./db";
import { ACCESS_EXPIRY_MIGRATION, accessLive } from "./access-expiry-rules";
import { buildAuditSummary, logAudit } from "./audit";
import { isAppRole, type AppRole } from "./auth-rules";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { notify } from "./notifications";
import { parsePurgedAt } from "./rejected-purge";
import {
  guestShareRefusal,
  guestShareWords,
  mergeGuestFiles,
  type GuestFileGrant,
  type GuestShareLevel,
} from "./guest-share-rules";

/**
 * The database side of sharing chosen files with a Guest (rules in lib/guest-share-rules.ts): the
 * files one Guest may see clean, read with the person on every request (lib/auth.ts), and the
 * file page's Share dialog (Approvers and Admins). Before
 * 20261031120000_guest_file_shares.sql is applied, only collections count and saving a file share
 * says to apply the migration.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GUEST_SHARES_NOT_READY =
  "Sharing a file with a guest needs the 20261031120000_guest_file_shares.sql migration. Ask the Director to apply it.";

/** Set when the file share table is missing (migration not applied); retried after a minute. */
let sharesMissingAt = 0;
/** Set when the collection access tables are missing; retried after a minute. */
let membersMissingAt = 0;

const COLLECTION_FILES_SQL = `select ca.asset_id::text as asset_id, m.level
       from asset_library.collection_members m
       join asset_library.app_users u on u.id = m.user_id and u.role = 'guest' and u.active
       join asset_library.collections c on c.id = m.collection_id
       join asset_library.collection_assets ca on ca.collection_id = m.collection_id
      where m.user_id = $1::uuid
        and m.level in ('viewer', 'full')
        and c.request_id is null
        and (to_jsonb(c)->>'archived_at') is null`;

/**
 * A share row that still counts: no end date, or one that has not passed (Oct 29, 2026, item 5).
 * Read through to_jsonb so it works before 20261102120000_access_expiry.sql adds the column.
 */
const LIVE_SHARE_SQL = `((to_jsonb(s)->>'expires_at') is null or (to_jsonb(s)->>'expires_at')::timestamptz > now())`;

const DIRECT_FILES_SQL = `select s.asset_id::text as asset_id, s.level, to_jsonb(s)->>'expires_at' as expires_at
       from asset_library.asset_guest_shares s
       join asset_library.app_users u on u.id = s.user_id and u.role = 'guest' and u.active
      where s.user_id = $1::uuid
        and s.level in ('viewer', 'full')
        and ${LIVE_SHARE_SQL}`;

async function rowsOrNone(sql: string, userId: string, missing: () => boolean, markMissing: () => void) {
  if (missing()) return [];
  try {
    const { rows } = await db().query<{ asset_id: string; level: string; expires_at?: string | null }>(sql, [userId]);
    return rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    markMissing();
    return [];
  }
}

/**
 * Files this person may see clean as a Guest: shared with them directly, or in a collection they
 * were added to, the stronger level winning. [] for everyone who is not an active Guest (the SQL
 * checks the role, so this runs in parallel with the person's row).
 */
export async function loadGuestFiles(userId: string): Promise<GuestFileGrant[]> {
  if (!UUID_RE.test(userId)) return [];
  const [collections, direct] = await Promise.all([
    rowsOrNone(COLLECTION_FILES_SQL, userId, () => Date.now() - membersMissingAt < 60_000, () => (membersMissingAt = Date.now())),
    rowsOrNone(DIRECT_FILES_SQL, userId, () => Date.now() - sharesMissingAt < 60_000, () => (sharesMissingAt = Date.now())),
  ]);
  return mergeGuestFiles([...collections, ...direct]);
}

export type GuestShareRow = {
  userId: string;
  email: string;
  displayName: string | null;
  active: boolean;
  level: GuestShareLevel;
  /** When this share ends (ISO), or null for never. */
  expiresAt: string | null;
  updatedAt: string;
  updatedBy: string;
};

export type FileGuestShares = { ready: boolean; shares: GuestShareRow[] };

/** The Guests this file is shared with (People with access in the file page's Share dialog). */
export async function listFileGuestShares(assetId: string): Promise<FileGuestShares> {
  if (!UUID_RE.test(assetId)) return { ready: true, shares: [] };
  try {
    const { rows } = await db().query<{
      user_id: string;
      email: string;
      display_name: string | null;
      active: boolean;
      level: string;
      expires_at: string | null;
      updated_at: string;
      updated_by_email: string;
    }>(
      `select s.user_id::text as user_id, u.email, to_jsonb(u)->>'display_name' as display_name, u.active,
              s.level, to_jsonb(s)->>'expires_at' as expires_at, s.updated_at::text as updated_at, s.updated_by_email
         from asset_library.asset_guest_shares s
         join asset_library.app_users u on u.id = s.user_id
        where s.asset_id = $1::uuid and s.level in ('viewer', 'full') and u.role = 'guest' and ${LIVE_SHARE_SQL}
        order by lower(coalesce(to_jsonb(u)->>'display_name', u.email)), u.email`,
      [assetId],
    );
    return {
      ready: true,
      shares: rows.map((row) => ({
        userId: row.user_id,
        email: row.email,
        displayName: row.display_name?.trim() || null,
        active: Boolean(row.active),
        level: row.level === "full" ? "full" : "viewer",
        expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
        updatedAt: row.updated_at,
        updatedBy: row.updated_by_email,
      })),
    };
  } catch (error) {
    if (isMissingRelation(error)) return { ready: false, shares: [] };
    throw error;
  }
}

export type GuestOption = { id: string; email: string; name: string; role: AppRole };

/**
 * Active Guests matching a name or email, not already shared with this file. At most `limit`.
 * `everyone` (the Share dialog's Add people, batch 10-28 item 5) offers every active account; the
 * dialog tells the person that Viewers and up already have access, and saving still takes Guests only.
 */
export async function searchGuestsForFile(query: string, assetId: string, limit = 8, options: { everyone?: boolean } = {}): Promise<GuestOption[]> {
  const text = query.trim().toLowerCase().slice(0, 120);
  if (!text || !UUID_RE.test(assetId)) return [];
  const roleFilter = options.everyone ? "" : " and u.role = 'guest'";
  const sql = (notShared: string) => `select u.id::text as id, u.email, to_jsonb(u)->>'display_name' as display_name, u.role::text as role
       from asset_library.app_users u
      where u.active${roleFilter}
        and (position($1 in lower(u.email)) > 0 or position($1 in lower(coalesce(to_jsonb(u)->>'display_name', ''))) > 0)${notShared}
      order by (position($1 in lower(coalesce(to_jsonb(u)->>'display_name', ''))) = 1) desc,
               (position($1 in lower(u.email)) = 1) desc,
               lower(coalesce(to_jsonb(u)->>'display_name', u.email)), u.email
      limit $2`;
  const params = [text, Math.max(1, Math.min(20, Math.floor(limit))), assetId];
  let rows: { id: string; email: string; display_name: string | null; role: string }[];
  try {
    ({ rows } = await db().query<{ id: string; email: string; display_name: string | null; role: string }>(
      sql(`
        and not exists (select 1 from asset_library.asset_guest_shares s
                         where s.asset_id = $3::uuid and s.user_id = u.id and s.level in ('viewer', 'full') and ${LIVE_SHARE_SQL})`),
      params,
    ));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    ({ rows } = await db().query<{ id: string; email: string; display_name: string | null; role: string }>(sql(" and $3::uuid is not null"), params));
  }
  return rows
    .filter((row) => isAppRole(row.role))
    .map((row) => ({
      id: row.id,
      email: row.email,
      name: row.display_name?.trim() || row.email.split("@")[0] || row.email,
      role: row.role as AppRole,
    }));
}

export type GuestShareActor = { id: string; email: string };

export type GuestShareResult = { ok: true; changed: boolean; words: string } | { ok: false; error: string; status: number };

type Queryable = { query: PoolClient["query"] };

/** Thrown when an end date is asked for before 20261102120000_access_expiry.sql is applied. */
export class AccessExpiryNotReadyError extends Error {
  constructor() {
    super(ACCESS_EXPIRY_MIGRATION);
  }
}

/**
 * The current share of one file with one person, locked (inside the caller's transaction). An
 * expired share reads as none: it no longer counts anywhere.
 */
export async function lockedGuestShare(
  client: Queryable,
  assetId: string,
  userId: string,
): Promise<{ level: GuestShareLevel; expiresAt: string | null } | null> {
  const { rows } = await client.query<{ level: string; expires_at: string | null }>(
    `select s.level, to_jsonb(s)->>'expires_at' as expires_at
       from asset_library.asset_guest_shares s where s.asset_id = $1::uuid and s.user_id = $2::uuid for update`,
    [assetId, userId],
  );
  const row = rows[0];
  if (!row || (row.level !== "viewer" && row.level !== "full")) return null;
  const expiresAt = row.expires_at ? new Date(row.expires_at).toISOString() : null;
  return accessLive(expiresAt) ? { level: row.level, expiresAt } : null;
}

/**
 * Saves one share row (level and end date) inside the caller's transaction. Before the expiry
 * migration a share with no end date is saved as before; one with an end date throws
 * {@link AccessExpiryNotReadyError}.
 */
export async function writeGuestShare(
  client: Queryable,
  input: { assetId: string; userId: string; level: GuestShareLevel | "none"; expiresAt: string | null; actor: GuestShareActor },
): Promise<void> {
  const actorId = UUID_RE.test(input.actor.id) ? input.actor.id : null;
  await client.query("savepoint guest_share_write");
  try {
    await client.query(
      `insert into asset_library.asset_guest_shares (asset_id, user_id, level, expires_at, updated_by_user_id, updated_by_email)
       values ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::uuid, lower($6))
       on conflict (asset_id, user_id) do update
         set level = excluded.level, expires_at = excluded.expires_at, updated_at = now(),
             updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
      [input.assetId, input.userId, input.level, input.level === "none" ? null : input.expiresAt, actorId, input.actor.email],
    );
    await client.query("release savepoint guest_share_write");
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    await client.query("rollback to savepoint guest_share_write");
    if (input.expiresAt && input.level !== "none") throw new AccessExpiryNotReadyError();
    await client.query(
      `insert into asset_library.asset_guest_shares (asset_id, user_id, level, updated_by_user_id, updated_by_email)
       values ($1::uuid, $2::uuid, $3, $4::uuid, lower($5))
       on conflict (asset_id, user_id) do update
         set level = excluded.level, updated_at = now(),
             updated_by_user_id = excluded.updated_by_user_id, updated_by_email = excluded.updated_by_email`,
      [input.assetId, input.userId, input.level, actorId, input.actor.email],
    );
  }
}

/**
 * Shares one file with one Guest, changes the level or the end date, or stops (`none`). One
 * transaction with the file row locked; an Activity row (guest_share.file) after; a bell notice to
 * the Guest the first time it is shared with them. `expires` absent keeps the current end date
 * (a new share never ends); otherwise it is the new end (null: never).
 */
export async function setFileGuestShare(input: {
  assetId: string;
  userId: string;
  level: GuestShareLevel | "none";
  actor: GuestShareActor;
  expires?: { expiresAt: string | null };
}): Promise<GuestShareResult> {
  if (!UUID_RE.test(input.assetId)) return { ok: false, error: "That file was not found.", status: 404 };
  if (!UUID_RE.test(input.userId)) return { ok: false, error: "That person was not found.", status: 404 };
  const client = await db().connect();
  let done: (GuestShareResult & { filename?: string; from?: string; expiresAt?: string | null }) | null = null;
  try {
    await client.query("begin");
    const { rows: files } = await client.query<{ id: string; filename: string; status: string; purged_at: string | null }>(
      `select a.id::text as id, a.filename, a.status::text as status, to_jsonb(a)->>'purged_at' as purged_at
         from asset_library.assets a where a.id = $1::uuid for update`,
      [input.assetId],
    );
    const file = files[0] ?? null;
    const { rows: people } = await client.query<{ id: string; email: string; role: string; active: boolean; display_name: string | null }>(
      `select u.id::text as id, u.email, u.role::text as role, u.active, to_jsonb(u)->>'display_name' as display_name
         from asset_library.app_users u where u.id = $1::uuid`,
      [input.userId],
    );
    const person = people[0];
    const target = person && isAppRole(person.role) ? { role: person.role, active: Boolean(person.active) } : null;
    const refusal = guestShareRefusal({
      target,
      level: input.level,
      file: file ? { status: file.status, purged: Boolean(parsePurgedAt(file.purged_at)) } : null,
    });
    if (!file) {
      await client.query("rollback");
      return { ok: false, error: "That file was not found.", status: 404 };
    }
    if (refusal || !person) {
      await client.query("rollback");
      const message = refusal ?? "That person was not found.";
      return { ok: false, error: message, status: message === "That person was not found." ? 404 : 400 };
    }
    const current = await lockedGuestShare(client, file.id, person.id);
    const from = current?.level ?? "none";
    const expiresAt = input.level === "none" ? null : input.expires ? input.expires.expiresAt : (current?.expiresAt ?? null);
    const sameEnd = (current?.expiresAt ?? null) === expiresAt;
    const words = guestShareWords({ subject: person.display_name?.trim() || person.email, from, to: input.level, expiresAt });
    if (from === input.level && (input.level === "none" || sameEnd)) {
      await client.query("rollback");
      return { ok: true, changed: false, words };
    }
    await writeGuestShare(client, { assetId: file.id, userId: person.id, level: input.level, expiresAt, actor: input.actor });
    await client.query("commit");
    done = { ok: true, changed: true, words, filename: file.filename, from, expiresAt };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (error instanceof AccessExpiryNotReadyError) return { ok: false, error: ACCESS_EXPIRY_MIGRATION, status: 409 };
    if (isMissingRelation(error)) return { ok: false, error: GUEST_SHARES_NOT_READY, status: 409 };
    throw error;
  } finally {
    client.release();
  }

  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "guest_share.file",
    entityType: "asset",
    entityId: input.assetId,
    assetId: input.assetId,
    before: { level: done.from },
    after: { person: input.userId, level: input.level, expires_at: done.expiresAt ?? null },
    summary: buildAuditSummary({ action: "guest_share.file", actorEmail: input.actor.email, detail: done.words.slice(0, 160) }),
  });
  if (done.from === "none" && input.level !== "none") {
    await notifyGuestShared({ userId: input.userId, kind: "asset", id: input.assetId, title: done.filename ?? null });
  }
  return { ok: true, changed: true, words: done.words };
}

/** A bell notice to a Guest that a file or collection was shared with them. Never fails the change. */
export async function notifyGuestShared(input: { userId: string; kind: "asset" | "collection"; id: string; title: string | null }): Promise<void> {
  try {
    await notify({
      kind: "shared_with_you",
      recipients: [input.userId],
      displayTitle: input.title,
      linkPath: input.kind === "asset" ? `/assets/${input.id}` : `/collections/${input.id}`,
      entity: { type: input.kind, id: input.id },
      dedupeKey: `shared_with_you:${input.kind}:${input.id}:${input.userId}`,
    });
  } catch {
    // A notice is a courtesy; the share itself is saved.
  }
}
