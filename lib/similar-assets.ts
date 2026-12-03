import "server-only";

import { db } from "./db";
import { isUuid } from "./assets";
import { mergeSimilar, SIMILAR_CANDIDATE_SQL, SIMILAR_LIMIT, tagOverlapScore, type SimilarHit } from "./similar-assets-rules";
import { isMissingRelation } from "./pg-errors";
import type { Access } from "./access-grant-rules";
import { canOpenFile } from "./mcp-vision-rules";

export type SimilarAssetCard = {
  id: string;
  filename: string;
  mime_type: string;
  cloudinary_url: string;
  status: string;
  core_kit_id: string | null;
};

const GENERIC_SQL = `('person','people','indoor','outdoor','adult','human','man','woman','face','portrait','clothing','smile')`;

/**
 * More like this for one starting file, or null when there is no such file or this person could
 * not open it on the file page (pending and rejected need the Review queue, archived needs
 * Approver: `canOpenFile`, the check view_asset shares). Callers answer null with the same "not
 * found" either way, so a refusal does not say whether the file exists. Without this check the
 * results would tell someone which approved files resemble a file they may not open. Run the
 * read-time expiry and release checks first, so the status is current.
 */
export async function listSimilarAssets(assetId: string, access: Access): Promise<SimilarAssetCard[] | null> {
  if (!isUuid(assetId)) return null;
  const { rows } = await db().query<{ status: string }>(
    `select status::text as status from asset_library.assets where id = $1::uuid`,
    [assetId],
  );
  if (!rows[0] || !canOpenFile(rows[0].status, access, assetId)) return null;
  return similarTo(assetId);
}

async function similarTo(assetId: string): Promise<SimilarAssetCard[]> {
  const visible = SIMILAR_CANDIDATE_SQL;
  let vectorIds: SimilarHit[] = [];
  try {
    const { rows } = await db().query<{ asset_id: string; similarity: number }>(
      `select s.asset_id::text as asset_id, s.similarity
         from asset_library.similar_asset_embeddings($1::uuid, 60) s
         join asset_library.assets a on a.id = s.asset_id
        where ${visible}
          and a.id <> $1::uuid`,
      [assetId],
    );
    vectorIds = rows.map((row) => ({ assetId: row.asset_id, score: Number(row.similarity) }));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }

  const needTags = vectorIds.length < SIMILAR_LIMIT;
  let tagIds: SimilarHit[] = [];
  if (needTags) {
    const { rows } = await db().query<{
      id: string;
      shared_descriptive: string[] | null;
      shared_ai: string[] | null;
      shared_facility: boolean;
      same_type: boolean;
    }>(
      `with source as (
         select a.id, split_part(a.mime_type, '/', 1) as kind
           from asset_library.assets a
          where a.id = $1::uuid
       ),
       descriptive as (
         select adt.descriptive_tag_id
           from asset_library.asset_descriptive_tags adt
          where adt.asset_id = $1::uuid
       ),
       ai as (
         select aat.ai_tag_id
           from asset_library.asset_ai_tags aat
           join asset_library.ai_tags t on t.id = aat.ai_tag_id
          where aat.asset_id = $1::uuid
            and lower(t.name) not in ${GENERIC_SQL}
       ),
       facilities as (
         select af.facility_id from asset_library.asset_facilities af where af.asset_id = $1::uuid
       )
       select a.id::text as id,
              coalesce((
                select array_agg(t.name)
                  from asset_library.asset_descriptive_tags adt
                  join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                 where adt.asset_id = a.id
                   and adt.descriptive_tag_id in (select descriptive_tag_id from descriptive)
              ), '{}') as shared_descriptive,
              coalesce((
                select array_agg(t.name)
                  from asset_library.asset_ai_tags aat
                  join asset_library.ai_tags t on t.id = aat.ai_tag_id
                 where aat.asset_id = a.id
                   and aat.ai_tag_id in (select ai_tag_id from ai)
              ), '{}') as shared_ai,
              exists (
                select 1 from asset_library.asset_facilities af
                 where af.asset_id = a.id
                   and af.facility_id in (select facility_id from facilities)
              ) as shared_facility,
              split_part(a.mime_type, '/', 1) = (select kind from source) as same_type
         from asset_library.assets a
        where a.id <> $1::uuid
          and ${visible}
          and (
            exists (
              select 1 from asset_library.asset_descriptive_tags adt
               where adt.asset_id = a.id
                 and adt.descriptive_tag_id in (select descriptive_tag_id from descriptive)
            )
            or exists (
              select 1 from asset_library.asset_ai_tags aat
               where aat.asset_id = a.id
                 and aat.ai_tag_id in (select ai_tag_id from ai)
            )
            or exists (
              select 1 from asset_library.asset_facilities af
               where af.asset_id = a.id
                 and af.facility_id in (select facility_id from facilities)
            )
          )
        limit 80`,
      [assetId],
    );
    tagIds = rows
      .map((row) => ({
        assetId: row.id,
        score: tagOverlapScore({
          sharedDescriptive: row.shared_descriptive ?? [],
          sharedAi: row.shared_ai ?? [],
          sharedFacility: row.shared_facility,
          sameContentType: row.same_type,
        }),
      }))
      .filter((hit) => hit.score > 0);
  }

  const merged = mergeSimilar(vectorIds, tagIds, SIMILAR_LIMIT);
  if (merged.length === 0) return [];
  const ids = merged.map((hit) => hit.assetId);
  const { rows } = await db().query<SimilarAssetCard>(
    `select a.id::text as id, a.filename, a.mime_type, a.cloudinary_url, a.status::text as status,
            (select v.kit_id::text from asset_library.core_kit_variants v where v.asset_id = a.id) as core_kit_id
       from asset_library.assets a
      where a.id = any($1::uuid[])
        and ${visible}`,
    [ids],
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is SimilarAssetCard => Boolean(row));
}
