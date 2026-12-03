import "server-only";

import { db } from "./db";
import { logAudit, buildAuditSummary } from "./audit";
import { isMissingRelation } from "./pg-errors";
import { creatorNameKey } from "./creator-rules";
import { DISPLAY_NAMES_NOT_READY, parseDisplayName } from "./display-name-rules";
import { linkCreatorName, TYPED_NAME_KEY_SQL } from "./creator-merge";

/**
 * Display names (rules in lib/display-name-rules.ts) and possible Creator matches for Admin → Access.
 * Before 20261026120000_review_page_fixes.sql is applied nobody is asked for a name, reads return
 * null, and saving says to apply the migration.
 */

export { CREATOR_DISPLAY_SQL, CREATOR_USER_DISPLAY_SQL } from "./creator-sql";

function isMissingColumn(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && String((error as { code: unknown }).code) === "42703";
}

let readyAt = 0;
let readyValue = false;

/** Whether app_users.display_name exists. A yes is kept; a no is checked again after a minute. */
export async function displayNamesReady(): Promise<boolean> {
  if (readyValue) return true;
  if (Date.now() - readyAt < 60_000) return false;
  try {
    await db().query(`select display_name from asset_library.app_users limit 1`);
    readyValue = true;
  } catch (error) {
    if (!isMissingColumn(error) && !isMissingRelation(error)) throw error;
    readyValue = false;
  }
  readyAt = Date.now();
  return readyValue;
}

export type DisplayNameResult = { ok: true; name: string; changed: boolean } | { ok: false; error: string };

/**
 * Sets one person's display name: themselves (Account, or the first-use form) or an admin (Admin →
 * Access). The caller checks who may. Writes user.display_name to Activity.
 */
export async function setDisplayName(input: {
  userId: string;
  name: unknown;
  actor: { id: string; email: string };
}): Promise<DisplayNameResult> {
  if (!/^[0-9a-f-]{36}$/i.test(input.userId)) return { ok: false, error: "That person was not found." };
  const parsed = parseDisplayName(input.name);
  if (!parsed.ok) return parsed;
  let before: { email: string; name: string | null };
  try {
    const { rows } = await db().query<{ email: string; display_name: string | null }>(
      `select email, display_name from asset_library.app_users where id = $1::uuid`,
      [input.userId],
    );
    if (!rows[0]) return { ok: false, error: "That person was not found." };
    before = { email: rows[0].email, name: rows[0].display_name };
    if (before.name === parsed.name) return { ok: true, name: parsed.name, changed: false };
    await db().query(`update asset_library.app_users set display_name = $2 where id = $1::uuid`, [input.userId, parsed.name]);
  } catch (error) {
    if (isMissingColumn(error)) return { ok: false, error: DISPLAY_NAMES_NOT_READY };
    throw error;
  }
  const self = input.actor.id === input.userId;
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "user.display_name",
    entityType: "user",
    entityId: input.userId,
    before: { display_name: before.name },
    after: { display_name: parsed.name },
    summary: buildAuditSummary({
      action: "user.display_name",
      actorEmail: input.actor.email,
      detail: self ? "own name" : before.email,
    }),
  });
  return { ok: true, name: parsed.name, changed: true };
}

export async function getDisplayName(userId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const { rows } = await db().query<{ name: string | null }>(
    `select nullif(btrim(to_jsonb(u)->>'display_name'), '') as name from asset_library.app_users u where u.id = $1::uuid`,
    [userId],
  );
  return rows[0]?.name ?? null;
}

export type CreatorMatch = { nameKey: string; name: string; files: number };

const NAME_KEY_SQL = TYPED_NAME_KEY_SQL;

/**
 * Typed Creator names (no account, no email) that equal this person's display name, ignoring case
 * and spaces, minus the ones an admin dismissed. Empty when the person has no display name.
 */
