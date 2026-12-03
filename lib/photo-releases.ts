import "server-only";
import type { PoolClient } from "pg";
import { buildAuditSummary, logAudit } from "./audit";
import { db } from "./db";
import { isUuid } from "./assets";
import {
  RELEASE_SYSTEM_ACTOR,
  RELEASE_WARNING_DAYS,
  addDays,
  aiSuggestsPeople,
  evaluatePrivacyGate,
  isPrivacyItem,
  isReleaseScope,
  releaseStatus,
  utcToday,
  type PrivacyAnswer,
  type PrivacyGate,
  type PrivacyItem,
  type PrivacyState,
  type ReleaseInput,
  type ReleaseScope,
  type ReleaseStatus,
  type SubjectType,
} from "./photo-release-rules";

export type ReleaseSubject = {
  id: string;
  full_name: string;
  subject_type: SubjectType;
  is_minor: boolean;
  guardian_name: string | null;
};

/** Never includes the storage object path; see getReleaseFormObject. */
export type PhotoRelease = {
  id: string;
  facility_id: string | null;
  facility_name: string | null;
  signed_on: string;
  expires_on: string | null;
  scopes: ReleaseScope[];
  notes: string | null;
  has_form: boolean;
  form_filename: string | null;
  form_mime_type: string | null;
  form_size_bytes: number | null;
  form_uploaded_at: string | null;
  form_uploaded_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  subjects: ReleaseSubject[];
  linked_asset_count: number;
  status: ReleaseStatus;
};

/** Release as seen from an asset (detail, review). */
export type LinkedRelease = {
  id: string;
  facility_name: string | null;
  signed_on: string;
  expires_on: string | null;
  revoked_at: string | null;
  scopes: ReleaseScope[];
  has_form: boolean;
  status: ReleaseStatus;
  subjects: Pick<ReleaseSubject, "full_name" | "subject_type" | "is_minor">[];
  linked_at: string;
  linked_by: string;
};

export type ReleaseAsset = {
  id: string;
  filename: string;
  cloudinary_url: string;
  mime_type: string;
  status: string;
  restriction_reason: string | null;
  linked_at: string;
  linked_by: string;
};

export type PrivacyHistoryRow = {
  id: string;
  item: PrivacyItem;
  checked: boolean;
  intended_uses: ReleaseScope[] | null;
  checked_by: string;
  checked_at: string;
  current_version: boolean;
};

const SUBJECTS_JSON = `coalesce(
  (select json_agg(json_build_object(
            'id', s.id::text, 'full_name', s.full_name, 'subject_type', s.subject_type,
            'is_minor', s.is_minor, 'guardian_name', s.guardian_name) order by s.position)
     from asset_library.photo_release_subjects s
    where s.release_id = r.id),
  '[]'::json
) as subjects`;

const releaseSelect = (extraColumns = "") => `select r.id::text as id,
       r.facility_id::text as facility_id,
       f.name as facility_name,
       r.signed_on::text as signed_on,
       r.expires_on::text as expires_on,
       r.scopes,
       r.notes,
       (r.form_object_path is not null) as has_form,
       r.form_filename, r.form_mime_type,
       r.form_size_bytes::int as form_size_bytes,
       r.form_uploaded_at::text as form_uploaded_at,
       r.form_uploaded_by,
       r.revoked_at::text as revoked_at, r.revoked_by, r.revoke_reason,
       r.created_by,
       r.created_at::text as created_at,
       r.updated_at::text as updated_at,
       ${SUBJECTS_JSON},
       (select count(*)::int from asset_library.asset_releases ar
         where ar.release_id = r.id and ar.removed_at is null) as linked_asset_count${extraColumns}
  from asset_library.photo_releases r
  left join asset_library.facilities f on f.id = r.facility_id`;

const RELEASE_SELECT = releaseSelect();

type ReleaseRow = Omit<PhotoRelease, "status">;

function asScopes(value: unknown): ReleaseScope[] {
  return Array.isArray(value) ? value.filter(isReleaseScope) : [];
}

function mapRelease(row: ReleaseRow, today: string): PhotoRelease {
  return {
    ...row,
    scopes: asScopes(row.scopes),
    subjects: Array.isArray(row.subjects) ? row.subjects : [],
    status: releaseStatus(row, today),
  };
}

