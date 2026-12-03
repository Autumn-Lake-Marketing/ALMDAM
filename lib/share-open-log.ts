import "server-only";
import { db } from "./db";
import { isUuid } from "./assets";
import { isMissingRelation } from "./pg-errors";
import type { ShareLinkKind, ShareOpenRecord } from "./share-access-rules";

export async function insertShareOpen(input: {
  kind: ShareLinkKind;
  linkId: string;
  viewerEmail: string | null;
  accessMode: string;
  ipHash: string | null;
}): Promise<void> {
  if (!isUuid(input.linkId)) return;
  try {
    await db().query(
      `insert into asset_library.share_link_opens
         (link_kind, link_id, viewer_email, access_mode, ip_hash)
       values ($1, $2::uuid, $3, $4, $5)`,
      [input.kind, input.linkId, input.viewerEmail, input.accessMode, input.ipHash],
    );
  } catch (error) {
    if (isMissingRelation(error)) return;
    throw error;
  }
}

export async function listRecentShareOpens(input: {
  libraryIds: readonly string[];
  galleryIds: readonly string[];
}): Promise<Record<string, ShareOpenRecord[]>> {
  const libraryIds = input.libraryIds.filter(isUuid);
  const galleryIds = input.galleryIds.filter(isUuid);
  if (libraryIds.length === 0 && galleryIds.length === 0) return {};
  try {
    const { rows } = await db().query<{
      link_kind: string;
      link_id: string;
      opened_at: string;
      viewer_email: string | null;
      access_mode: string;
    }>(
      `select link_kind, link_id::text as link_id, opened_at::text as opened_at, viewer_email, access_mode
         from (
           select link_kind, link_id, opened_at, viewer_email, access_mode,
                  row_number() over (partition by link_kind, link_id order by opened_at desc, id desc) as rn
             from asset_library.share_link_opens
            where (link_kind = 'library' and link_id = any($1::uuid[]))
               or (link_kind = 'gallery' and link_id = any($2::uuid[]))
         ) ranked
        where rn <= 20
        order by opened_at desc`,
      [libraryIds, galleryIds],
    );
    const out: Record<string, ShareOpenRecord[]> = {};
    for (const row of rows) {
      const key = `${row.link_kind}:${row.link_id}`;
      const list = out[key] ?? [];
      list.push({
        opened_at: row.opened_at,
        viewer_email: row.viewer_email,
        access_mode: row.access_mode,
      });
      out[key] = list;
    }
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return {};
    throw error;
  }
}

/** Nightly prune. Delete is granted only so this job can drop rows older than 90 days. */
export async function pruneShareAccessLogs(): Promise<{ opens: number; attempts: number }> {
  try {
    const opens = await db().query(
      `delete from asset_library.share_link_opens where opened_at < now() - interval '90 days'`,
    );
    const attempts = await db().query(
      `delete from asset_library.share_link_access_attempts where attempted_at < now() - interval '90 days'`,
    );
    return { opens: opens.rowCount ?? 0, attempts: attempts.rowCount ?? 0 };
  } catch (error) {
    if (isMissingRelation(error)) return { opens: 0, attempts: 0 };
    throw error;
  }
}
