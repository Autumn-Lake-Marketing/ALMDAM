import "server-only";
import { cache } from "react";
import { db } from "./db";
import { getFeatureFlags, r2ImageEngineEnabled } from "./feature-flags";
import {
  DERIVED_SOURCE_MAX_BYTES,
  engineMime,
  isIdentityChain,
  parseCloudinaryChain,
  parseDeliveryParts,
} from "./image-ops";
import { hasNoCloudinaryCopy, isEngineOnlyPublicId, isStorageOnlyPublicId } from "./large-upload";
import { resolveMediaBackend, type MediaBackend, type MediaBackendState } from "./media-backend";
import { linkExpiry, makeMediaPayload, mediaTokenKey, signMediaToken, viewExpiry, type MediaAudience } from "./media-token";
import { ALMDAM_ORIGIN } from "./notification-rules";
import { pgErrorCode } from "./pg-errors";
import { r2Configured } from "./r2";
import { originalStorageOf } from "./r2-plan";
import { classifyVideoDelivery, isVideoMime, videoExtension } from "./video-media-rules";
import {
  noteVideoTableMissing,
  videoStatesFor,
  videoStatesFromJson,
  videoTableKnownMissing,
  type VideoState,
} from "./video-previews";

/**
 * The one way the app turns a delivery URL built by the existing builders (`derivativeUrl`,
 * `buildDownloadUrl`, the watermark and guest marks, Core, brand templates) into something a
 * browser loads or the server reads. The URLs keep Cloudinary's shape because they are the
 * transform language the engine reads (lib/image-ops.ts); nothing sends them to Cloudinary.
 *
 * - Backend `r2` (production): when the file's original is in R2 and the engine knows every step
 *   of the chain, the URL becomes a signed `/api/media/<token>` link (browsers) or an in-process
 *   run of the engine (server reads). Anything else gets no picture (""): the page shows its
 *   file-type card. There is no Cloudinary fallback (Cloudinary removal, Nov 17, 2026).
 * - Backend `cloudinary` = not configured (no R2 or no signing secret: local development and the
 *   test harness): the old URL string is returned unsigned so pages still render; the
 *   server never fetches it (lib/media-fetch.ts).
 *
 * Callers still run every access check first and still build the same chain.
 */

export type MediaRef = {
  /** Asset the file belongs to. Without one, the URL stays on Cloudinary. */
  assetId?: string | null;
  /** The stored file's MIME type (not the display type of a marked preview). */
  mime: string;
};

/** What the page already knows about an asset's current file. */
export type KnownOriginal = {
  id: string;
  cloudinary_public_id: string;
  original_storage?: string | null;
  original_storage_path?: string | null;
  original_bytes?: string | number | null;
  /** The file's type: video rows get their preview and poster state looked up. */
  mime_type?: string | null;
  /** Video state per version (`{ <public id>: { p, r } }`), when the query read it. */
  video?: unknown;
};

type Known = {
  publicId: string;
  r2: boolean;
  tooBig: boolean;
  /** Videos: per version (public id), whether a preview is ready and the poster's revision. */
  video: Map<string, VideoState> | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MediaUrlOptions = {
  /** Who the link is for (lib/media-token.ts): a role (pictures on staff pages), a link, or public. */
  audience: MediaAudience;
  /**
   * `view` (pictures on a page: one URL per 6-hour window, so browsers cache it) or `redirect`
   * (downloads: `ttlSeconds`, default 10 minutes). Role links are `view` unless `redirect` is
   * passed explicitly (the Marketing Portal's 10-minute logo links, which keep the role re-check).
   */
  lifetime?: "view" | "redirect";
  ttlSeconds?: number;
  /** Absolute URL (AI apps, email signatures). */
  absolute?: boolean;
};

/** Absolute origin for engine links that leave the browser tab (AI apps, email signatures). */
export function mediaPublicOrigin(): string {
  if (process.env.VERCEL_ENV === "production") return ALMDAM_ORIGIN;
  const host = process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
  if (host) return `https://${host}`;
  return process.env.NODE_ENV === "production" ? ALMDAM_ORIGIN : "http://localhost:3000";
}

function knownFromRow(row: KnownOriginal): Known {
  const storage = originalStorageOf(row.original_storage ?? null, row.original_storage_path ?? null);
  const bytes = row.original_bytes == null ? null : Number(row.original_bytes);
  return {
    publicId: row.cloudinary_public_id,
    r2: storage === "r2",
    tooBig: bytes != null && Number.isFinite(bytes) && bytes > DERIVED_SOURCE_MAX_BYTES,
    video: videoStatesFromJson(row.video),
  };
}

export function isCloudinaryHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "cloudinary.com" || host.endsWith(".cloudinary.com");
  } catch {
    return false;
  }
}

