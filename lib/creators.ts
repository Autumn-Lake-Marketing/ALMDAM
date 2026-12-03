import "server-only";
import type { PoolClient } from "pg";
import { db } from "./db";
import { buildAuditSummary, logAudit } from "./audit";
import { isMissingRelation } from "./pg-errors";
import { CREATOR_USER_DISPLAY_SQL } from "./creator-sql";
import { accountsLike } from "./creator-merge";
import type { AccountMatch } from "./creator-merge-rules";
import {
  CREATOR_UNKNOWN_USER,
  confirmUserCreator,
  creatorDisplayName,
  creatorKey,
  creatorNames,
  uploaderCreator,
  type AssetCreator,
  type CreatorDraft,
} from "./creator-rules";

/**
 * Creators ("Who made this?") in asset_library.asset_creators. Rules live in lib/creator-rules.ts.
 * Before 20261023120000_asset_creators.sql is applied every read returns no Creators and writes
 * are skipped, so uploads keep working.
 */

export class CreatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreatorError";
  }
}

type CreatorRow = { asset_id: string; name: string; email: string | null; user_id: string | null; user_display: string | null };

/**
 * Creators per file, in order. Files with none (or no table yet) are absent from the map. `name` is
 * what the Creator shows (Review page fixes, item 11): the linked person's current display name,
 * else the stored name (only the part before the @ when that is an email).
 */