/**
 * One screen of the Releases list (Nov 12, 2026 speed list, item 12): `limit` releases from
 * `offset`, newest first, and whether there are more (one extra row is read to know).
 */
export async function listReleasesPage(filter: { q?: string; offset: number; limit: number }): Promise<{
  releases: PhotoRelease[];
  hasMore: boolean;
}> {
  const limit = Math.max(1, Math.min(Math.floor(filter.limit), 500));
  const rows = await listReleases({ q: filter.q, offset: filter.offset, limit: limit + 1 });
  return { releases: rows.slice(0, limit), hasMore: rows.length > limit };
}

export async function listReleases(filter?: { q?: string; offset?: number; limit?: number }): Promise<PhotoRelease[]> {
  const params: string[] = [];
  let where = "";
  const q = filter?.q?.trim();
  if (q) {
    params.push(q);
    where = `where exists (
        select 1 from asset_library.photo_release_subjects s
         where s.release_id = r.id
           and (position(lower($1) in lower(s.full_name)) > 0
                or position(lower($1) in lower(coalesce(s.guardian_name, ''))) > 0)
      ) or position(lower($1) in lower(coalesce(f.name, ''))) > 0`;
  }
  const limit = filter?.limit != null && filter.limit > 0 ? ` limit ${Math.floor(filter.limit)}` : "";
  const offset = limit && filter?.offset != null && filter.offset > 0 ? ` offset ${Math.min(Math.floor(filter.offset), 100_000)}` : "";
  const { rows } = await db().query<ReleaseRow>(
    `${RELEASE_SELECT} ${where} order by r.created_at desc, r.id desc${limit}${offset}`,
    params,
  );
  const today = utcToday();
  return rows.map((row) => mapRelease(row, today));
}

export async function getRelease(id: string): Promise<PhotoRelease | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<ReleaseRow>(`${RELEASE_SELECT} where r.id = $1`, [id]);
  return rows[0] ? mapRelease(rows[0], utcToday()) : null;
}

/** Active releases offered in the "Link a release" pickers. */
export async function listLinkableReleases(): Promise<PhotoRelease[]> {
  const today = utcToday();
  const { rows } = await db().query<ReleaseRow>(
    `${RELEASE_SELECT}
      where r.revoked_at is null and (r.expires_on is null or r.expires_on > $1::date)
      order by r.created_at desc, r.id desc`,
    [today],
  );
  return rows.map((row) => mapRelease(row, today));
}

async function insertSubjects(client: PoolClient, releaseId: string, input: ReleaseInput): Promise<void> {
  for (let i = 0; i < input.subjects.length; i++) {
    const s = input.subjects[i];
    await client.query(
      `insert into asset_library.photo_release_subjects
         (release_id, position, full_name, subject_type, is_minor, guardian_name)
       values ($1, $2, $3, $4, $5, $6)`,
      [releaseId, i, s.full_name, s.subject_type, s.is_minor, s.guardian_name],
    );
  }
}

async function inTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const out = await run(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export class ReleaseError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = "ReleaseError";
  }
}

export async function createRelease(input: ReleaseInput, actor: string): Promise<string> {
  return inTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `insert into asset_library.photo_releases
         (facility_id, signed_on, expires_on, scopes, notes, created_by)
       values ($1::uuid, $2::date, $3::date, $4::text[], $5, $6)
       returning id::text as id`,
      [input.facility_id, input.signed_on, input.expires_on, input.scopes, input.notes, actor],
    );
    await insertSubjects(client, rows[0].id, input);
    return rows[0].id;
  });
}

/** Revoked releases are final and cannot be edited. Re-checks linked assets afterwards. */
export async function updateRelease(id: string, input: ReleaseInput): Promise<void> {
  if (!isUuid(id)) throw new ReleaseError("Release not found.", 404);
  await inTransaction(async (client) => {
    const { rows } = await client.query<{ revoked: boolean }>(
      `select (revoked_at is not null) as revoked from asset_library.photo_releases where id = $1 for update`,
      [id],
    );
    if (rows.length === 0) throw new ReleaseError("Release not found.", 404);
    if (rows[0].revoked) throw new ReleaseError("A revoked release cannot be edited.", 409);
    await client.query(
      `update asset_library.photo_releases
          set facility_id = $2::uuid, signed_on = $3::date, expires_on = $4::date,
              scopes = $5::text[], notes = $6
        where id = $1`,
      [id, input.facility_id, input.signed_on, input.expires_on, input.scopes, input.notes],
    );
    await client.query(`delete from asset_library.photo_release_subjects where release_id = $1`, [id]);
    await insertSubjects(client, id, input);
  });
  await enforceReleaseRestrictions({ releaseId: id });
}

