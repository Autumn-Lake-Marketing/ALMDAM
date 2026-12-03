import "server-only";

import { logAudit } from "./audit";
import {
  analysisFingerprint,
  collapseVisibleText,
  computeRulePhiFlags,
  mergePhiFlags,
  usableRenditions,
  visionRenditionUrls,
  type PhiCategory,
  type PhiSeverity,
} from "./ai-analysis-rules";
import { analyzeImages, gatewayCredentialsPresent } from "./ai-gateway";
import { CORE_VARIANT_SQL, isCoreVariant } from "./ai-tag-source";
import { AI_DAILY_ANALYSIS_CAP } from "./ai-backfill-rules";
import { visionTaggedBy } from "./ai-settings";
import { getAiSettings } from "./ai-settings-store";
import { isUuid } from "./assets";
import { db } from "./db";
import { aiTaggingEnabled, getFeatureFlags, ocrPhiEnabled } from "./feature-flags";
import { isMissingRelation } from "./pg-errors";
import { mediaDelivery } from "./media-delivery";
import { fetchMedia } from "./media-fetch";
import { canSeeAiDescription, clampAiDescription, type AiNote } from "./ai-description-rules";
import type { Access } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";
import { aiReadingStatus, phiRuleTagNames, type ReviewAiNote } from "./ai-tag-sync-rules";
import { isPagedPdf, pdfReadingInstruction } from "./pdf-pages-rules";

export type AnalyzeResult = {
  status: "done" | "skipped" | "queued" | "error" | "unchanged";
  code?: string;
  newlyApprovedReview: boolean;
  categories: PhiCategory[];
};

type AnalysisRow = {
  id: string;
  filename: string;
  mime_type: string;
  cloudinary_url: string;
  cloudinary_public_id: string | null;
  uploaded_by: string | null;
  status: string;
  current_version_id: string | null;
  content_sha256: string | null;
  core_kit_id: string | null;
  analysis_status: string | null;
  source_fingerprint: string | null;
  phi_severity: PhiSeverity | null;
  /** The previous reading's keywords (they are this file's AI tags since the Review page fixes). */
  previous_keywords: string[] | null;
};

async function loadAsset(assetId: string): Promise<AnalysisRow | null> {
  const { rows } = await db().query<AnalysisRow>(
    `select a.id::text as id, a.filename, a.mime_type, a.cloudinary_url, a.cloudinary_public_id, a.uploaded_by,
            a.status::text as status,
            a.current_version_id::text as current_version_id,
            a.content_sha256,
            (select v.kit_id::text from asset_library.core_kit_variants v where v.asset_id = a.id limit 1) as core_kit_id,
            an.status as analysis_status,
            an.source_fingerprint,
            an.phi_severity,
            an.keywords as previous_keywords
       from asset_library.assets a
       left join asset_library.asset_ai_analysis an on an.asset_id = a.id
      where a.id = $1::uuid`,
    [assetId],
  );
  return rows[0] ?? null;
}

async function aiTagNames(assetId: string): Promise<string[]> {
  const { rows } = await db().query<{ name: string }>(
    `select t.name
       from asset_library.asset_ai_tags aat
       join asset_library.ai_tags t on t.id = aat.ai_tag_id
      where aat.asset_id = $1::uuid`,
    [assetId],
  );
  return rows.map((row) => row.name);
}

