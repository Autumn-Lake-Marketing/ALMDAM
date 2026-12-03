/**
 * Embed link rows, hit log, and the once-a-day block notice.
 */

import "server-only";
import { buildAuditSummary, logAudit } from "./audit";
import { db } from "./db";
import {
  EMBED_STATUS_BLOCK_REASONS,
  embedBlockNotifies,
  embedDeliveryExtension,
  embedPublicUrl,
  embedSnippet,
  newEmbedToken,
  type EmbedAsset,
} from "./embed-rules";
import { notify } from "./notifications";
import { dedupeKey } from "./notification-rules";
import { normalizeAuthEmail } from "./auth-rules";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMissingRelation(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  return code === "42P01" || code === "3F000" || code === "42703";
}

export type EmbedAssetRow = EmbedAsset & {
  id: string;
  cloudinary_public_id: string;
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  tags: string[];
  ai_tag_names: string[];
};

export type EmbedLinkRecord = {
  id: string;
  token: string;
  asset_id: string;
  preset_slug: string;
  alt_text: string | null;
  created_by_email: string;
  created_at: string;
  revoked_at: string | null;
  revoked_by_email: string | null;
  revoke_reason: string | null;
  hit_count: number;
  last_hit_at: string | null;
};

export type EmbedView = EmbedLinkRecord & {
  hits_7d: number;
  top_referrers: { host: string; hits: number }[];
  url: string;
  snippet: string;
};

type LinkQuery = {
  id: string;
  token: string;
  asset_id: string;
  preset_slug: string;
  alt_text: string | null;
  created_by_email: string;
  created_at: Date | string;
  revoked_at: Date | string | null;
  revoked_by_email: string | null;
  revoke_reason: string | null;
  hit_count: string | number;
  last_hit_at: Date | string | null;
  mime_type?: string;
  preset_format?: string | null;
  hits_7d?: number | string;
};

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function mapLink(row: LinkQuery): EmbedLinkRecord {
  return {
    id: row.id,
    token: row.token,
    asset_id: row.asset_id,
    preset_slug: row.preset_slug,
    alt_text: row.alt_text,
    created_by_email: row.created_by_email,
    created_at: iso(row.created_at) ?? "",
    revoked_at: iso(row.revoked_at),
    revoked_by_email: row.revoked_by_email,
    revoke_reason: row.revoke_reason,
    hit_count: Number(row.hit_count) || 0,
    last_hit_at: iso(row.last_hit_at),
  };
}

const LINK_COLUMNS = `e.id::text as id, e.token, e.asset_id::text as asset_id, e.preset_slug, e.alt_text,
  e.created_by_email, e.created_at, e.revoked_at, e.revoked_by_email, e.revoke_reason,
  e.hit_count, e.last_hit_at`;

export async function getEmbedByToken(token: string): Promise<EmbedLinkRecord | null> {
  const { rows } = await db().query<LinkQuery>(
    `select ${LINK_COLUMNS}
       from asset_library.embed_links e
      where e.token = $1`,
    [token],
  );
  return rows[0] ? mapLink(rows[0]) : null;
}

export async function getEmbedById(id: string): Promise<EmbedLinkRecord | null> {
  if (!UUID_RE.test(id)) return null;
  const { rows } = await db().query<LinkQuery>(
    `select ${LINK_COLUMNS}
       from asset_library.embed_links e
      where e.id = $1::uuid`,
    [id],
  );
  return rows[0] ? mapLink(rows[0]) : null;
}

export async function loadEmbedAsset(id: string): Promise<EmbedAssetRow | null> {
  if (!UUID_RE.test(id)) return null;
  const { rows } = await db().query<EmbedAssetRow>(
    `select a.id::text as id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.status::text as status, a.restriction_reason, a.expired_at::text as expired_at,
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                where adt.asset_id = a.id),
              '{}'::text[]
            ) as tags,
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_ai_tags aat
                 join asset_library.ai_tags t on t.id = aat.ai_tag_id
                where aat.asset_id = a.id),
              '{}'::text[]
            ) as ai_tag_names
       from asset_library.assets a
      where a.id = $1::uuid`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    expired_at: row.expired_at ?? null,
    restriction_reason: row.restriction_reason ?? null,
    blocked_release: false,
    tags: row.tags ?? [],
    ai_tag_names: row.ai_tag_names ?? [],
  };
}