export async function listCreatorMatches(userId: string): Promise<CreatorMatch[]> {
  const name = await getDisplayName(userId).catch(() => null);
  const key = creatorNameKey(name ?? "");
  if (!key) return [];
  try {
    const { rows } = await db().query<{ name: string; files: number }>(
      `select min(cr.name) as name, count(distinct cr.asset_id)::int as files
         from asset_library.asset_creators cr
        where cr.user_id is null and cr.email is null
          and ${NAME_KEY_SQL} = $2
          and not exists (
            select 1 from asset_library.creator_match_dismissals d
             where d.user_id = $1::uuid and d.name_key = $2
          )`,
      [userId, key],
    );
    const row = rows[0];
    return row && row.files > 0 ? [{ nameKey: key, name: row.name, files: row.files }] : [];
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

export type MatchResult = { ok: true; files: number } | { ok: false; error: string };

/**
 * An admin confirmed that files credited to a typed name are this person's: those Creator rows are
 * linked to the person (`linkCreatorName` in lib/creator-merge.ts, one transaction). A file that
 * already lists the person just drops the typed duplicate. Writes user.creator_match_confirm.
 */
export async function confirmCreatorMatch(input: {
  userId: string;
  nameKey: string;
  actor: { id: string; email: string };
}): Promise<MatchResult> {
  const key = creatorNameKey(input.nameKey);
  const [match] = await listCreatorMatches(input.userId);
  if (!key || !match || match.nameKey !== key) return { ok: false, error: "That match is no longer there. Reload the page." };
  const result = await linkCreatorName({
    nameKey: key,
    userId: input.userId,
    actor: input.actor,
    via: "possible_match",
    // Still this person's display name when the transaction holds their row.
    onlyIf: (person, nameKey) => creatorNameKey(person.displayName ?? "") === nameKey,
  });
  return result.ok ? { ok: true, files: result.files } : result;
}

/** An admin said a typed name is not this person: it is not offered again. Writes user.creator_match_dismiss. */
export async function dismissCreatorMatch(input: {
  userId: string;
  nameKey: string;
  actor: { id: string; email: string };
}): Promise<MatchResult> {
  const key = creatorNameKey(input.nameKey);
  if (!key || !/^[0-9a-f-]{36}$/i.test(input.userId)) return { ok: false, error: "That match is no longer there. Reload the page." };
  try {
    await db().query(
      `insert into asset_library.creator_match_dismissals (user_id, name_key, dismissed_by_email)
       values ($1::uuid, $2, $3)
       on conflict do nothing`,
      [input.userId, key.slice(0, 120), input.actor.email],
    );
  } catch (error) {
    if (isMissingRelation(error)) return { ok: false, error: DISPLAY_NAMES_NOT_READY };
    throw error;
  }
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "user.creator_match_dismiss",
    entityType: "user",
    entityId: input.userId,
    after: { credited_name: key },
    summary: buildAuditSummary({ action: "user.creator_match_dismiss", actorEmail: input.actor.email }),
  });
  return { ok: true, files: 0 };
}

/** Admin → Access list: people with a possible Creator match waiting for an admin. */
export async function peopleWithCreatorMatches(): Promise<Set<string>> {
  try {
    const { rows } = await db().query<{ id: string }>(
      `select u.id::text as id
         from asset_library.app_users u
        where nullif(btrim(to_jsonb(u)->>'display_name'), '') is not null
          and exists (
            select 1 from asset_library.asset_creators cr
             where cr.user_id is null and cr.email is null
               and ${NAME_KEY_SQL} = lower(regexp_replace(btrim(to_jsonb(u)->>'display_name'), '\\s+', ' ', 'g'))
               and not exists (
                 select 1 from asset_library.creator_match_dismissals d
                  where d.user_id = u.id and d.name_key = ${NAME_KEY_SQL}
               )
          )`,
    );
    return new Set(rows.map((row) => row.id));
  } catch (error) {
    if (isMissingRelation(error)) return new Set();
    throw error;
  }
}