/**
 * Hard delete is allowed only for a release that was never linked to an asset.
 * Returns the storage object path (if any) so the caller can remove the file.
 */
export async function deleteUnlinkedRelease(
  id: string,
): Promise<{ ok: true; formPath: string | null } | { ok: false; error: string; status: number }> {
  if (!isUuid(id)) return { ok: false, error: "Release not found.", status: 404 };
  return inTransaction(async (client) => {
    const { rows } = await client.query<{ form_object_path: string | null; ever_linked: boolean }>(
      `select r.form_object_path,
              exists (select 1 from asset_library.asset_releases ar where ar.release_id = r.id) as ever_linked
         from asset_library.photo_releases r
        where r.id = $1
        for update`,
      [id],
    );
    if (rows.length === 0) return { ok: false as const, error: "Release not found.", status: 404 };
    if (rows[0].ever_linked) {
      return {
        ok: false as const,
        error: "This release has been linked to assets. Revoke it instead of deleting.",
        status: 409,
      };
    }
    await client.query(`delete from asset_library.photo_releases where id = $1`, [id]);
    return { ok: true as const, formPath: rows[0].form_object_path };
  });
}

export async function revokeRelease(
  id: string,
  reason: string,
  actor: string,
): Promise<{ restricted: number }> {
  if (!isUuid(id)) throw new ReleaseError("Release not found.", 404);
  const { rows } = await db().query<{ id: string }>(
    `update asset_library.photo_releases
        set revoked_at = now(), revoked_by = $2, revoke_reason = $3
      where id = $1 and revoked_at is null
      returning id`,
    [id, actor, reason],
  );
  if (rows.length === 0) {
    const existing = await getRelease(id);
    if (!existing) throw new ReleaseError("Release not found.", 404);
    throw new ReleaseError("This release is already revoked.", 409);
  }
  const { restricted } = await enforceReleaseRestrictions({ releaseId: id });
  return { restricted: restricted.length };
}

