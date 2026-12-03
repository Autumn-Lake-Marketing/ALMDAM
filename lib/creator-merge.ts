import "server-only";

import { db } from "./db";
import { buildAuditSummary, logAudit } from "./audit";
import { isMissingRelation } from "./pg-errors";
import { creatorDisplayName, creatorNameKey, CREATOR_NAME_MAX } from "./creator-rules";
import {
  LINK_NAME_GONE,
  LINK_PERSON_INACTIVE,
  LINK_PERSON_MISSING,
  LINK_SYSTEM_NAME,
  isSystemCreatorName,
  rankAccountMatches,
  type AccountMatch,
} from "./creator-merge-rules";

/**
 * Typed Creator names and linking them to accounts (rules in lib/creator-merge-rules.ts). Used by
 * Admin → Creator names (any typed name, any account) and Admin → Access's "Possible match" (the
 * name equal to that person's display name). Linking replaces the typed Creator rows with rows
 * linked to the account, in one transaction, so the Creator filter and search list the account's
 * display name once. Writes user.creator_match_confirm to Activity.
 */

/** A typed name's key in SQL (alias `cr`): case and runs of spaces ignored, as creatorNameKey. */
export const TYPED_NAME_KEY_SQL = `lower(regexp_replace(btrim(cr.name), '\\s+', ' ', 'g'))`;

/** Creator rows that are a typed name: no account and no email. */
const TYPED_ROW_SQL = `cr.user_id is null and cr.email is null`;

/** Names the app writes itself (lib/creator-merge-rules.ts `isSystemCreatorName`), left out of the list. */
const NOT_SYSTEM_SQL = `${TYPED_NAME_KEY_SQL} not in ('branding import', 'unknown', 'dropbox')
  and ${TYPED_NAME_KEY_SQL} not like 'outside upload:%'`;

export type AccountChoice = { id: string; email: string; displayName: string | null; match: AccountMatch };

export type TypedCreatorName = {
  nameKey: string;
  /** The spelling used most often. */
  name: string;
  files: number;
  /** Accounts the name looks like, best first (at most three). */
  suggested: AccountChoice[];
};

type Account = { id: string; email: string; displayName: string | null };

async function activeAccounts(): Promise<Account[]> {
  const { rows } = await db().query<{ id: string; email: string; display_name: string | null }>(
    `select u.id::text as id, u.email, nullif(btrim(to_jsonb(u)->>'display_name'), '') as display_name
       from asset_library.app_users u
      where u.active and u.role <> 'guest'
      order by u.email
      limit 5000`,
  );
  return rows.map((row) => ({ id: row.id, email: row.email, displayName: row.display_name }));
}

/** Accounts a typed name looks like (Who made this? suggestions, Admin → Creator names). */
export async function accountsLike(typed: string, limit = 3): Promise<AccountChoice[]> {
  if (!creatorNameKey(typed)) return [];
  return rankAccountMatches(typed, await activeAccounts(), limit);
}

/**
 * Admin → Creator names: every typed Creator name (no account, no email), with how many files it is
 * on and the accounts it looks like. Names the app writes itself are left out. `q` narrows by name.
 */
