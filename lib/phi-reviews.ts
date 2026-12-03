import "server-only";

import { logAudit } from "./audit";
import {
  phiSeverity,
  screenDocumentIsIllegible,
  type PhiAssetView,
  type PhiCategory,
  type PhiSeverity,
} from "./ai-analysis-rules";
import { isUuid } from "./assets";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

export type { PhiAssetView };

const OPEN_SQL = `an.phi_severity = 'review'
  and not exists (
    select 1 from asset_library.asset_phi_reviews r
     where r.asset_id = an.asset_id
       and r.source_fingerprint = an.source_fingerprint
  )`;

type PhiRow = {
  asset_id: string;
  phi_severity: PhiSeverity;
  phi_flags: string[];
  phi_reasons: string[];
  source_fingerprint: string | null;
  visible_text: string | null;
  open: boolean;
};

function toView(row: PhiRow | undefined): PhiAssetView | null {
  if (!row) return null;
  const categories = (row.phi_flags ?? []).filter((flag): flag is PhiCategory =>
    [
      "person_name",
      "identifiable_face",
      "date_of_birth",
      "medical_info",
      "medical_record_number",
      "room_or_bed_number",
      "wristband_or_badge",
      "screen_or_document",
      "contact_info",
    ].includes(flag),
  );
  const reasons = row.phi_reasons ?? [];
  const illegibleScreen = screenDocumentIsIllegible({
    categories,
    reasons,
    visibleText: row.visible_text,
  });
  const severity = phiSeverity(categories, { illegibleScreen });
  return {
    severity,
    categories,
    reasons,
    open: severity === "review" && row.open,
    fingerprint: row.source_fingerprint,
    illegibleScreen,
  };
}

export async function phiViewsForAssets(assetIds: readonly string[]): Promise<Record<string, PhiAssetView>> {
  const ids = assetIds.filter((id) => isUuid(id));
  if (ids.length === 0) return {};
  try {
    const { rows } = await db().query<PhiRow>(
      `select an.asset_id::text as asset_id, an.phi_severity, an.phi_flags, an.phi_reasons,
              an.source_fingerprint, an.visible_text, (${OPEN_SQL}) as open
         from asset_library.asset_ai_analysis an
        where an.asset_id = any($1::uuid[])`,
      [ids],
    );
    const out: Record<string, PhiAssetView> = {};
    for (const row of rows) {
      const view = toView(row);
      if (view) out[row.asset_id] = view;
    }
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return {};
    throw error;
  }
}

export async function openPhiIds(assetIds: readonly string[]): Promise<Set<string>> {
  const views = await phiViewsForAssets(assetIds);
  return new Set(Object.entries(views).filter(([, view]) => view.open).map(([id]) => id));
}

export async function recordPhiReview(input: PhiReviewInput): Promise<void> {
  await recordPhiReviews([input]);
}

type PhiReviewInput = {
  assetId: string;
  fingerprint: string;
  outcome: "no_phi" | "checked_on_approve";
  email: string;
  categories: readonly string[];
};

/** `recordPhiReview` for many files: one insert, one Activity write (Review's batch Approve). */
export async function recordPhiReviews(inputs: readonly PhiReviewInput[]): Promise<void> {
  if (inputs.length === 0) return;
  await db().query(
    `insert into asset_library.asset_phi_reviews (asset_id, source_fingerprint, outcome, reviewed_by_email)
     select * from unnest($1::uuid[], $2::text[], $3::text[], $4::text[])`,
    [inputs.map((i) => i.assetId), inputs.map((i) => i.fingerprint), inputs.map((i) => i.outcome), inputs.map((i) => i.email)],
  );
  logAudit(
    inputs.map((input) => ({
      actorEmail: input.email,
      action: input.outcome === "no_phi" ? "ai.phi_cleared" : "ai.phi_checked",
      entityType: "asset",
      entityId: input.assetId,
      assetId: input.assetId,
      after: { phi_flags: [...input.categories], outcome: input.outcome },
      summary: `PHI ${input.outcome}: ${input.categories.join(", ")}`,
    })),
  );
}