/** A Vercel deployment (production or preview). Only local runs may build the old link format. */
function onVercel(): boolean {
  return Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
}

export class MediaDelivery {
  constructor(
    readonly backend: MediaBackend,
    private readonly known: Map<string, Known>,
    private readonly key: Buffer | null,
    /** Prefix for engine links that leave the page (AI apps). Null keeps them relative. */
    private readonly origin: string | null = null,
  ) {}

  /** The same delivery, with engine links made absolute on `origin` (AI app answers). */
  withOrigin(origin: string): MediaDelivery {
    return new MediaDelivery(this.backend, this.known, this.key, origin.replace(/\/+$/, ""));
  }

  /**
   * Videos (Cloudinary removal, part C): the original (play or save) when it is in R2; the 720p
   * preview once the worker made it; a picture of the poster frame once there is a poster. The
   * route re-checks each from the database (app/api/media/[token]/route.ts).
   */
  private videoUsable(parts: NonNullable<ReturnType<typeof parseDeliveryParts>>, assetId: string, mime: string): boolean {
    if (!isVideoMime(mime)) return false;
    const known = this.known.get(assetId);
    if (!known) return false;
    if (known.publicId === parts.publicId && !known.r2) return false;
    const kind = classifyVideoDelivery(parts.chain, parts.extension);
    if (!kind) return false;
    const state = known.video?.get(parts.publicId);
    // The original: the current version's R2 original, or an older video version kept in R2.
    if (kind.kind === "original") return known.publicId === parts.publicId ? known.r2 : state !== undefined;
    if (kind.kind === "preview") return state?.preview === true;
    if (!state?.posterRev) return false;
    return parseCloudinaryChain(kind.chain, { mime: "image/jpeg", extension: parts.extension }) !== null;
  }

  /** Whether the engine makes this URL (otherwise there is no picture). */
  usesEngine(cloudinaryUrl: string, ref: MediaRef): boolean {
    if (this.backend !== "r2" || !this.key || !cloudinaryUrl) return false;
    const assetId = ref.assetId ?? "";
    if (!UUID_RE.test(assetId)) return false;
    const parts = parseDeliveryParts(cloudinaryUrl);
    if (parts?.resourceType === "video") return this.videoUsable(parts, assetId, ref.mime);
    if (!engineMime(ref.mime)) return false;
    if (!parts || parts.resourceType !== "image") return false;
    const known = this.known.get(assetId);
    if (known && known.publicId === parts.publicId && (!known.r2 || known.tooBig)) return false;
    if (isIdentityChain(parts.chain)) return true;
    return parseCloudinaryChain(parts.chain, { mime: ref.mime, extension: parts.extension }) !== null;
  }