export async function getReleaseFormObject(
  id: string,
): Promise<{ path: string; filename: string; mime: string } | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ path: string | null; filename: string | null; mime: string | null }>(
    `select form_object_path as path, form_filename as filename, form_mime_type as mime
       from asset_library.photo_releases where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row?.path || !row.filename || !row.mime) return null;
  return { path: row.path, filename: row.filename, mime: row.mime };
}

/** Points the release at a newly uploaded form. Returns the previous object path, if any. */
export async function setReleaseForm(
  id: string,
  form: { path: string; filename: string; mime: string; size: number },
  actor: string,
): Promise<{ previousPath: string | null }> {
  return inTransaction(async (client) => {
    const { rows } = await client.query<{ path: string | null; revoked: boolean }>(
      `select form_object_path as path, (revoked_at is not null) as revoked
         from asset_library.photo_releases where id = $1 for update`,
      [id],
    );
    if (rows.length === 0) throw new ReleaseError("Release not found.", 404);
    if (rows[0].revoked) throw new ReleaseError("A revoked release cannot be changed.", 409);
    await client.query(
      `update asset_library.photo_releases
          set form_object_path = $2, form_filename = $3, form_mime_type = $4,
              form_size_bytes = $5, form_uploaded_at = now(), form_uploaded_by = $6
        where id = $1`,
      [id, form.path, form.filename, form.mime, form.size, actor],
    );
    return { previousPath: rows[0].path };
  });
}

export async function listReleaseAssets(releaseId: string): Promise<ReleaseAsset[]> {
  if (!isUuid(releaseId)) return [];
  const { rows } = await db().query<ReleaseAsset>(
    `select a.id::text as id, a.filename, a.cloudinary_url, a.mime_type, a.status::text as status,
            a.restriction_reason, ar.linked_at::text as linked_at, ar.linked_by
       from asset_library.asset_releases ar
       join asset_library.assets a on a.id = ar.asset_id
      where ar.release_id = $1 and ar.removed_at is null
      order by ar.linked_at desc, a.id`,
    [releaseId],
  );
  return rows;
}

/** Only an active release can be newly linked; linking an expired one would restrict the asset at once. */
export async function linkReleaseToAsset(releaseId: string, assetId: string, actor: string): Promise<void> {
  if (!isUuid(releaseId) || !isUuid(assetId)) throw new ReleaseError("Not found.", 404);
  const release = await getRelease(releaseId);
  if (!release) throw new ReleaseError("Release not found.", 404);
  if (release.status !== "active") {
    throw new ReleaseError(`This release is ${release.status} and cannot be linked.`, 409);
  }
  const { rows: assets } = await db().query<{ id: string }>(
    `select id from asset_library.assets where id = $1`,
    [assetId],
  );
  if (assets.length === 0) throw new ReleaseError("Asset not found.", 404);
  await db().query(
    `insert into asset_library.asset_releases (asset_id, release_id, linked_by)
     values ($1, $2, $3)
     on conflict (asset_id, release_id) where removed_at is null do nothing`,
    [assetId, releaseId, actor],
  );
}

/** Restricts first if the link being removed is already expired or revoked, so unlinking cannot dodge it. */
export async function unlinkReleaseFromAsset(releaseId: string, assetId: string, actor: string): Promise<boolean> {
  if (!isUuid(releaseId) || !isUuid(assetId)) return false;
  await enforceReleaseRestrictions({ assetIds: [assetId] });
  const { rowCount } = await db().query(
    `update asset_library.asset_releases
        set removed_at = now(), removed_by = $3
      where release_id = $1 and asset_id = $2 and removed_at is null`,
    [releaseId, assetId, actor],
  );
  return (rowCount ?? 0) > 0;
}

type LinkedReleaseRow = Omit<LinkedRelease, "status"> & { asset_id: string };

export async function listAssetReleases(assetIds: string[]): Promise<Record<string, LinkedRelease[]>> {
  const ids = [...new Set(assetIds.filter(isUuid))];
  const out: Record<string, LinkedRelease[]> = {};
  if (ids.length === 0) return out;
  const { rows } = await db().query<LinkedReleaseRow>(
    `select ar.asset_id::text as asset_id,
            r.id::text as id,
            f.name as facility_name,
            r.signed_on::text as signed_on,
            r.expires_on::text as expires_on,
            r.revoked_at::text as revoked_at,
            r.scopes,
            (r.form_object_path is not null) as has_form,
            coalesce(
              (select json_agg(json_build_object(
                        'full_name', s.full_name, 'subject_type', s.subject_type, 'is_minor', s.is_minor)
                        order by s.position)
                 from asset_library.photo_release_subjects s where s.release_id = r.id),
              '[]'::json
            ) as subjects,
            ar.linked_at::text as linked_at,
            ar.linked_by
       from asset_library.asset_releases ar
       join asset_library.photo_releases r on r.id = ar.release_id
       left join asset_library.facilities f on f.id = r.facility_id
      where ar.asset_id = any($1::uuid[]) and ar.removed_at is null
      order by ar.linked_at, r.id`,
    [ids],
  );
  const today = utcToday();
  for (const { asset_id, ...row } of rows) {
    (out[asset_id] ??= []).push({
      ...row,
      scopes: asScopes(row.scopes),
      subjects: Array.isArray(row.subjects) ? row.subjects : [],
      status: releaseStatus(row, today),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Auto-restrict
// ---------------------------------------------------------------------------

export type EnforceScope = {
  assetIds?: string[];
  releaseId?: string;
  collectionId?: string;
};

/**
 * Restricts every asset (in scope) that has a currently linked release that is revoked or
 * expired as of today (UTC), unless it is already Restricted. One UPDATE; safe to call on
 * every read. Revoked wins over expired for the recorded reason.
 */
export async function enforceReleaseRestrictions(
  scope: EnforceScope = {},
): Promise<{ restricted: { id: string; reason: string }[] }> {
  const params: unknown[] = [utcToday(), RELEASE_SYSTEM_ACTOR];
  const filters: string[] = [];
  if (scope.assetIds) {
    const ids = scope.assetIds.filter(isUuid);
    if (ids.length === 0) return { restricted: [] };
    params.push(ids);
    filters.push(`ar.asset_id = any($${params.length}::uuid[])`);
  }
  if (scope.releaseId) {
    if (!isUuid(scope.releaseId)) return { restricted: [] };
    params.push(scope.releaseId);
    filters.push(`ar.asset_id in (
      select x.asset_id from asset_library.asset_releases x
       where x.release_id = $${params.length}::uuid and x.removed_at is null)`);
  }
  if (scope.collectionId) {
    if (!isUuid(scope.collectionId)) return { restricted: [] };
    params.push(scope.collectionId);
    filters.push(`ar.asset_id in (
      select ca.asset_id from asset_library.collection_assets ca
       where ca.collection_id = $${params.length}::uuid)`);
  }
  const extra = filters.length > 0 ? `and ${filters.join(" and ")}` : "";
  const { rows } = await db().query<{ id: string; reason: string }>(
    `with due as (
       select ar.asset_id,
              bool_or(r.revoked_at is not null) as revoked
         from asset_library.asset_releases ar
         join asset_library.photo_releases r on r.id = ar.release_id
        where ar.removed_at is null
          and (r.revoked_at is not null or (r.expires_on is not null and r.expires_on <= $1::date))
          ${extra}
        group by ar.asset_id
     )
     update asset_library.assets a
        set status = 'restricted',
            restriction_reason = case when due.revoked then 'release_revoked' else 'release_expired' end,
            restricted_at = now(),
            restricted_by = $2,
            approved_at = null,
            approved_by = null,
            rejection_reason = null,
            rejected_at = null,
            rejected_by = null
       from due
      where a.id = due.asset_id and a.status <> 'restricted'
      returning a.id::text as id, a.restriction_reason as reason`,
    params,
  );
  if (rows.length > 0) {
    logAudit(
      rows.map((row) => ({
        actorEmail: RELEASE_SYSTEM_ACTOR,
        action: "release.auto_restrict",
        entityType: "asset" as const,
        entityId: row.id,
        assetId: row.id,
        summary: buildAuditSummary({ action: "release.auto_restrict", actorEmail: RELEASE_SYSTEM_ACTOR }),
        after: { restriction_reason: row.reason },
      })),
    );
  }
  return { restricted: rows };
}

export type ExpiringRelease = PhotoRelease & { unrestricted_asset_count: number };

/** Active releases expiring within the window, and expired/revoked ones whose assets are not all Restricted yet. */
export async function listReleaseWatchlist(windowDays: number = RELEASE_WARNING_DAYS): Promise<{
  expiringSoon: ExpiringRelease[];
  pendingCleanup: ExpiringRelease[];
}> {
  const today = utcToday();
  const until = addDays(today, windowDays);
  const select = releaseSelect(`,
       (select count(*)::int
          from asset_library.asset_releases ar
          join asset_library.assets a on a.id = ar.asset_id
         where ar.release_id = r.id and ar.removed_at is null and a.status <> 'restricted'
       ) as unrestricted_asset_count`);
  const { rows } = await db().query<ReleaseRow & { unrestricted_asset_count: number }>(
    `select * from (${select}) base
      where (base.revoked_at is null
             and base.expires_on::date > $1::date and base.expires_on::date <= $2::date)
         or (base.unrestricted_asset_count > 0
             and (base.revoked_at is not null or base.expires_on::date <= $1::date))
      order by base.expires_on nulls last, base.created_at`,
    [today, until],
  );
  const expiringSoon: ExpiringRelease[] = [];
  const pendingCleanup: ExpiringRelease[] = [];
  for (const { unrestricted_asset_count, ...row } of rows) {
    const mapped = { ...mapRelease(row, today), unrestricted_asset_count };
    (mapped.status === "active" ? expiringSoon : pendingCleanup).push(mapped);
  }
  return { expiringSoon, pendingCleanup };
}

export async function countExpiringReleases(windowDays: number = RELEASE_WARNING_DAYS): Promise<number> {
  const today = utcToday();
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n from asset_library.photo_releases
      where revoked_at is null and expires_on > $1::date and expires_on <= $2::date`,
    [today, addDays(today, windowDays)],
  );
  return rows[0]?.n ?? 0;
}