export async function listAssetCreators(assetIds: readonly string[]): Promise<Map<string, AssetCreator[]>> {
  const ids = [...new Set(assetIds)];
  const out = new Map<string, AssetCreator[]>();
  if (ids.length === 0) return out;
  try {
    const { rows } = await db().query<CreatorRow>(
      `select cr.asset_id::text as asset_id, cr.name, cr.email, cr.user_id::text as user_id,
              ${CREATOR_USER_DISPLAY_SQL} as user_display
         from asset_library.asset_creators cr
        where cr.asset_id = any($1::uuid[])
        order by cr.asset_id, cr.position, cr.created_at`,
      [ids],
    );
    for (const row of rows) {
      const list = out.get(row.asset_id) ?? [];
      list.push({
        name: creatorDisplayName({ name: row.name, email: row.email, displayName: row.user_display }),
        email: row.email,
        user_id: row.user_id,
      });
      out.set(row.asset_id, list);
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return out;
}

/**
 * Confirms user entries against app_users (name and email come from the stored row), and links a
 * typed email to the app user who has it. Throws CreatorError for an unknown user id.
 */
export async function resolveCreators(drafts: readonly CreatorDraft[]): Promise<CreatorDraft[]> {
  const userIds = [...new Set(drafts.map((d) => d.userId).filter((id): id is string => Boolean(id)))];
  const emails = [...new Set(drafts.filter((d) => !d.userId && d.email).map((d) => d.email as string))];
  const byId = new Map<string, { id: string; email: string }>();
  const byEmail = new Map<string, { id: string; email: string }>();
  if (userIds.length > 0 || emails.length > 0) {
    const { rows } = await db().query<{ id: string; email: string }>(
      `select id::text as id, email from asset_library.app_users where id = any($1::uuid[]) or email = any($2::text[])`,
      [userIds, emails],
    );
    for (const row of rows) {
      byId.set(row.id, row);
      byEmail.set(row.email, row);
    }
  }
  const out: CreatorDraft[] = [];
  const seen = new Set<string>();
  for (const draft of drafts) {
    let next = draft;
    if (draft.userId) {
      const user = byId.get(draft.userId);
      if (!user) throw new CreatorError(CREATOR_UNKNOWN_USER);
      next = confirmUserCreator(draft, user);
    } else if (draft.email && byEmail.has(draft.email)) {
      next = confirmUserCreator(draft, byEmail.get(draft.email)!);
    }
    const key = creatorKey(next);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}

/**
 * Replaces a file's Creators inside the caller's transaction. Resolved drafts only
 * (`resolveCreators`). Returns false when the table is not there yet (nothing written).
 */
export async function writeAssetCreators(
  client: PoolClient,
  assetId: string,
  creators: readonly CreatorDraft[],
  meta: { origin: "upload" | "admin"; actorEmail: string | null },
): Promise<boolean> {
  if (creators.length === 0) throw new CreatorError("A file needs at least one Creator.");
  await client.query("savepoint asset_creators");
  try {
    await client.query(`delete from asset_library.asset_creators where asset_id = $1::uuid`, [assetId]);
    for (const [position, creator] of creators.entries()) {
      await client.query(
        `insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin, created_by)
         values ($1::uuid, $2, $3::uuid, $4, $5, $6, $7)`,
        [assetId, position, creator.userId, creator.name, creator.email, meta.origin, meta.actorEmail],
      );
    }
    await client.query("release savepoint asset_creators");
    return true;
  } catch (error) {
    await client.query("rollback to savepoint asset_creators");
    if (isMissingRelation(error)) return false;
    throw error;
  }
}

/**
 * Change after upload. The caller has already checked `canChangeCreators` (Approvers, Admins, and
 * the person reviewing the file). Rows are marked origin = 'admin' ("changed after upload").
 */
export async function replaceAssetCreators(
  assetId: string,
  drafts: readonly CreatorDraft[],
  actor: { id: string; email: string },
): Promise<AssetCreator[]> {
  const creators = await resolveCreators(drafts);
  const before = (await listAssetCreators([assetId])).get(assetId) ?? [];
  const client = await db().connect();
  try {
    await client.query("begin");
    const wrote = await writeAssetCreators(client, assetId, creators, { origin: "admin", actorEmail: actor.email });
    if (!wrote) throw new CreatorError("Creators are not in the database yet. Apply the latest migration, then try again.");
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  const after = creators.map((c) => ({ name: c.name, email: c.email, user_id: c.userId }));
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "asset.metadata_edit",
    entityType: "asset",
    entityId: assetId,
    assetId,
    before: { creators: creatorNames(before) },
    after: { creators: creatorNames(after) },
    summary: buildAuditSummary({ action: "asset.metadata_edit", actorEmail: actor.email, detail: "creators changed" }),
  });
  return after;
}

/**
 * The person who uploaded through a background path (AI app, Dropbox copy) as the file's Creator.
 * Undefined when they cannot be confirmed; the database then records the uploader itself.
 */
export async function creatorsForPerson(
  user: { id: string | null; email: string },
  uploadedByLabel: string | null,
): Promise<CreatorDraft[] | undefined> {
  try {
    const draft = uploaderCreator({ id: user.id ?? "", email: user.email }, uploadedByLabel);
    return await resolveCreators([{ ...draft, userId: user.id || null }]);
  } catch (error) {
    if (error instanceof CreatorError || isMissingRelation(error)) return undefined;
    throw error;
  }
}

export type CreatorSuggestion = {
  user_id: string | null;
  name: string;
  email: string | null;
  /** Set on an account the typed text looks like (lib/creator-merge-rules.ts `closeAccountMatch`). */
  match?: AccountMatch;
};

/**
 * "Who made this?" picker: active app users by display name or email (shown by their display name
 * when they have one), then names typed on other files. Choosing a user links the Creator to them.
 * Accounts the typed text looks like ("ari" for Ari Winters, "arwinters", one letter off) come
 * first and carry `match`, so the picker can suggest the account instead of a typed name.
 */
export async function suggestCreators(query: string, limit = 8): Promise<CreatorSuggestion[]> {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 80);
  if (!q) return [];
  const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const { rows: people } = await db().query<{ id: string; email: string; display_name: string | null }>(
    `select u.id::text as id, u.email, nullif(btrim(to_jsonb(u)->>'display_name'), '') as display_name
       from asset_library.app_users u
      where u.active
        and (u.email like $1 or lower(coalesce(to_jsonb(u)->>'display_name', '')) like $1)
      order by (lower(coalesce(to_jsonb(u)->>'display_name', '')) like $2 || '%') desc,
               position($2 in u.email), u.email
      limit $3`,
    [like, q, limit],
  );
  let out: CreatorSuggestion[] = people.map((p) => ({ user_id: p.id, name: p.display_name ?? p.email, email: p.email }));
  const close = await accountsLike(q, 3);
  if (close.length > 0) {
    const matched: CreatorSuggestion[] = close.map((account) => ({
      user_id: account.id,
      name: account.displayName ?? account.email,
      email: account.email,
      match: account.match,
    }));
    const ids = new Set(matched.map((s) => s.user_id));
    out = [...matched, ...out.filter((s) => !ids.has(s.user_id))].slice(0, limit);
  }
  if (out.length >= limit) return out;
  const taken = new Set(out.filter((s) => s.user_id && s.name !== s.email).map((s) => s.name.toLowerCase()));
  try {
    const { rows: names } = await db().query<{ name: string }>(
      `select min(name) as name from asset_library.asset_creators
        where user_id is null and email is null and lower(name) like $1
        group by lower(name)
        order by count(*) desc, min(name)
        limit $2`,
      [like, limit - out.length],
    );
    for (const row of names) {
      if (taken.has(row.name.toLowerCase())) continue;
      out.push({ user_id: null, name: row.name, email: null });
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return out;
}