  /**
   * The URL a browser loads, or a redirect target: a signed engine link, or "" when the engine
   * cannot make this picture (the page shows the file-type card). Non-delivery URLs (local brand
   * files) pass through unchanged.
   */
  url(cloudinaryUrl: string, ref: MediaRef, options: MediaUrlOptions): string {
    if (!cloudinaryUrl) return "";
    const parts = parseDeliveryParts(cloudinaryUrl);
    // Not a delivery URL: local brand files pass through; a Cloudinary URL of another shape never does.
    if (!parts) return isCloudinaryHost(cloudinaryUrl) ? "" : cloudinaryUrl;
    if (!this.usesEngine(cloudinaryUrl, ref) || !this.key) {
      // Engine running: no other backend exists, so no picture. A Vercel deployment that is
      // missing R2 or the signing secret gets no picture either: never a Cloudinary link.
      if (this.backend === "r2" || onVercel()) return "";
      // Not configured, local development and tests only: the old link string, unsigned (nothing
      // fetches it; Cloudinary is retired and nothing signs for it any more).
      if (hasNoCloudinaryCopy(parts.publicId)) return "";
      return cloudinaryUrl;
    }
    const now = Date.now();
    const expiresAt =
      options.audience.kind === "public"
        ? null
        : (options.audience.kind === "link" && options.lifetime !== "view") ||
            (options.audience.kind === "role" && options.lifetime === "redirect")
          ? linkExpiry(now, options.ttlSeconds)
          : viewExpiry(now);
    const token = signMediaToken(
      makeMediaPayload({ assetId: ref.assetId as string, url: cloudinaryUrl, audience: options.audience, expiresAt }),
      this.key,
    );
    const path = `/api/media/${token}`;
    if (options.absolute) return `${mediaPublicOrigin()}${path}`;
    return this.origin ? `${this.origin}${path}` : path;
  }

  /**
   * True when only the stored original can be downloaded: the engine cannot make sizes of this
   * file here. That is a `storage-only/` file, a file with no delivery URL, an `r2/` file while
   * the engine is not configured, and (engine running) a type the engine cannot draw (videos,
   * PSD, HEIC, BMP, documents), an original over the engine's 150 MB cap, or an original that is
   * not in R2. There is no other backend to make those sizes.
   */
  originalOnly(item: {
    id?: string | null;
    cloudinary_public_id?: string | null;
    cloudinary_url?: string | null;
    mime_type?: string | null;
  }): boolean {
    const publicId = item.cloudinary_public_id ?? "";
    if (isStorageOnlyPublicId(publicId) || !item.cloudinary_url) return true;
    if (this.backend !== "r2" || !this.key) return isEngineOnlyPublicId(publicId);
    if (item.mime_type != null && !engineMime(item.mime_type)) return true;
    const known = item.id ? this.known.get(item.id) : undefined;
    if (known && known.publicId === publicId && (!known.r2 || known.tooBig)) return true;
    return false;
  }

  /**
   * A stand-in delivery URL for a file kept only in storage (no Cloudinary copy) whose
   * original the engine can read, so it gets a real preview. Null otherwise.
   */
  storageOnlySource(item: {
    id?: string;
    asset_id?: string;
    cloudinary_public_id?: string;
    cloudinary_url?: string;
    mime_type: string;
    filename?: string | null;
  }): string | null {
    if (this.backend !== "r2" || !this.key || item.cloudinary_url) return null;
    const assetId = item.asset_id ?? item.id;
    if (!assetId || !item.cloudinary_public_id || !isStorageOnlyPublicId(item.cloudinary_public_id)) return null;
    const video = isVideoMime(item.mime_type);
    if (!video && !engineMime(item.mime_type)) return null;
    const known = this.known.get(assetId);
    if (!known || known.publicId !== item.cloudinary_public_id || !known.r2 || (!video && known.tooBig)) return null;
    const cloud = process.env.CLOUDINARY_CLOUD_NAME || "almdam";
    const encoded = item.cloudinary_public_id.split("/").map(encodeURIComponent).join("/");
    // A video stored before part C (`storage-only/<slot>`, no URL) plays and gets its poster like a new one.
    if (video) return `https://res.cloudinary.com/${encodeURIComponent(cloud)}/video/upload/${encoded}.${videoExtension(item.filename, item.mime_type)}`;
    return `https://res.cloudinary.com/${encodeURIComponent(cloud)}/image/upload/${encoded}`;
  }
}

/** The not-configured delivery (old link format, no engine). Used where no backend was looked up, and in tests. */
export const CLOUDINARY_MEDIA = new MediaDelivery("cloudinary", new Map(), null);

/** A delivery from what is already known (tests, the bench, and {@link mediaDelivery}). */
export function mediaDeliveryFor(input: { backend: MediaBackend; rows?: readonly KnownOriginal[]; key: Buffer | null }): MediaDelivery {
  if (input.backend !== "r2") return CLOUDINARY_MEDIA;
  const known = new Map<string, Known>();
  for (const row of input.rows ?? []) known.set(row.id, knownFromRow(row));
  return new MediaDelivery("r2", known, input.key);
}

