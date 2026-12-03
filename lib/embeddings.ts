import "server-only";

import { after } from "next/server";
import { classifyGatewayError } from "./ai-gateway-errors";
import { AI_EMBED_CHUNK } from "./ai-backfill-rules";
import { embedTexts } from "./ai-gateway";
import { CORE_VARIANT_SQL } from "./ai-tag-source";
import { isUuid } from "./assets";
import { db } from "./db";
import { buildEmbeddingText, embeddingContentHash, type EmbeddingTextInput } from "./embedding-text";
import { getFeatureFlags, similarAssetsEnabled, smartSearchEnabled } from "./feature-flags";
import { EMBEDDING_DIMENSIONS } from "./ai-settings";
import { getAiSettings } from "./ai-settings-store";
import { isMissingRelation } from "./pg-errors";

export type EmbedBatchResult = {
  embedded: number;
  skipped: number;
  failed: number;
  errorCode: string | null;
};

type EmbedRow = {
  id: string;
  filename: string;
  mime_type: string;
  status: string;
  uploaded_by: string | null;
  core: boolean;
  captured_at: string | null;
  description: string | null;
  keywords: string[] | null;
  visible_text: string | null;
  phi_severity: EmbeddingTextInput["phiSeverity"];
  content_hash: string | null;
  embed_model: string | null;
  facilities: string[] | null;
  tags: string[] | null;
  ai_tags: string[] | null;
};

async function loadEmbedRows(ids: readonly string[]): Promise<EmbedRow[]> {
  const { rows } = await db().query<EmbedRow>(
    `select a.id::text as id, a.filename, a.mime_type, a.status::text as status, a.uploaded_by,
            ${CORE_VARIANT_SQL} as core,
            a.embedded_metadata->>'captured_at' as captured_at,
            an.description,
            an.keywords,
            an.visible_text,
            an.phi_severity,
            e.content_hash,
            e.model as embed_model,
            (select array_agg(f.name order by f.name)
               from asset_library.asset_facilities af
               join asset_library.facilities f on f.id = af.facility_id
              where af.asset_id = a.id) as facilities,
            (select array_agg(t.name order by t.name)
               from asset_library.asset_descriptive_tags adt
               join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
              where adt.asset_id = a.id) as tags,
            (select array_agg(t.name order by t.name)
               from asset_library.asset_ai_tags aat
               join asset_library.ai_tags t on t.id = aat.ai_tag_id
              where aat.asset_id = a.id) as ai_tags
       from asset_library.assets a
       left join asset_library.asset_ai_analysis an on an.asset_id = a.id
       left join asset_library.asset_embeddings e on e.asset_id = a.id
      where a.id = any($1::uuid[])`,
    [ids],
  );
  return rows;
}

function vectorLiteral(vector: number[]): string | null {
  if (vector.length !== EMBEDDING_DIMENSIONS) return null;
  if (vector.some((value) => !Number.isFinite(value))) return null;
  return `[${vector.join(",")}]`;
}

async function writeEmbedding(assetId: string, literal: string, model: string, hash: string): Promise<void> {
  await db().query(`select asset_library.upsert_asset_embedding($1::uuid, $2, $3, $4)`, [
    assetId,
    literal,
    model,
    hash,
  ]);
}

export async function embedAssetIds(assetIds: readonly string[]): Promise<EmbedBatchResult> {
  const result: EmbedBatchResult = { embedded: 0, skipped: 0, failed: 0, errorCode: null };
  const ids = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return result;
  const flags = await getFeatureFlags();
  if (!smartSearchEnabled(flags) && !similarAssetsEnabled(flags)) return result;
  const settings = await getAiSettings();
  let rows: EmbedRow[];
  try {
    rows = await loadEmbedRows(ids);
  } catch (error) {
    if (isMissingRelation(error)) return result;
    throw error;
  }
  const pending: { id: string; text: string; hash: string }[] = [];
  for (const row of rows) {
    if (row.status === "rejected") {
      result.skipped += 1;
      continue;
    }
    if (settings.skipCoreVariants && row.core) {
      result.skipped += 1;
      continue;
    }
    const text = buildEmbeddingText({
      filename: row.filename,
      mimeType: row.mime_type,
      facilityNames: row.facilities ?? [],
      descriptiveTags: row.tags ?? [],
      aiTags: row.ai_tags ?? [],
      description: row.description,
      keywords: row.keywords ?? [],
      visibleText: row.visible_text,
      phiSeverity: row.phi_severity,
      capturedAt: row.captured_at,
    });
    const hash = embeddingContentHash(settings.embeddingModel, text);
    if (row.content_hash === hash && row.embed_model === settings.embeddingModel) {
      result.skipped += 1;
      continue;
    }
    pending.push({ id: row.id, text, hash });
  }
  for (let index = 0; index < pending.length; index += AI_EMBED_CHUNK) {
    const chunk = pending.slice(index, index + AI_EMBED_CHUNK);
    const embedded = await embedTexts({
      label: "embed",
      model: settings.embeddingModel,
      requireZdr: settings.requireZdr,
      values: chunk.map((item) => item.text),
      feature: "embed",
      timeoutMs: 45_000,
    });
    if (!embedded.ok) {
      result.failed += chunk.length;
      result.errorCode = embedded.code;
      if (embedded.code !== "embedding_dimension_mismatch" && pausesGatewayCode(embedded.code)) break;
      continue;
    }
    for (let i = 0; i < chunk.length; i += 1) {
      const literal = vectorLiteral(embedded.vectors[i] ?? []);
      if (!literal) {
        result.failed += 1;
        result.errorCode = "embedding_dimension_mismatch";
        console.warn(`[ai] ${chunk[i].id}: embedding_dimension_mismatch`);
        continue;
      }
      try {
        await writeEmbedding(chunk[i].id, literal, settings.embeddingModel, chunk[i].hash);
        result.embedded += 1;
      } catch (error) {
        if (isMissingRelation(error)) return result;
        result.failed += 1;
        result.errorCode = classifyGatewayError(error);
        console.warn(`[ai] ${chunk[i].id}: ${result.errorCode}`);
      }
    }
  }
  return result;
}

function pausesGatewayCode(code: string): boolean {
  return code === "billing_required" || code === "insufficient_credits" || code === "budget_exceeded" || code === "auth" || code === "zdr_unavailable";
}

export function scheduleEmbedding(assetIds: readonly string[]): void {
  const ids = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return;
  after(async () => {
    try {
      await embedAssetIds(ids);
    } catch (error) {
      console.warn(`[ai] embed: ${classifyGatewayError(error)}`);
    }
  });
}