export async function listTypedCreatorNames(input: { q?: string; limit?: number } = {}): Promise<TypedCreatorName[]> {
  const q = creatorNameKey(input.q ?? "").slice(0, 80);
  const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  let rows: { name_key: string; name: string; files: number }[];
  try {
    ({ rows } = await db().query<{ name_key: string; name: string; files: number }>(
      `select ${TYPED_NAME_KEY_SQL} as name_key,
              mode() within group (order by cr.name) as name,
              count(distinct cr.asset_id)::int as files
         from asset_library.asset_creators cr
         join asset_library.assets a on a.id = cr.asset_id
        where ${TYPED_ROW_SQL}
          and a.purged_at is null
          and ${NOT_SYSTEM_SQL}
          and ($1::text is null or ${TYPED_NAME_KEY_SQL} like $1)
        group by 1
        order by files desc, 1
        limit $2`,
      [like, Math.min(Math.max(input.limit ?? 500, 1), 2000)],
    ));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
  const accounts = rows.length > 0 ? await activeAccounts() : [];
  return rows.map((row) => ({
    nameKey: row.name_key,
    name: row.name,
    files: Number(row.files) || 0,
    suggested: rankAccountMatches(row.name, accounts),
  }));
}

export type LinkResult =
  | { ok: true; files: number; typedName: string; personName: string; personEmail: string }
  | { ok: false; error: string };

/**
 * Links every Creator row with this typed name to one account, in one transaction: each typed row
 * is deleted and, unless the file already lists the account, written again linked to it (same
 * place in the list, origin 'admin'). A file that listed the name twice ("Jane Doe", "jane  doe")
 * gets one entry. The caller checks who may (admins only). Writes user.creator_match_confirm.
 *
 * `onlyIf` lets a caller refuse inside the transaction (Admin → Access confirms only the name that
 * equals the person's display name).
 */
export async function linkCreatorName(input: {
  nameKey: string;
  userId: string;
  actor: { id: string; email: string };
  via: "creator_names" | "possible_match";
  onlyIf?: (person: { email: string; displayName: string | null }, nameKey: string) => boolean;
}): Promise<LinkResult> {
  const key = creatorNameKey(input.nameKey);
  if (!key || key.length > CREATOR_NAME_MAX) return { ok: false, error: LINK_NAME_GONE };
  if (isSystemCreatorName(key)) return { ok: false, error: LINK_SYSTEM_NAME };
  if (!/^[0-9a-f-]{36}$/i.test(input.userId)) return { ok: false, error: LINK_PERSON_MISSING };

  const client = await db().connect();
  let files = 0;
  let typedName = key;
  let person: { email: string; displayName: string | null };
  try {
    await client.query("begin");
    const found = await client.query<{ email: string; display_name: string | null; active: boolean; role: string }>(
      `select email, nullif(btrim(to_jsonb(u)->>'display_name'), '') as display_name, active, role::text as role
         from asset_library.app_users u
        where id = $1::uuid
        for update`,
      [input.userId],
    );
    const row = found.rows[0];
    if (!row || row.role === "guest") {
      await client.query("rollback");
      return { ok: false, error: LINK_PERSON_MISSING };
    }
    if (!row.active) {
      await client.query("rollback");
      return { ok: false, error: LINK_PERSON_INACTIVE };
    }
    person = { email: row.email, displayName: row.display_name };
    if (input.onlyIf && !input.onlyIf(person, key)) {
      await client.query("rollback");
      return { ok: false, error: "That match is no longer there. Reload the page." };
    }
    // One link per typed name at a time (the app role cannot row-lock asset_creators: no UPDATE grant).
    await client.query(`select pg_advisory_xact_lock(hashtext('creator-match:' || $1))`, [key]);
    const { rows } = await client.query<{ id: string; asset_id: string; position: number; name: string; has_person: boolean }>(
      `select cr.id::text as id, cr.asset_id::text as asset_id, cr.position, cr.name,
              exists (
                select 1 from asset_library.asset_creators other
                 where other.asset_id = cr.asset_id and other.id <> cr.id
                   and (other.user_id = $1::uuid or other.email = $3)
              ) as has_person
         from asset_library.asset_creators cr
        where ${TYPED_ROW_SQL} and ${TYPED_NAME_KEY_SQL} = $2
        order by cr.asset_id, cr.position, cr.created_at`,
      [input.userId, key, person.email],
    );
    if (rows.length === 0) {
      await client.query("rollback");
      return { ok: false, error: LINK_NAME_GONE };
    }
    // The spelling used most often (as the list shows it), ties by name.
    const spellings = new Map<string, number>();
    for (const typed of rows) spellings.set(typed.name, (spellings.get(typed.name) ?? 0) + 1);
    typedName = [...spellings].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0][0];
    const shownName = (person.displayName ?? creatorDisplayName({ name: person.email })).slice(0, CREATOR_NAME_MAX);
    const linked = new Set<string>();
    for (const typed of rows) {
      await client.query(`delete from asset_library.asset_creators where id = $1::uuid`, [typed.id]);
      if (!typed.has_person && !linked.has(typed.asset_id)) {
        linked.add(typed.asset_id);
        await client.query(
          `insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin, created_by)
           values ($1::uuid, $2, $3::uuid, $4, $5, 'admin', $6)`,
          [typed.asset_id, typed.position, input.userId, shownName, person.email, input.actor.email],
        );
      }
    }
    files = new Set(rows.map((typed) => typed.asset_id)).size;
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "user.creator_match_confirm",
    entityType: "user",
    entityId: input.userId,
    after: { credited_name: typedName, files, via: input.via },
    summary: buildAuditSummary({
      action: "user.creator_match_confirm",
      actorEmail: input.actor.email,
      detail: `“${typedName}” → ${person.email}`,
      count: files,
    }),
  });
  return {
    ok: true,
    files,
    typedName,
    personName: person.displayName ?? creatorDisplayName({ name: person.email }),
    personEmail: person.email,
  };
}