/** Live link to a release that is expired or revoked as of today (UTC). */
export async function assetHasBlockedRelease(assetId: string, today: string): Promise<boolean> {
  if (!UUID_RE.test(assetId)) return false;
  try {
    const { rows } = await db().query<{ blocked: boolean }>(
      `select exists (
         select 1
           from asset_library.asset_releases ar
           join asset_library.photo_releases r on r.id = ar.release_id
          where ar.asset_id = $1::uuid
            and ar.removed_at is null
            and (r.revoked_at is not null or (r.expires_on is not null and r.expires_on <= $2::date))
       ) as blocked`,
      [assetId, today],
    );
    return Boolean(rows[0]?.blocked);
  } catch (error) {
    if (isMissingRelation(error)) return false;
    throw error;
  }
}

/** `assetHasBlockedRelease` for many files in one query: the ids with such a link. */
export async function assetsWithBlockedRelease(assetIds: readonly string[], today: string): Promise<Set<string>> {
  const ids = [...new Set(assetIds.filter((id) => UUID_RE.test(id)))];
  if (ids.length === 0) return new Set();
  try {
    const { rows } = await db().query<{ asset_id: string }>(
      `select distinct ar.asset_id::text as asset_id
         from asset_library.asset_releases ar
         join asset_library.photo_releases r on r.id = ar.release_id
        where ar.asset_id = any($1::uuid[])
          and ar.removed_at is null
          and (r.revoked_at is not null or (r.expires_on is not null and r.expires_on <= $2::date))`,
      [ids, today],
    );
    return new Set(rows.map((row) => row.asset_id));
  } catch (error) {
    if (isMissingRelation(error)) return new Set();
    throw error;
  }
}

export async function insertEmbedLink(input: {
  assetId: string;
  presetSlug: string;
  altText: string | null;
  createdByEmail: string;
}): Promise<EmbedLinkRecord> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = newEmbedToken();
    try {
      const { rows } = await db().query<LinkQuery>(
        `insert into asset_library.embed_links (token, asset_id, preset_slug, alt_text, created_by_email)
         values ($1, $2::uuid, $3, $4, $5)
         returning ${LINK_COLUMNS.replaceAll("e.", "")}`,
        [token, input.assetId, input.presetSlug, input.altText, input.createdByEmail],
      );
      return mapLink(rows[0]);
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
      if (code === "23505" && attempt === 0) continue;
      throw error;
    }
  }
  throw new Error("Could not create an embed token.");
}

export async function revokeEmbedLink(input: {
  id: string;
  revokedByEmail: string;
  reason: string | null;
}): Promise<EmbedLinkRecord | null> {
  const { rows } = await db().query<LinkQuery>(
    `update asset_library.embed_links e
        set revoked_at = now(),
            revoked_by_email = $2,
            revoke_reason = $3
      where e.id = $1::uuid
        and e.revoked_at is null
      returning ${LINK_COLUMNS}`,
    [input.id, input.revokedByEmail, input.reason],
  );
  return rows[0] ? mapLink(rows[0]) : null;
}

function toView(row: LinkQuery, referrers: { host: string; hits: number }[], origin: string): EmbedView {
  const link = mapLink(row);
  const extension = embedDeliveryExtension(row.preset_format ?? "", row.mime_type ?? "");
  const url = embedPublicUrl(origin, link.token, extension);
  return {
    ...link,
    hits_7d: Number(row.hits_7d) || 0,
    top_referrers: referrers,
    url,
    snippet: embedSnippet(url, link.alt_text ?? ""),
  };
}

async function referrersFor(ids: string[]): Promise<Map<string, { host: string; hits: number }[]>> {
  const grouped = new Map<string, { host: string; hits: number }[]>();
  if (ids.length === 0) return grouped;
  const { rows } = await db().query<{ embed_link_id: string; referer_host: string; hits: number }>(
    `select embed_link_id, referer_host, hits
       from (
         select embed_link_id, referer_host, hits,
                row_number() over (
                  partition by embed_link_id
                  order by hits desc, referer_host
                ) as n
           from (
             select h.embed_link_id::text as embed_link_id,
                    h.referer_host,
                    count(*)::int as hits
               from asset_library.embed_hits h
              where h.embed_link_id = any($1::uuid[])
                and h.referer_host is not null
                and h.referer_host <> ''
              group by h.embed_link_id, h.referer_host
           ) counts
       ) ranked
      where n <= 5`,
    [ids],
  );
  for (const row of rows) {
    const list = grouped.get(row.embed_link_id) ?? [];
    list.push({ host: row.referer_host, hits: row.hits });
    grouped.set(row.embed_link_id, list);
  }
  return grouped;
}

