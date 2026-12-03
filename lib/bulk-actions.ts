import "server-only";

import { closeReviewRequestsForDecision } from "./review-request-access";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { AppRole } from "./auth-rules";
import { auditWriteAllowed, buildAuditSummary, insertAuditRows, logAudit, type AuditEntry } from "./audit";
import { applyReview, isUuid } from "./assets";
import {
  RELEASE_BLOCKED_REASON,
  ZIP_BUILD_REASON,
  ZIP_NOT_FOUND_REASON,
  emptyBulkResult,
  parseCloudinaryAttachmentName,
  partitionZipDownload,
  zipDownloadFilename,
  type BulkResult,
} from "./bulk";
import { attachAssetsToCollection, getCollection } from "./collections";
import { parsePurgedAt } from "./rejected-purge";
import { db } from "./db";
import {
  buildDownloadUrl,
  extensionForMime,
  parseCloudinaryDelivery,
  sanitizeDownloadName,
  titleFromFilename,
} from "./download-presets";
import { originalReadUrl, originalRefFromRow } from "./originals";
import { ZIP_ORIGINAL_MAX_BYTES, formatBytesShort } from "./originals-config";
import { zipReadmeText } from "./r2-plan";
import { getActivePresetBySlug, logDownloadEvent } from "./download-presets-db";
import {
  assetExpiryEnabled,
  checklistRequiredOnApprove,
  getFeatureFlags,
  ocrPhiEnabled,
  releaseRestrictionBlocksApprove,
} from "./feature-flags";
import { openPhiIds } from "./phi-reviews";
import { clearExpiryAfterApproval, enforceAssetExpiry, getExpiryBypassRole } from "./asset-expiry";
import { approveExpiryBlock, staffCanShareExpired } from "./asset-expiry-rules";
import { assetHasBlockedRelease } from "./embeds";
import { utcToday } from "./photo-release-rules";
import { enforceReleaseRestrictions, privacyGateForAsset } from "./photo-releases";
import { textEntryBody, zipStoreStream } from "./zip";
import { mediaDelivery } from "./media-delivery";
import { fetchMedia } from "./media-fetch";

export type BulkAssetRow = {
  id: string;
  cloudinary_public_id: string;
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  status: string;
  uploaded_by: string | null;
  restriction_reason: string | null;
  expired_at: string | null;
  /** Server only: object key of an original over the Cloudinary limit. */
  original_storage_path: string | null;
  /** Server only: r2 or supabase. */
  original_storage: string | null;
  original_bytes: string | null;
  purged_at: string | null;
};

export async function loadBulkAssets(ids: readonly string[]): Promise<Map<string, BulkAssetRow>> {
  const uuids = ids.filter((id) => isUuid(id));
  if (uuids.length === 0) return new Map();
  const { rows } = await db().query<BulkAssetRow>(
    `select id::text as id,
            cloudinary_public_id,
            cloudinary_url,
            filename,
            mime_type,
            file_size_bytes::bigint as file_size_bytes,
            status::text as status,
            uploaded_by,
            restriction_reason,
            expired_at::text as expired_at,
            (to_jsonb(assets)->>'original_storage_path') as original_storage_path,
            (to_jsonb(assets)->>'original_storage') as original_storage,
            (to_jsonb(assets)->>'original_bytes') as original_bytes,
            (to_jsonb(assets)->>'purged_at') as purged_at
       from asset_library.assets
      where id = any($1::uuid[])`,
    [uuids],
  );
  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, file_size_bytes: Number(row.file_size_bytes) },
    ]),
  );
}

export type BulkActor = {
  id?: string | null;
  email: string;
  role?: AppRole;
  /** Set when an AI app made the change for this person (Activity shows the AI badge). */
  aiConnectionId?: string | null;
};

function actorAudit(actor: BulkActor): Pick<AuditEntry, "actorUserId" | "actorEmail" | "actorKind" | "aiConnectionId"> {
  return {
    actorUserId: actor.id,
    actorEmail: actor.email,
    ...(actor.aiConnectionId ? { actorKind: "ai" as const, aiConnectionId: actor.aiConnectionId } : {}),
  };
}