// ---------------------------------------------------------------------------
// Review privacy checklist
// ---------------------------------------------------------------------------

type CheckRow = {
  asset_id: string;
  item: string;
  checked: boolean;
  intended_uses: string[] | null;
  checked_by: string;
  checked_at: string;
};

/** Latest answer per item, counting only rows recorded against the asset's current file version. */
export async function listPrivacyState(assetIds: string[]): Promise<Record<string, PrivacyState>> {
  const ids = [...new Set(assetIds.filter(isUuid))];
  const out: Record<string, PrivacyState> = {};
  if (ids.length === 0) return out;
  const { rows } = await db().query<CheckRow>(
    `select distinct on (c.asset_id, c.item)
            c.asset_id::text as asset_id, c.item, c.checked, c.intended_uses,
            c.checked_by, c.checked_at::text as checked_at
       from asset_library.review_privacy_checks c
       join asset_library.assets a on a.id = c.asset_id
      where c.asset_id = any($1::uuid[])
        and c.version_id is not distinct from a.current_version_id
      order by c.asset_id, c.item, c.checked_at desc, c.id desc`,
    [ids],
  );
  for (const row of rows) {
    if (!isPrivacyItem(row.item)) continue;
    const answer: PrivacyAnswer = {
      checked: row.checked,
      intended_uses: row.intended_uses ? asScopes(row.intended_uses) : null,
      checked_by: row.checked_by,
      checked_at: row.checked_at,
    };
    (out[row.asset_id] ??= {})[row.item] = answer;
  }
  return out;
}

