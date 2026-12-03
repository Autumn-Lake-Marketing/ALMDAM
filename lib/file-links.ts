import "server-only";

import { db } from "./db";
import { buildAuditSummary, logAudit } from "./audit";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { parsePurgedAt } from "./rejected-purge";
import { parseLibraryShareBody } from "./library-share";
import { createLibraryShareLink } from "./library-shares";
import {
  FILE_LINKS_NOT_READY,
  fileLinkRefusal,
  linkModeOf,
  planFileLinkChange,
  type FileLinkMode,
} from "./file-share-rules";

/**
 * The "Anyone with the link" part of a file's Share dialog (batch 10-28, item 5; rules in
 * lib/file-share-rules.ts). The link is an ordinary /s/<token> share link (library_share_links) on
 * a hidden collection holding just this file (collections.file_link_asset_id), so the public share
 * page, its downloads, the watermark, and every check on them are the ones collections already use.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FileLinkState = {
  /** False before 20261101120100_file_share_links.sql (the link part says to apply it). */
  ready: boolean;
  mode: FileLinkMode;
  token: string | null;
  /** When the live link stops working (ISO), or null: no end (Oct 29, 2026, item 5). */
  expiresAt: string | null;
};

const NOT_READY: FileLinkState = { ready: false, mode: "off", token: null, expiresAt: null };
const OFF: FileLinkState = { ready: true, mode: "off", token: null, expiresAt: null };

async function hiddenCollection(assetId: string): Promise<{ id: string } | null> {
  const { rows } = await db().query<{ id: string }>(
    `select id::text as id from asset_library.collections where file_link_asset_id = $1::uuid limit 1`,
    [assetId],
  );
  return rows[0] ?? null;
}

async function activeLink(
  collectionId: string,
): Promise<{ id: string; token: string; access_mode: "full" | "watermarked"; expires_at: string | null } | null> {
  const { rows } = await db().query<{ id: string; token: string; access_mode: string; expires_at: string | null }>(
    `select id::text as id, token, access_mode, expires_at
       from asset_library.library_share_links
      where collection_id = $1::uuid and active and (expires_at is null or expires_at > now())
      order by created_at desc
      limit 1`,
    [collectionId],
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        token: row.token,
        access_mode: row.access_mode === "full" ? "full" : "watermarked",
        expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      }
    : null;
}

/** This file's link now: off, or its token and delivery. */
export async function getFileLink(assetId: string): Promise<FileLinkState> {
  if (!UUID_RE.test(assetId)) return OFF;
  try {
    const collection = await hiddenCollection(assetId);
    if (!collection) return OFF;
    const link = await activeLink(collection.id);
    return {
      ready: true,
      mode: linkModeOf(link ? { access_mode: link.access_mode, active: true } : null),
      token: link?.token ?? null,
      expiresAt: link?.expires_at ?? null,
    };
  } catch (error) {
    if (isMissingRelation(error)) return NOT_READY;
    throw error;
  }
}

export type FileLinkResult = { ok: true; state: FileLinkState; changed: boolean } | { ok: false; error: string; status: number };

/**
 * Turns this file's link off, or on as Watermarked or Full picture + downloads. A different
 * delivery makes a new link and turns the old one off (a link's delivery never changes in place).
 * `expires` (Oct 29, 2026, item 5) sets when the link stops working: a new link takes it; the live
 * link of the same delivery has its end changed in place (same address). Left out, a new link never
 * ends and a live one keeps its end. Logged in Activity as share_link.create / share_link.revoke /
 * share_link.expiry_change on the file.
 */