async function addTagsToAsset(
  assetId: string,
  tags: string[],
  audit?: BulkAuditHook,
): Promise<string[]> {
  const added: string[] = [];
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const name of tags) {
      const { rows } = await client.query<{ id: string }>(
        `with ins as (
           insert into asset_library.descriptive_tags (name) values ($1)
           on conflict (lower(name)) do nothing
           returning id
         )
         select id from ins
         union all
         select id from asset_library.descriptive_tags where lower(name) = lower($1)
         limit 1`,
        [name],
      );
      const linked = await client.query(
        `insert into asset_library.asset_descriptive_tags (asset_id, descriptive_tag_id)
         values ($1, $2) on conflict do nothing`,
        [assetId, rows[0].id],
      );
      if ((linked.rowCount ?? 0) > 0) added.push(name);
    }
    if (audit) await audit(client, { tags: added });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return added;
}

async function removeTagsFromAsset(
  assetId: string,
  tags: string[],
  audit?: BulkAuditHook,
): Promise<string[]> {
  const names = tags.map((tag) => tag.toLowerCase());
  return inTransaction(async (client) => {
    const { rows } = await client.query<{ name: string }>(
      `delete from asset_library.asset_descriptive_tags adt
        using asset_library.descriptive_tags t
        where adt.descriptive_tag_id = t.id
          and adt.asset_id = $1::uuid
          and lower(t.name) = any($2::text[])
        returning t.name`,
      [assetId, names],
    );
    const removed = rows.map((row) => row.name);
    if (audit) await audit(client, { tags: removed });
    return removed;
  });
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const out = await work(client);
    await client.query("commit");
    return out;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Writes this asset's bulk "before" row on the change's own connection, before commit. */
type BulkAuditHook = (client: PoolClient, before: unknown) => Promise<void>;

/**
 * Undo reads these rows, so they are written in the same transaction as each asset's change:
 * if the row cannot be written, that asset's change rolls back and is listed as failed.
 * `batchId` is returned only when at least one row was logged.
 */
async function startBulkLog(
  action: string,
  actor: BulkActor | undefined,
): Promise<{ batchId: string; hook: (assetId: string) => BulkAuditHook } | null> {
  if (!actor) return null;
  const batchId = randomUUID();
  const allowed = auditWriteAllowed(action, batchId, await getFeatureFlags());
  return {
    batchId,
    hook: (assetId) => async (client, before) => {
      if (!allowed) return;
      const entry: AuditEntry = {
        ...actorAudit(actor),
        action,
        entityType: "asset",
        entityId: assetId,
        assetId,
        batchId,
        before: before ?? null,
        after: null,
        summary: buildAuditSummary({ action, actorEmail: actor.email }),
      };
      await insertAuditRows(client, entry);
    },
  };
}

/** Activity rows for bulk actions Undo cannot reverse. Written after the response (best effort). */
function logBulk(
  action: string,
  actor: BulkActor | undefined,
  rows: { assetId: string; before?: unknown; after?: unknown }[],
): string | undefined {
  if (!actor || rows.length === 0) return undefined;
  const batchId = randomUUID();
  const entries: AuditEntry[] = rows.map((row) => ({
    ...actorAudit(actor),
    action,
    entityType: "asset",
    entityId: row.assetId,
    assetId: row.assetId,
    batchId,
    before: row.before ?? null,
    after: row.after ?? null,
    summary: buildAuditSummary({ action, actorEmail: actor.email }),
  }));
  logAudit(entries);
  return batchId;
}

function failureReason(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Something went wrong.";
}

async function scheduleEmbedIds(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const { scheduleEmbedding } = await import("./embeddings");
  scheduleEmbedding(ids);
}

export async function bulkAddTags(
  ids: readonly string[],
  tags: string[],
  actor?: BulkActor,
): Promise<BulkResult & { batch_id?: string }> {
  const [assets, log] = await Promise.all([loadBulkAssets(ids), startBulkLog("bulk.add_tags", actor)]);
  const result = emptyBulkResult();
  for (const id of ids) {
    if (!assets.has(id)) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    try {
      await addTagsToAsset(id, tags, log?.hook(id));
      result.ok.push(id);
    } catch (error) {
      result.failed.push({ id, reason: failureReason(error) });
    }
  }
  await scheduleEmbedIds(result.ok);
  return log && result.ok.length > 0 ? { ...result, batch_id: log.batchId } : result;
}

export async function bulkRemoveTags(
  ids: readonly string[],
  tags: string[],
  actor?: BulkActor,
): Promise<BulkResult & { batch_id?: string }> {
  const [assets, log] = await Promise.all([loadBulkAssets(ids), startBulkLog("bulk.remove_tags", actor)]);
  const result = emptyBulkResult();
  for (const id of ids) {
    if (!assets.has(id)) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    try {
      await removeTagsFromAsset(id, tags, log?.hook(id));
      result.ok.push(id);
    } catch (error) {
      result.failed.push({ id, reason: failureReason(error) });
    }
  }
  await scheduleEmbedIds(result.ok);
  return log && result.ok.length > 0 ? { ...result, batch_id: log.batchId } : result;
}

export async function bulkAddToCollection(
  ids: readonly string[],
  collectionId: string,
  actor?: BulkActor,
): Promise<(BulkResult & { batch_id?: string }) | { error: string; status: number }> {
  if (!isUuid(collectionId) || !(await getCollection(collectionId))) {
    return { error: "Unknown collection.", status: 404 };
  }
  const [assets, flags, bypassRole, log] = await Promise.all([
    loadBulkAssets(ids),
    getFeatureFlags(),
    getExpiryBypassRole(),
    startBulkLog("bulk.add_to_collection", actor),
  ]);
  const result = emptyBulkResult();
  let logged = 0;
  for (const id of ids) {
    const asset = assets.get(id);
    if (!asset) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    if (
      actor?.role &&
      !staffCanShareExpired({
        status: asset.status,
        restrictionReason: asset.restriction_reason,
        expiredAt: asset.expired_at,
        role: actor.role,
        bypassRole,
        expiryEnabled: assetExpiryEnabled(flags),
      })
    ) {
      result.failed.push({ id, reason: "Expired assets cannot be added to a collection for this role." });
      continue;
    }
    try {
      const inserted = await inTransaction(async (client) => {
        const rows = await attachAssetsToCollection(collectionId, [id], client);
        // Only a new membership is undoable; an asset already in the collection stays.
        if (rows.includes(id) && log) await log.hook(id)(client, { collection_id: collectionId, inserted: true });
        return rows.includes(id);
      });
      result.ok.push(id);
      if (inserted) logged += 1;
    } catch (error) {
      result.failed.push({ id, reason: failureReason(error) });
    }
  }
  return log && logged > 0 ? { ...result, batch_id: log.batchId } : result;
}

const RELEASE_STILL_BLOCKS_REASON = "A linked photo release has expired or was revoked. Unlink it before approving.";

export async function bulkApprove(
  ids: readonly string[],
  actor: string,
  actorUser?: BulkActor,
): Promise<BulkResult & { batch_id?: string }> {
  const flags = await getFeatureFlags();
  const blocked = new Set<string>();
  await enforceAssetExpiry({ assetIds: [...ids] });
  const releaseBlocks = releaseRestrictionBlocksApprove(flags);
  if (releaseBlocks) {
    const { restricted } = await enforceReleaseRestrictions({ assetIds: [...ids] });
    for (const row of restricted) blocked.add(row.id);
  }
  const today = utcToday();
  const expiryOn = assetExpiryEnabled(flags);
  const checklistRequired = checklistRequiredOnApprove(flags);
  const phiOpen = ocrPhiEnabled(flags) ? await openPhiIds(ids) : new Set<string>();
  const assets = await loadBulkAssets(ids);
  const result = emptyBulkResult();
  for (const id of ids) {
    if (!assets.has(id)) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    const asset = assets.get(id)!;
    const expiryBlock = approveExpiryBlock(
      actorUser?.role,
      { expiredAt: asset.expired_at, restrictionReason: asset.restriction_reason },
      expiryOn,
    );
    if (expiryBlock) {
      result.failed.push({ id, reason: expiryBlock });
      continue;
    }
    if (blocked.has(id)) {
      result.failed.push({ id, reason: RELEASE_BLOCKED_REASON });
      continue;
    }
    if (phiOpen.has(id)) {
      result.failed.push({ id, reason: "phi_flags_unreviewed" });
      continue;
    }
    try {
      // Already restricted earlier (for example revoked before today): still blocks Approve.
      if (releaseBlocks && (await assetHasBlockedRelease(id, today))) {
        result.failed.push({ id, reason: RELEASE_STILL_BLOCKS_REASON });
        continue;
      }
      if (checklistRequired) {
        const gate = await privacyGateForAsset(id);
        if (!gate.canApprove) {
          result.failed.push({
            id,
            reason: `Privacy checklist incomplete: ${gate.blockers.join(" ")}`,
          });
          continue;
        }
      }
      await applyReview(id, { status: "approved", actor });
      // Only an admin gets here with an expired file (approveExpiryBlock above).
      if (asset.expired_at) await clearExpiryAfterApproval(id, actorUser ?? { email: actor });
      result.ok.push(id);
    } catch (error) {
      result.failed.push({ id, reason: failureReason(error) });
    }
  }
  const batch_id = logBulk(
    "bulk.approve",
    actorUser ?? { email: actor },
    result.ok.map((assetId) => ({ assetId })),
  );
  await scheduleEmbedIds(result.ok);
  return batch_id ? { ...result, batch_id } : result;
}

type ArchivePrior = {
  status: string;
  approved_at: Date | null;
  approved_by: string | null;
  rejection_reason: string | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  restriction_reason: string | null;
  restricted_at: Date | null;
  restricted_by: string | null;
  updated_at: Date;
};

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export async function bulkArchive(
  ids: readonly string[],
  actor?: BulkActor,
): Promise<BulkResult & { batch_id?: string }> {
  const [assets, log] = await Promise.all([loadBulkAssets(ids), startBulkLog("bulk.archive", actor)]);
  const result = emptyBulkResult();
  for (const id of ids) {
    if (!assets.has(id)) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    try {
      const archived = await inTransaction(async (client) => {
        const { rows } = await client.query<ArchivePrior>(
          `with prior as (
             select id, status::text as status, approved_at, approved_by, rejection_reason,
                    rejected_at, rejected_by, restriction_reason, restricted_at, restricted_by
               from asset_library.assets
              where id = $1::uuid
           )
           update asset_library.assets a
              set status = 'archived',
                  approved_at = null,
                  approved_by = null,
                  rejection_reason = null,
                  rejected_at = null,
                  rejected_by = null,
                  restriction_reason = null,
                  restricted_at = null,
                  restricted_by = null
             from prior
            where a.id = prior.id
           returning prior.status, prior.approved_at, prior.approved_by, prior.rejection_reason,
                     prior.rejected_at, prior.rejected_by, prior.restriction_reason,
                     prior.restricted_at, prior.restricted_by, a.updated_at`,
          [id],
        );
        const prior = rows[0];
        if (!prior) return false;
        // An archived file is not waiting for review any more: open review requests on it close.
        await closeReviewRequestsForDecision(client, id, actor?.email ?? "unknown");
        if (log) {
          await log.hook(id)(client, {
            status: prior.status,
            approved_at: iso(prior.approved_at),
            approved_by: prior.approved_by,
            rejection_reason: prior.rejection_reason,
            rejected_at: iso(prior.rejected_at),
            rejected_by: prior.rejected_by,
            restriction_reason: prior.restriction_reason,
            restricted_at: iso(prior.restricted_at),
            restricted_by: prior.restricted_by,
            updated_at: prior.updated_at.toISOString(),
          });
        }
        return true;
      });
      if (!archived) {
        result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
        continue;
      }
      result.ok.push(id);
    } catch (error) {
      result.failed.push({ id, reason: failureReason(error) });
    }
  }
  return log && result.ok.length > 0 ? { ...result, batch_id: log.batchId } : result;
}

/**
 * Library bulk Re-run AI tags: reads each file again exactly like the file page's Re-run AI tags
 * (POST /api/assets/[id]/ai-tags), a few at a time, and answers per file: `ok` for a finished
 * reading, `failed` with the file page's plain reason otherwise, `queued` for files that wait for
 * the nightly batch because the request ran out of time.
 */
export async function bulkRerunAiTags(
  ids: readonly string[],
  actor?: BulkActor,
): Promise<BulkResult & { queued?: string[]; batch_id?: string }> {
  const { aiRerunOutcome, aiRerunRefusal } = await import("./bulk-ai-rerun-rules");
  const assets = await loadBulkAssets(ids);
  const result = emptyBulkResult();
  const readable: string[] = [];
  for (const id of ids) {
    const asset = assets.get(id);
    if (!asset) {
      result.failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    const refusal = aiRerunRefusal(asset);
    if (refusal) {
      result.failed.push({ id, reason: refusal });
      continue;
    }
    readable.push(id);
  }
  let queued: string[] = [];
  if (readable.length > 0) {
    const { rereadFilesNow } = await import("./ai-backfill");
    const read = await rereadFilesNow(readable);
    queued = read.queued;
    const waiting = new Set(queued);
    for (const id of readable) {
      if (waiting.has(id)) continue;
      const outcome = aiRerunOutcome(read.readings.get(id) ?? null);
      if (outcome.ok) result.ok.push(id);
      else result.failed.push({ id, reason: outcome.reason });
    }
  }
  const batch_id = logBulk(
    "bulk.ai_tags",
    actor,
    result.ok.map((assetId) => ({ assetId })),
  );
  return {
    ...result,
    ...(queued.length > 0 ? { queued } : {}),
    ...(batch_id ? { batch_id } : {}),
  };
}

export type BulkZipResponse =
  | { kind: "json"; status: number; result: BulkResult; error?: string }
  | {
      kind: "zip";
      filename: string;
      result: BulkResult;
      stream: ReadableStream<Uint8Array>;
    };

export async function prepareBulkZip(input: {
  ids: readonly string[];
  presetSlug: string;
  allowPending: boolean;
  allowExpired?: boolean;
  userEmail: string;
  /** Site origin, for the one-by-one links in README.txt. */
  origin?: string;
}): Promise<BulkZipResponse> {
  const preset = await getActivePresetBySlug(input.presetSlug);
  if (!preset) {
    return {
      kind: "json",
      status: 404,
      error: "Unknown download size.",
      result: emptyBulkResult(),
    };
  }

  await Promise.all([
    enforceAssetExpiry({ assetIds: [...input.ids] }),
    enforceReleaseRestrictions({ assetIds: [...input.ids] }),
  ]);
  const assets = await loadBulkAssets(input.ids);
  const partitioned = partitionZipDownload({
    requestedIds: input.ids,
    assets: [...assets.values()].map((asset) => {
      const stored = originalRefFromRow(asset);
      return {
        id: asset.id,
        status: asset.status,
        mime: asset.mime_type,
        bytes: stored?.bytes ?? asset.file_size_bytes,
        restrictionReason: asset.restriction_reason,
        stored: Boolean(stored),
        purged: Boolean(parsePurgedAt(asset.purged_at)),
      };
    }),
    presetFormat: preset.format,
    allowPending: input.allowPending,
    allowExpired: input.allowExpired,
    separateOver: ZIP_ORIGINAL_MAX_BYTES,
  });
  // Big stored originals never stream through this function; each gets its own download link
  // (the staff download route, which runs every check again and logs the download).
  const separate = partitioned.separate.flatMap((item) => {
    const asset = assets.get(item.id);
    if (!asset) return [];
    return [
      {
        id: asset.id,
        filename: asset.filename,
        url: `/api/assets/${asset.id}/download?preset=${encodeURIComponent(preset.slug)}`,
        bytes: item.bytes,
      },
    ];
  });
  const separateResult = separate.map(({ id, filename, url }) => ({ id, filename, url }));
  if (partitioned.refuse) {
    return {
      kind: "json",
      status: 400,
      error: partitioned.refuse,
      result: { ok: [], failed: partitioned.failed, ...(separate.length ? { separate: separateResult } : {}) },
    };
  }

  const result = emptyBulkResult();
  result.failed.push(...partitioned.failed);
  if (separate.length) result.separate = separateResult;
  const opened: { id: string; filename: string; body: ReadableStream<Uint8Array> }[] = [];
  const cloudFallback = process.env.CLOUDINARY_CLOUD_NAME || "";
  const media = await mediaDelivery({ rows: [...assets.values()] });

  for (const item of partitioned.include) {
    const asset = assets.get(item.id);
    if (!asset) {
      result.failed.push({ id: item.id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    const stored = originalRefFromRow(asset);
    if (stored && preset.format === "original") {
      const ext = /\.([a-z0-9]{1,10})$/i.exec(asset.filename)?.[1]?.toLowerCase() ?? extensionForMime(asset.mime_type) ?? "bin";
      try {
        const response = await fetch(await originalReadUrl(stored));
        if (!response.ok || !response.body) {
          result.failed.push({ id: item.id, reason: `Could not fetch the file (${response.status}).` });
          continue;
        }
        opened.push({
          id: item.id,
          filename: `${sanitizeDownloadName(titleFromFilename(asset.filename), preset.slug)}.${ext}`,
          body: response.body,
        });
        result.ok.push(item.id);
      } catch (error) {
        result.failed.push({ id: item.id, reason: failureReason(error) });
      }
      continue;
    }
    if (media.originalOnly(asset)) {
      result.failed.push({ id: item.id, reason: "This file can only be downloaded as Original." });
      continue;
    }
    const delivery = parseCloudinaryDelivery(asset.cloudinary_url);
    const url = buildDownloadUrl({
      publicId: asset.cloudinary_public_id,
      resourceType: delivery?.resourceType || (asset.mime_type.startsWith("video/") ? "video" : "image"),
      mime: asset.mime_type,
      title: titleFromFilename(asset.filename),
      filename: asset.filename,
      preset,
      cloudName: delivery?.cloudName || cloudFallback,
      sourceExtension: delivery?.extension ?? null,
    });
    if (!url) {
      result.failed.push({ id: item.id, reason: ZIP_BUILD_REASON });
      continue;
    }
    const filename = parseCloudinaryAttachmentName(url) ?? `${asset.filename}`;
    try {
      const response = await fetchMedia(media, url, { assetId: asset.id, mime: asset.mime_type });
      if (!response.ok || !response.body) {
        result.failed.push({
          id: item.id,
          reason: `Could not fetch the file (${response.status}).`,
        });
        continue;
      }
      opened.push({ id: item.id, filename, body: response.body });
      result.ok.push(item.id);
    } catch (error) {
      result.failed.push({ id: item.id, reason: failureReason(error) });
    }
  }

  if (opened.length === 0) {
    return { kind: "json", status: 200, result };
  }
  if (separate.length > 0) {
    const origin = input.origin?.replace(/\/+$/, "") ?? "";
    opened.push({
      id: "readme",
      filename: "README.txt",
      body: textEntryBody(
        zipReadmeText(
          separate.map((file) => ({ filename: file.filename, bytes: file.bytes, url: `${origin}${file.url}` })),
          formatBytesShort(ZIP_ORIGINAL_MAX_BYTES),
        ),
      ),
    });
  }

  const stream = zipStoreStream(opened, (id) => {
    if (id === "readme") return;
    void logDownloadEvent({
      assetId: id,
      presetId: preset.id,
      userEmail: input.userEmail,
    }).catch(() => undefined);
  });

  return {
    kind: "zip",
    filename: zipDownloadFilename(),
    result,
    stream,
  };
}

export async function bulkSetExpiry(
  ids: readonly string[],
  expiresAt: string | null,
  expiryAction: "restrict" | "archive",
  actor: BulkActor & { role: AppRole },
): Promise<(BulkResult & { batch_id?: string }) | { error: string; status: number }> {
  const flags = await getFeatureFlags();
  if (!assetExpiryEnabled(flags)) return { error: "Asset expiry is turned off.", status: 403 };
  const { setAssetExpiry } = await import("./asset-expiry");
  const result = emptyBulkResult();
  for (const id of ids) {
    const outcome = await setAssetExpiry({
      assetId: id,
      expiresAt,
      expiryAction,
      actor: { id: actor.id ?? "", email: actor.email, role: actor.role },
      audit: false,
    });
    if ("error" in outcome) result.failed.push({ id, reason: outcome.error });
    else result.ok.push(id);
  }
  const batch_id = logBulk(
    "bulk.set_expiry",
    actor,
    result.ok.map((assetId) => ({
      assetId,
      after: { expires_at: expiresAt, expiry_action: expiryAction },
    })),
  );
  return batch_id ? { ...result, batch_id } : result;
}