/** Backend for this request: the engine whenever R2 and a signing secret are set (lib/media-backend.ts). */
export const getMediaBackendState = cache(async (): Promise<MediaBackendState> => {
  const flags = await getFeatureFlags();
  return resolveMediaBackend({
    env: process.env.MEDIA_BACKEND,
    settingOn: r2ImageEngineEnabled(flags),
    r2Ready: r2Configured(),
    signingReady: mediaSigningKey() !== null,
  });
});

export function mediaSigningKey(): Buffer | null {
  return mediaTokenKey(process.env.MEDIA_SIGNING_SECRET || process.env.CRON_SECRET);
}

/**
 * Every video version of the file whose original is in R2, with its preview and poster state, read
 * in the same query (whatever type the current version is: an older video version still plays).
 */
const VIDEO_STATE_SQL = `(select jsonb_object_agg(v.cloudinary_public_id,
                 jsonb_build_object('p', coalesce(vp.status = 'ready' and vp.preview_key is not null, false), 'r', vp.poster_rev))
            from asset_library.asset_versions v
            left join asset_library.video_previews vp on vp.version_id = v.id
           where v.asset_id = a.id and lower(v.mime_type) like 'video/%' and v.original_storage = 'r2'
             and v.original_storage_path like 'originals/%')`;

async function lookupKnown(ids: string[]): Promise<KnownOriginal[]> {
  if (ids.length === 0) return [];
  const withVideo = !videoTableKnownMissing();
  try {
    const { rows } = await db().query<KnownOriginal & { id: string }>(
      `select id::text as id,
              cloudinary_public_id,
              (to_jsonb(a)->>'original_storage') as original_storage,
              (to_jsonb(a)->>'original_storage_path') as original_storage_path,
              (to_jsonb(a)->>'original_bytes') as original_bytes${withVideo ? `,\n              ${VIDEO_STATE_SQL} as video` : ""}
         from asset_library.assets a
        where id = any($1::uuid[])`,
      [ids],
    );
    return rows;
  } catch (error) {
    // Before the video migration: read again without the video state.
    if (withVideo && noteVideoTableMissing(error)) return lookupKnown(ids);
    if (pgErrorCode(error) === "42703" || pgErrorCode(error) === "22P02") return [];
    throw error;
  }
}

/**
 * Delivery for this request. One query learns which of `assetIds` have an R2 original (and are
 * within the engine's size cap); files without one get no picture. `rows` that already carry
 * the storage columns skip the query.
 */
export async function mediaDelivery(input?: {
  assetIds?: Iterable<string | null | undefined>;
  rows?: readonly KnownOriginal[];
}): Promise<MediaDelivery> {
  const state = await getMediaBackendState();
  if (state.backend !== "r2") return CLOUDINARY_MEDIA;
  const known = new Map<string, Known>();
  for (const row of input?.rows ?? []) {
    if (row.original_storage !== undefined || row.original_storage_path !== undefined) known.set(row.id, knownFromRow(row));
  }
  // Rows handed in without video state: look it up for the videos among them.
  const videoIds = (input?.rows ?? []).filter((row) => known.has(row.id) && row.video === undefined && isVideoMime(row.mime_type)).map((row) => row.id);
  if (videoIds.length > 0) {
    const states = await videoStatesFor(videoIds);
    for (const id of videoIds) {
      const entry = known.get(id);
      if (entry) entry.video = states.get(id) ?? new Map();
    }
  }
  const ids = [...new Set([...(input?.assetIds ?? [])].filter((id): id is string => typeof id === "string" && UUID_RE.test(id)))].filter(
    (id) => !known.has(id),
  );
  for (const row of await lookupKnown(ids)) known.set(row.id, knownFromRow(row));
  return new MediaDelivery("r2", known, mediaSigningKey());
}

/** Ids of every row and its cover, for {@link mediaDelivery}. */
export function mediaIdsOf(
  rows: readonly ({ id?: string | null; cover?: { id?: string | null } | null } | null | undefined)[],
): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (row?.id) ids.push(row.id);
    if (row?.cover?.id) ids.push(row.cover.id);
  }
  return ids;
}