export async function setFileLink(input: {
  assetId: string;
  mode: FileLinkMode;
  actor: { id: string; email: string };
  linksOn: boolean;
  expires?: { expiresAt: string | null };
}): Promise<FileLinkResult> {
  if (!UUID_RE.test(input.assetId)) return { ok: false, error: "That file was not found.", status: 404 };
  const { rows: files } = await db().query<{
    filename: string;
    status: string;
    expired_at: string | null;
    restriction_reason: string | null;
    purged_at: string | null;
  }>(
    `select filename, status::text as status, expired_at::text as expired_at, restriction_reason,
            to_jsonb(a)->>'purged_at' as purged_at
       from asset_library.assets a where a.id = $1::uuid`,
    [input.assetId],
  );
  const file = files[0];
  if (!file) return { ok: false, error: "That file was not found.", status: 404 };
  const refusal = fileLinkRefusal({
    next: input.mode,
    status: file.status,
    expired: Boolean(file.expired_at) || file.restriction_reason === "asset_expired",
    purged: Boolean(parsePurgedAt(file.purged_at)),
    linksOn: input.linksOn,
  });
  if (refusal) return { ok: false, error: refusal, status: input.linksOn ? 400 : 403 };

  const client = await db().connect();
  let revoked: string[] = [];
  let created: { id: string; token: string } | null = null;
  let extended: { id: string; from: string | null; to: string | null } | null = null;
  try {
    await client.query("begin");
    // One change per file at a time, so two quick clicks never leave two live links.
    await client.query("select pg_advisory_xact_lock(hashtext('file_link:' || $1::text))", [input.assetId]);
    const { rows: found } = await client.query<{ id: string }>(
      `select id::text as id from asset_library.collections where file_link_asset_id = $1::uuid limit 1`,
      [input.assetId],
    );
    let collectionId = found[0]?.id ?? null;
    const { rows: live } = collectionId
      ? await client.query<{ id: string; access_mode: string; expires_at: string | null }>(
          `select id::text as id, access_mode, expires_at from asset_library.library_share_links
            where collection_id = $1::uuid and active and (expires_at is null or expires_at > now())
            order by created_at desc`,
          [collectionId],
        )
      : { rows: [] as { id: string; access_mode: string; expires_at: string | null }[] };
    const current = linkModeOf(live[0] ? { access_mode: live[0].access_mode === "full" ? "full" : "watermarked", active: true } : null);
    const plan = planFileLinkChange(current, input.mode);
    const liveEnd = live[0]?.expires_at ? new Date(live[0].expires_at).toISOString() : null;
    if (!plan.create && !plan.revoke && input.mode !== "off" && live[0] && input.expires && input.expires.expiresAt !== liveEnd) {
      await client.query(`update asset_library.library_share_links set expires_at = $2::timestamptz where id = $1::uuid and active`, [
        live[0].id,
        input.expires.expiresAt,
      ]);
      extended = { id: live[0].id, from: liveEnd, to: input.expires.expiresAt };
    }
    if (plan.revoke || (input.mode === "off" && live.length > 0)) {
      const { rows } = await client.query<{ id: string }>(
        `update asset_library.library_share_links
            set active = false, revoked_at = coalesce(revoked_at, now())
          where collection_id = $1::uuid and active
          returning id::text as id`,
        [collectionId],
      );
      revoked = rows.map((row) => row.id);
    }
    if (plan.create) {
      if (!collectionId) {
        const { rows } = await client.query<{ id: string }>(
          `insert into asset_library.collections (name, file_link_asset_id)
           values ($1, $2::uuid)
           returning id::text as id`,
          [file.filename.replace(/\s+/g, " ").trim().slice(0, 160) || "Shared file", input.assetId],
        );
        collectionId = rows[0].id;
      }
      await client.query(
        `insert into asset_library.collection_assets (collection_id, asset_id, position)
         values ($1::uuid, $2::uuid, 0)
         on conflict do nothing`,
        [collectionId, input.assetId],
      );
      const expiresAt = input.expires?.expiresAt ?? null;
      const parsed = parseLibraryShareBody(
        plan.create === "full"
          ? { access_mode: "full", expires_at: expiresAt }
          : { access_mode: "watermarked", watermark_style: "tiled", expires_at: expiresAt },
      );
      if ("error" in parsed) throw new Error(parsed.error);
      const link = await createLibraryShareLink(
        collectionId!,
        parsed.input,
        input.actor.email,
        { gate: "link", password: null, allowedEmails: [], allowedMinRole: null },
        client,
      );
      created = { id: link.id, token: link.token };
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error) || pgErrorCode(error) === "42703") return { ok: false, error: FILE_LINKS_NOT_READY, status: 409 };
    throw error;
  } finally {
    client.release();
  }

  const audits = [
    ...revoked.map((id) => ({
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      action: "share_link.revoke" as const,
      entityType: "share_link" as const,
      entityId: id,
      assetId: input.assetId,
      summary: buildAuditSummary({ action: "share_link.revoke", actorEmail: input.actor.email }),
    })),
    ...(created
      ? [
          {
            actorUserId: input.actor.id,
            actorEmail: input.actor.email,
            action: "share_link.create" as const,
            entityType: "share_link" as const,
            entityId: created.id,
            assetId: input.assetId,
            summary: buildAuditSummary({ action: "share_link.create", actorEmail: input.actor.email }),
            after: { file_link: true, mode: input.mode, expires_at: input.expires?.expiresAt ?? null },
          },
        ]
      : []),
    ...(extended
      ? [
          {
            actorUserId: input.actor.id,
            actorEmail: input.actor.email,
            action: "share_link.expiry_change" as const,
            entityType: "share_link" as const,
            entityId: extended.id,
            assetId: input.assetId,
            before: { expires_at: extended.from },
            after: { file_link: true, expires_at: extended.to },
            summary: buildAuditSummary({ action: "share_link.expiry_change", actorEmail: input.actor.email }),
          },
        ]
      : []),
  ];
  if (audits.length > 0) logAudit(audits);
  return { ok: true, changed: audits.length > 0, state: await getFileLink(input.assetId) };
}
