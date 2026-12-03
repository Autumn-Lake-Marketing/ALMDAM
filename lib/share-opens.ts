/**
 * Share-link open counter. Opens are written to share_link_opens and the activity log.
 * They do not create bell notifications. The nightly job still closes each finished day
 * so the same day is not scanned again.
 */

import { buildAuditSummary, logAudit } from "./audit";
import { db } from "./db";
import { shareDownloadActor } from "./library-share";
import { shortId } from "./notification-rules";
import { normalizeAuthEmail } from "./auth-rules";
import { insertShareOpen } from "./share-open-log";

type OpenRow = {
  open_count: number;
  first_opened_at: string;
  opens_on: string;
  opens_on_count: number;
  rollup_notified_on: string | null;
  created_by_email: string | null;
  collection_id: string;
};

const TABLES = {
  library: "asset_library.library_share_links",
  gallery: "asset_library.collection_share_links",
} as const;

export type ShareOpenKind = keyof typeof TABLES;

export async function recordShareOpen(input: {
  kind: ShareOpenKind;
  linkId: string;
  token: string;
  actorEmail?: string | null;
  accessMode?: string | null;
  ipHash?: string | null;
}): Promise<void> {
  const table = TABLES[input.kind];
  let row: OpenRow | undefined;
  try {
    const result = await db().query<OpenRow>(
      `update ${table}
          set open_count = open_count + 1,
              first_opened_at = coalesce(first_opened_at, now()),
              opens_on_count = case when opens_on = (now() at time zone 'utc')::date
                                    then opens_on_count + 1 else 1 end,
              opens_on = (now() at time zone 'utc')::date
        where id = $1::uuid
        returning open_count,
                  first_opened_at::text as first_opened_at,
                  opens_on::text as opens_on,
                  opens_on_count,
                  rollup_notified_on::text as rollup_notified_on,
                  created_by_email,
                  collection_id::text as collection_id`,
      [input.linkId],
    );
    row = result.rows[0];
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42703" || code === "42P01") return;
    throw error;
  }
  if (!row) return;

  const viewerEmail = normalizeAuthEmail(input.actorEmail ?? "");
  await insertShareOpen({
    kind: input.kind,
    linkId: input.linkId,
    viewerEmail,
    accessMode: input.accessMode === "password" || input.accessMode === "login" ? input.accessMode : "link",
    ipHash: input.ipHash ?? null,
  });

  const actor = viewerEmail ?? shareDownloadActor(input.token);
  logAudit({
    actorEmail: actor,
    action: "share_link.opened",
    entityType: input.kind === "gallery" ? "gallery_link" : "share_link",
    entityId: input.linkId,
    summary: buildAuditSummary({
      action: "share_link.opened",
      actorEmail: actor,
      detail: shortId(input.linkId),
    }),
    after: { open_count: row.open_count },
  });
}

/** Closes finished UTC days. Does not send a bell notification. */
export async function rollupShareOpens(): Promise<{ sent: number }> {
  for (const kind of ["library", "gallery"] as const) {
    const table = TABLES[kind];
    let rows: (OpenRow & { id: string })[] = [];
    try {
      const result = await db().query<OpenRow & { id: string }>(
        `select id::text as id,
                open_count,
                first_opened_at::text as first_opened_at,
                opens_on::text as opens_on,
                opens_on_count,
                rollup_notified_on::text as rollup_notified_on,
                created_by_email,
                collection_id::text as collection_id
           from ${table}
          where opens_on is not null
            and opens_on < (now() at time zone 'utc')::date
            and (rollup_notified_on is null or rollup_notified_on < opens_on)
            and opens_on_count > 0`,
      );
      rows = result.rows;
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
      if (code === "42703" || code === "42P01") continue;
      throw error;
    }

    for (const row of rows) {
      await db().query(`update ${table} set rollup_notified_on = opens_on where id = $1::uuid`, [row.id]);
    }
  }
  return { sent: 0 };
}