export type PhiQueueRow = {
  id: string;
  filename: string;
  mime_type: string;
  cloudinary_url: string;
  status: string;
  categories: string[];
  reasons: string[];
  analyzed_at: string | null;
};

/** Every open PHI flag (newest reading first), less the unreadable-screen ones. */
export async function listOpenPhiQueue(): Promise<PhiQueueRow[]> {
  return (await listOpenPhiQueuePage({ offset: 0, limit: null })).rows;
}

/**
 * One screen of the PHI tab (Nov 12, 2026 speed list, item 12): `limit` flagged files from
 * `offset` in the queue's order. Unreadable-screen flags are left out after reading (the rule is
 * code, `screenDocumentIsIllegible`), so `consumed` says how many queue rows this read; the next
 * batch starts after them. `limit: null` reads every one.
 */
export async function listOpenPhiQueuePage(window: { offset: number; limit: number | null }): Promise<{
  rows: PhiQueueRow[];
  consumed: number;
  hasMore: boolean;
}> {
  const limit = window.limit == null ? null : Math.max(1, Math.min(Math.floor(window.limit), 500));
  const offset = Math.max(0, Math.min(Math.floor(window.offset), 100_000));
  try {
    const { rows } = await db().query<PhiQueueRow & { visible_text: string | null }>(
      `select a.id::text as id, a.filename, a.mime_type, a.cloudinary_url, a.status::text as status,
              an.phi_flags as categories, an.phi_reasons as reasons, an.analyzed_at::text as analyzed_at,
              an.visible_text
         from asset_library.asset_ai_analysis an
         join asset_library.assets a on a.id = an.asset_id
        where ${OPEN_SQL}
        order by an.analyzed_at desc nulls last, a.created_at desc, a.id desc${limit == null ? "" : ` limit ${limit + 1}`}${offset > 0 ? ` offset ${offset}` : ""}`,
    );
    const hasMore = limit != null && rows.length > limit;
    const read = hasMore ? rows.slice(0, limit as number) : rows;
    return {
      rows: read
        .filter(
          (row) =>
            !screenDocumentIsIllegible({
              categories: row.categories ?? [],
              reasons: row.reasons ?? [],
              visibleText: row.visible_text,
            }),
        )
        .map((row) => {
          // The text found in the picture stays on the server.
          const out: PhiQueueRow & { visible_text?: string | null } = { ...row };
          delete out.visible_text;
          return out;
        }),
      consumed: read.length,
      hasMore,
    };
  } catch (error) {
    if (isMissingRelation(error)) return { rows: [], consumed: 0, hasMore: false };
    throw error;
  }
}

/** How many files the PHI tab lists, without reading their names or text. */
export async function countOpenPhiQueue(): Promise<number> {
  try {
    const { rows } = await db().query<{ categories: string[] | null; reasons: string[] | null; blank: boolean }>(
      `select an.phi_flags as categories, an.phi_reasons as reasons,
              btrim(coalesce(an.visible_text, '')) = '' as blank
         from asset_library.asset_ai_analysis an
         join asset_library.assets a on a.id = an.asset_id
        where ${OPEN_SQL}`,
    );
    return rows.filter(
      (row) =>
        !screenDocumentIsIllegible({
          categories: row.categories ?? [],
          reasons: row.reasons ?? [],
          visibleText: row.blank ? "" : "x",
        }),
    ).length;
  } catch (error) {
    if (isMissingRelation(error)) return 0;
    throw error;
  }
}

export async function visibleTextForAsset(assetId: string): Promise<{
  text: string;
  severity: PhiSeverity;
} | null> {
  if (!isUuid(assetId)) return null;
  try {
    const { rows } = await db().query<{ visible_text: string | null; phi_severity: PhiSeverity }>(
      `select visible_text, phi_severity
         from asset_library.asset_ai_analysis
        where asset_id = $1::uuid and status = 'done'`,
      [assetId],
    );
    const row = rows[0];
    if (!row) return null;
    return { text: row.visible_text ?? "", severity: row.phi_severity };
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}