export async function listEmbedsForAsset(assetId: string, origin: string): Promise<EmbedView[]> {
  if (!UUID_RE.test(assetId)) return [];
  const { rows } = await db().query<LinkQuery>(
    `select ${LINK_COLUMNS},
            a.mime_type,
            p.format as preset_format,
            coalesce(h.hits_7d, 0)::int as hits_7d
       from asset_library.embed_links e
       join asset_library.assets a on a.id = e.asset_id
       left join asset_library.download_presets p on p.slug = e.preset_slug
       left join lateral (
         select count(*) as hits_7d
           from asset_library.embed_hits hit
          where hit.embed_link_id = e.id
            and hit.hit_at >= now() - interval '7 days'
       ) h on true
      where e.asset_id = $1::uuid
      order by e.created_at desc`,
    [assetId],
  );
  const referrers = await referrersFor(rows.map((row) => row.id));
  return rows.map((row) => toView(row, referrers.get(row.id) ?? [], origin));
}

export type EmbedAdminFilter = "active" | "revoked";

export async function listEmbedsForAdmin(filter: EmbedAdminFilter): Promise<EmbedLinkRecord[]> {
  const revoked = filter === "revoked";
  const { rows } = await db().query<LinkQuery>(
    `select ${LINK_COLUMNS}
       from asset_library.embed_links e
      where ($1::boolean and e.revoked_at is not null)
         or (not $1::boolean and e.revoked_at is null)
      order by e.created_at desc
      limit 200`,
    [revoked],
  );
  return rows.map(mapLink);
}

export function publicEmbedFields(view: EmbedView) {
  return {
    id: view.id,
    preset_slug: view.preset_slug,
    alt_text: view.alt_text,
    created_by_email: view.created_by_email,
    created_at: view.created_at,
    revoked_at: view.revoked_at,
    revoked_by_email: view.revoked_by_email,
    hit_count: view.hit_count,
    hits_7d: view.hits_7d,
    last_hit_at: view.last_hit_at,
    top_referrers: view.top_referrers,
    url: view.url,
    snippet: view.snippet,
  };
}

/**
 * Log one hit. Above the flood line, successful hits are sampled.
 * The first status block of a UTC day writes embed.blocked_first and notifies
 * the creator once per link (ids and an ALMDAM link only).
 */
export async function recordEmbedHit(input: {
  linkId: string;
  assetId: string;
  createdByEmail: string;
  refererHost: string | null;
  served: boolean;
  blockReason: string | null;
  origin: string;
  record: boolean;
}): Promise<void> {
  if (!input.record || !UUID_RE.test(input.linkId)) return;
  const client = await db().connect();
  let blockedToday = 0;
  try {
    await client.query("begin");
    await client.query(
      `insert into asset_library.embed_hits (embed_link_id, referer_host, served, block_reason)
       values ($1::uuid, $2, $3, $4)`,
      [input.linkId, input.refererHost, input.served, input.blockReason],
    );
    await client.query(
      `update asset_library.embed_links
          set hit_count = hit_count + 1,
              last_hit_at = now()
        where id = $1::uuid`,
      [input.linkId],
    );
    if (!input.served && input.blockReason && embedBlockNotifies(input.blockReason)) {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n
           from asset_library.embed_hits
          where embed_link_id = $1::uuid
            and served = false
            and block_reason = any($2::text[])
            and hit_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`,
        [input.linkId, [...EMBED_STATUS_BLOCK_REASONS]],
      );
      blockedToday = rows[0]?.n ?? 0;
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (blockedToday !== 1 || !input.blockReason) return;

  logAudit({
    actorEmail: "system:embeds",
    action: "embed.blocked_first",
    entityType: "embed_link",
    entityId: input.linkId,
    assetId: input.assetId,
    summary: buildAuditSummary({
      action: "embed.blocked_first",
      actorEmail: "system:embeds",
      detail: input.blockReason,
    }),
    after: { block_reason: input.blockReason },
  });

  const email = normalizeAuthEmail(input.createdByEmail);
  if (!email || !UUID_RE.test(input.assetId)) return;
  const { rows } = await db().query<{ id: string }>(
    `select id::text as id
       from asset_library.app_users
      where email = $1 and active
      limit 1`,
    [email],
  );
  const userId = rows[0]?.id;
  if (!userId) return;
  await notify({
    kind: "embed_blocked",
    recipients: [userId],
    linkPath: `/assets/${input.assetId}`,
    entity: { type: "embed_link", id: input.linkId },
    dedupeKey: dedupeKey("embed_blocked", [input.linkId]),
    origin: input.origin,
    host: input.refererHost,
  });
}