export async function listPrivacyHistory(assetId: string, limit = 100): Promise<PrivacyHistoryRow[]> {
  if (!isUuid(assetId)) return [];
  const { rows } = await db().query<PrivacyHistoryRow & { item: string }>(
    `select c.id::text as id, c.item, c.checked, c.intended_uses, c.checked_by,
            c.checked_at::text as checked_at,
            (c.version_id is not distinct from a.current_version_id) as current_version
       from asset_library.review_privacy_checks c
       join asset_library.assets a on a.id = c.asset_id
      where c.asset_id = $1
      order by c.checked_at desc, c.id desc
      limit $2`,
    [assetId, limit],
  );
  return rows
    .filter((row): row is PrivacyHistoryRow => isPrivacyItem(row.item))
    .map((row) => ({ ...row, intended_uses: row.intended_uses ? asScopes(row.intended_uses) : null }));
}

export async function recordPrivacyCheck(
  assetId: string,
  check: { item: PrivacyItem; checked: boolean; intended_uses: ReleaseScope[] | null },
  actor: string,
): Promise<void> {
  const { rowCount } = await db().query(
    `insert into asset_library.review_privacy_checks
       (asset_id, version_id, item, checked, intended_uses, checked_by)
     select a.id, a.current_version_id, $2, $3, $4::text[], $5
       from asset_library.assets a
      where a.id = $1`,
    [assetId, check.item, check.checked, check.intended_uses, actor],
  );
  if (!rowCount) throw new ReleaseError("Asset not found.", 404);
}

/** Server-side Approve gate: same rules the Review card uses, evaluated from the database. */
export async function privacyGateForAsset(assetId: string): Promise<PrivacyGate> {
  return (await privacyGatesForAssets([assetId]))[assetId];
}

/** `privacyGateForAsset` for many files in three queries (Review's batch decisions). */
export async function privacyGatesForAssets(assetIds: readonly string[]): Promise<Record<string, PrivacyGate>> {
  const ids = [...new Set(assetIds)];
  if (ids.length === 0) return {};
  const [stateMap, releaseMap, aiTags] = await Promise.all([
    listPrivacyState(ids),
    listAssetReleases(ids),
    db().query<{ asset_id: string; name: string }>(
      `select aat.asset_id::text as asset_id, t.name from asset_library.asset_ai_tags aat
         join asset_library.ai_tags t on t.id = aat.ai_tag_id
        where aat.asset_id = any($1::uuid[])`,
      [ids.filter(isUuid)],
    ),
  ]);
  const tagsByAsset = new Map<string, string[]>();
  for (const row of aiTags.rows) {
    const list = tagsByAsset.get(row.asset_id) ?? [];
    list.push(row.name);
    tagsByAsset.set(row.asset_id, list);
  }
  const today = utcToday();
  const gates: Record<string, PrivacyGate> = {};
  for (const id of ids) {
    gates[id] = evaluatePrivacyGate({
      state: stateMap[id] ?? {},
      aiPeople: aiSuggestsPeople(tagsByAsset.get(id) ?? []),
      releases: releaseMap[id] ?? [],
      today,
    });
  }
  return gates;
}