async function analysesToday(): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.asset_ai_analysis
      where status = 'done'
        and analyzed_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`,
  );
  return rows[0]?.n ?? 0;
}

async function saveAnalysisStatus(input: {
  assetId: string;
  status: "queued" | "skipped" | "error";
  fingerprint: string | null;
  model: string | null;
  skipReason?: string | null;
  errorCode?: string | null;
}): Promise<void> {
  await db().query(
    `insert into asset_library.asset_ai_analysis (
       asset_id, status, source_fingerprint, model, skip_reason, error_code
     ) values ($1::uuid, $2, $3, $4, $5, $6)
     on conflict (asset_id) do update
       set status = excluded.status,
           source_fingerprint = coalesce(excluded.source_fingerprint, asset_library.asset_ai_analysis.source_fingerprint),
           model = coalesce(excluded.model, asset_library.asset_ai_analysis.model),
           skip_reason = excluded.skip_reason,
           error_code = excluded.error_code`,
    [input.assetId, input.status, input.fingerprint, input.model, input.skipReason ?? null, input.errorCode ?? null],
  );
}

async function saveAnalysisDone(input: {
  assetId: string;
  fingerprint: string;
  model: string;
  description: string;
  keywords: string[];
  visibleText: string;
  categories: string[];
  reasons: string[];
  severity: PhiSeverity;
}): Promise<void> {
  await db().query(
    `insert into asset_library.asset_ai_analysis (
       asset_id, status, source_fingerprint, model, description, keywords, visible_text,
       phi_flags, phi_reasons, phi_severity, skip_reason, error_code, analyzed_at
     ) values (
       $1::uuid, 'done', $2, $3, $4, $5::text[], $6, $7::text[], $8::text[], $9, null, null, now()
     )
     on conflict (asset_id) do update
       set status = 'done',
           source_fingerprint = excluded.source_fingerprint,
           model = excluded.model,
           description = excluded.description,
           keywords = excluded.keywords,
           visible_text = excluded.visible_text,
           phi_flags = excluded.phi_flags,
           phi_reasons = excluded.phi_reasons,
           phi_severity = excluded.phi_severity,
           skip_reason = null,
           error_code = null,
           analyzed_at = now()`,
    [
      input.assetId,
      input.fingerprint,
      input.model,
      input.description,
      input.keywords,
      input.visibleText,
      input.categories,
      input.reasons,
      input.severity,
    ],
  );
}

/**
 * Renditions for the vision model, from Cloudinary or the image engine (lib/media-delivery.ts).
 * The first picture is required; later ones (page 2 of a PDF) are skipped when they fail, so a
 * page that does not exist never stops the reading (Oct 29, 2026, item 3).
 */
async function fetchImages(urls: string[], asset: { id: string; mime: string }): Promise<Uint8Array[] | null> {
  const media = await mediaDelivery({ assetIds: [asset.id] });
  const results: (Uint8Array | null)[] = [];
  for (const [index, url] of urls.entries()) {
    let bytes: Uint8Array | null = null;
    try {
      const response = await fetchMedia(media, url, { assetId: asset.id, mime: asset.mime }, { signal: AbortSignal.timeout(20_000) });
      if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
      else await response.body?.cancel().catch(() => undefined);
    } catch {
      bytes = null;
    }
    if (!bytes && index > 0) console.warn(`[ai] ${asset.id}: rendition ${index + 1} unavailable, reading without it`);
    results.push(bytes);
    if (!bytes && index === 0) break;
  }
  return usableRenditions(results);
}

/**
 * A big file kept only in storage (no Cloudinary copy, empty `cloudinary_url`) still gets its
 * pictures from the image engine when the engine is on and its original is in R2; "" otherwise.
 */
async function engineOnlyBase(row: AnalysisRow): Promise<string> {
  if (row.cloudinary_url || !row.cloudinary_public_id) return row.cloudinary_url;
  try {
    const media = await mediaDelivery({ assetIds: [row.id] });
    return (
      media.storageOnlySource({
        id: row.id,
        cloudinary_public_id: row.cloudinary_public_id,
        cloudinary_url: row.cloudinary_url,
        mime_type: row.mime_type,
      }) ?? ""
    );
  } catch {
    return "";
  }
}

/**
 * A PDF's page count and text (lib/pdf-source.ts), or null when the original cannot be read.
 * Never fails the reading.
 */
async function pdfReading(assetId: string): Promise<{ pageCount: number; documentText: { instruction: string; text: string } | null } | null> {
  try {
    const { pdfTextForAnalysis } = await import("./pdf-source");
    const read = await pdfTextForAnalysis(assetId);
    if (!read) return null;
    return {
      pageCount: read.pageCount,
      documentText: read.text ? { instruction: pdfReadingInstruction(read.pageCount), text: read.text } : null,
    };
  } catch {
    console.warn(`[ai] ${assetId}: pdf text unavailable`);
    return null;
  }
}

function unchanged(row: AnalysisRow, fingerprint: string, force: boolean): boolean {
  return !force && row.analysis_status === "done" && row.source_fingerprint === fingerprint;
}

/**
 * Vision analysis for one asset. Failures are stored on the analysis row and
 * do not throw, except a missing table (caller treats that as "not migrated").
 */
export async function analyzeAsset(assetId: string, options?: { force?: boolean }): Promise<AnalyzeResult> {
  const quiet: AnalyzeResult = { status: "skipped", newlyApprovedReview: false, categories: [] };
  if (!isUuid(assetId)) return quiet;
  const flags = await getFeatureFlags();
  if (!ocrPhiEnabled(flags)) return { ...quiet, code: "flag_off" };
  let row: AnalysisRow | null;
  try {
    row = await loadAsset(assetId);
  } catch (error) {
    if (isMissingRelation(error)) return quiet;
    throw error;
  }
  if (!row) return quiet;
  const settings = await getAiSettings();
  const fingerprint = analysisFingerprint({
    currentVersionId: row.current_version_id,
    contentSha256: row.content_sha256,
    model: settings.visionModel,
  });
  if (settings.skipCoreVariants && isCoreVariant({ uploaded_by: row.uploaded_by, core_kit_id: row.core_kit_id })) {
    await saveAnalysisStatus({
      assetId,
      status: "skipped",
      fingerprint,
      model: settings.visionModel,
      skipReason: "core_variant",
    });
    return { ...quiet, code: "core_variant" };
  }
  const base = await engineOnlyBase(row);
  const urls = visionRenditionUrls(base, row.mime_type, row.filename);
  if (!urls) {
    await saveAnalysisStatus({
      assetId,
      status: "skipped",
      fingerprint,
      model: settings.visionModel,
      skipReason: "unsupported_type",
    });
    return { ...quiet, code: "unsupported_type" };
  }
  if (unchanged(row, fingerprint, options?.force === true)) {
    return { status: "unchanged", newlyApprovedReview: false, categories: [] };
  }
  const doneToday = await analysesToday();
  if (doneToday >= AI_DAILY_ANALYSIS_CAP) {
    await saveAnalysisStatus({
      assetId,
      status: "queued",
      fingerprint,
      model: settings.visionModel,
      skipReason: "daily_cap",
    });
    return { status: "queued", code: "daily_cap", newlyApprovedReview: false, categories: [] };
  }
  if (!(await gatewayCredentialsPresent())) {
    await saveAnalysisStatus({
      assetId,
      status: "error",
      fingerprint,
      model: settings.visionModel,
      errorCode: "auth",
    });
    console.warn(`[ai] ${assetId}: auth`);
    return { status: "error", code: "auth", newlyApprovedReview: false, categories: [] };
  }
  // A PDF's reading also gets the text of every page (Oct 27, 2026, item 10), so the description
  // and keywords cover the whole document, not only the pictures of pages 1 and 2. Without a text
  // layer (a scan) the pictures alone decide. The page count also decides which pages are pictured:
  // a one-page PDF asks for page 1 only (Oct 29, 2026, item 3).
  const pdf = isPagedPdf(row.mime_type, row.filename) ? await pdfReading(assetId) : null;
  const pageUrls = pdf ? (visionRenditionUrls(base, row.mime_type, row.filename, pdf.pageCount) ?? urls) : urls;
  const images = await fetchImages(pageUrls, { id: assetId, mime: row.mime_type });
  if (!images) {
    await saveAnalysisStatus({
      assetId,
      status: "error",
      fingerprint,
      model: settings.visionModel,
      errorCode: "unavailable",
    });
    console.warn(`[ai] ${assetId}: unavailable`);
    return { status: "error", code: "unavailable", newlyApprovedReview: false, categories: [] };
  }
  const documentText = pdf?.documentText ?? null;
  const vision = await analyzeImages({
    label: assetId,
    model: settings.visionModel,
    requireZdr: settings.requireZdr,
    images,
    documentText,
  });
  if (!vision.ok) {
    const code = vision.code;
    await saveAnalysisStatus({
      assetId,
      status: "error",
      fingerprint,
      model: settings.visionModel,
      errorCode: code,
    });
    return { status: "error", code, newlyApprovedReview: false, categories: [] };
  }
  const visible = collapseVisibleText(vision.value.visible_text ?? "");
  const description = clampAiDescription(collapseVisibleText(vision.value.description ?? ""));
  const keywords = [...new Set((vision.value.keywords ?? []).map((word) => word.trim().toLowerCase()).filter(Boolean))].slice(0, 15);
  // The rules read the stored AI tags as before; tags that came from an earlier reading are left out,
  // so turning keywords into AI tags does not change which files get a PHI flag.
  const rules = computeRulePhiFlags(visible, phiRuleTagNames(await aiTagNames(assetId), row.previous_keywords));
  const merged = mergePhiFlags(
    { categories: vision.value.phi?.categories ?? [], reasons: vision.value.phi?.reasons ?? [] },
    rules,
    visible,
  );
  await saveAnalysisDone({
    assetId,
    fingerprint,
    model: vision.model,
    description,
    keywords,
    visibleText: visible,
    categories: merged.categories,
    reasons: merged.reasons,
    severity: merged.severity,
  });
  // The keywords become the file's AI tags (Review, Library, and the file page show them), replacing
  // the previous set except tags a person removed. Skipped while AI tagging is off; stored tags stay.
  if (aiTaggingEnabled(flags)) {
    try {
      const { syncAiTagsFromKeywords } = await import("./ai-tag-sync");
      await syncAiTagsFromKeywords(assetId, keywords);
    } catch (error) {
      if (!isMissingRelation(error)) console.warn(`[ai-tags] ${assetId}: sync failed`);
    }
  }
  const newly = merged.severity === "review" && row.status === "approved" && row.phi_severity !== "review";
  if (newly) {
    logAudit({
      action: "ai.phi_flagged",
      entityType: "asset",
      entityId: assetId,
      assetId,
      after: { phi_flags: merged.categories },
      summary: `PHI flags: ${merged.categories.join(", ")}`,
    });
  }
  return { status: "done", newlyApprovedReview: newly, categories: merged.categories };
}

async function readVisionNote(assetId: string, withDescription: boolean): Promise<AiNote> {
  if (!isUuid(assetId)) return { taggedBy: null, description: null };
  try {
    // The description column is read only for admins (lib/ai-description-rules.ts).
    const { rows } = await db().query<{ model: string | null; description: string | null }>(
      `select model, ${withDescription ? "description" : "null::text as description"}
         from asset_library.asset_ai_analysis
        where asset_id = $1::uuid
          and status = 'done'`,
      [assetId],
    );
    const description = withDescription ? collapseVisibleText(rows[0]?.description ?? "").trim() : "";
    return {
      taggedBy: visionTaggedBy(rows[0]?.model),
      description: description || null,
    };
  } catch (error) {
    if (isMissingRelation(error)) return { taggedBy: null, description: null };
    throw error;
  }
}

/**
 * Plain line for the AI tab (which model read the file), plus the short AI description for the
 * file page when this person may see it ("See AI descriptions": admins by default, or an access
 * grant). Everyone else gets `description: null`; the column is not even read for them.
 */
export async function visionFileNote(assetId: string, who: AppRole | Access): Promise<AiNote> {
  return readVisionNote(assetId, canSeeAiDescription(who));
}

/** Search words the image reading stored for a file (no visible text, no description). */
export async function analysisKeywords(assetId: string): Promise<string[]> {
  if (!isUuid(assetId)) return [];
  try {
    const { rows } = await db().query<{ keywords: string[] | null }>(
      `select keywords from asset_library.asset_ai_analysis where asset_id = $1::uuid and status = 'done'`,
      [assetId],
    );
    return (rows[0]?.keywords ?? []).filter((word): word is string => typeof word === "string" && word.trim().length > 0);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** Plain line for the AI tab. Null when this file has not been read yet. */
export async function visionTagLine(assetId: string): Promise<string | null> {
  return (await readVisionNote(assetId, false)).taggedBy;
}

export async function markAnalysisQueued(assetIds: readonly string[]): Promise<void> {
  const ids = assetIds.filter((id) => isUuid(id));
  if (ids.length === 0) return;
  try {
    await db().query(
      `insert into asset_library.asset_ai_analysis (asset_id, status)
       select id, 'queued'
         from asset_library.assets
        where id = any($1::uuid[])
       on conflict (asset_id) do update
         set status = 'queued',
             skip_reason = null,
             error_code = null`,
      [ids],
    );
  } catch (error) {
    if (isMissingRelation(error)) return;
    throw error;
  }
}

export { CORE_VARIANT_SQL };

export type { ReviewAiNote };

/**
 * Review rows (Review page fixes, item 3): whether the AI is still reading each file, and its
 * description for people who may see AI descriptions. Everyone else gets `description: null`.
 */
export async function reviewAiNotes(
  assets: readonly { id: string; mime_type: string; filename: string; cloudinary_url: string; uploaded_by?: string | null; core_kit_id?: string | null; created_at: string }[],
  who: AppRole | Access,
  now = Date.now(),
): Promise<Record<string, ReviewAiNote>> {
  const out: Record<string, ReviewAiNote> = {};
  const ids = assets.map((asset) => asset.id).filter((id) => isUuid(id));
  if (ids.length === 0) return out;
  const flags = await getFeatureFlags();
  const on = ocrPhiEnabled(flags);
  const withDescription = canSeeAiDescription(who);
  const rows = new Map<string, { status: string | null; description: string | null }>();
  if (on) {
    try {
      const settings = await getAiSettings();
      const { rows: found } = await db().query<{ asset_id: string; status: string | null; description: string | null }>(
        `select asset_id::text as asset_id, status, ${withDescription ? "description" : "null::text as description"}
           from asset_library.asset_ai_analysis
          where asset_id = any($1::uuid[])`,
        [ids],
      );
      for (const row of found) rows.set(row.asset_id, row);
      for (const asset of assets) {
        const row = rows.get(asset.id);
        const readable =
          visionRenditionUrls(asset.cloudinary_url, asset.mime_type, asset.filename) !== null &&
          !(settings.skipCoreVariants && isCoreVariant({ uploaded_by: asset.uploaded_by ?? null, core_kit_id: asset.core_kit_id ?? null }));
        const description = withDescription && row?.status === "done" ? collapseVisibleText(row.description ?? "").trim() : "";
        out[asset.id] = {
          reading: aiReadingStatus({ readable, analysisStatus: row?.status ?? null, createdAt: asset.created_at, now }),
          description: description || null,
        };
      }
      return out;
    } catch (error) {
      if (!isMissingRelation(error)) throw error;
    }
  }
  for (const asset of assets) out[asset.id] = { reading: "none", description: null };
  return out;
}
