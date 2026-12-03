import "server-only";
import { NextResponse } from "next/server";
import { db } from "./db";
import { isUuid } from "./assets";
import { buildAuditSummary, logAudit } from "./audit";
import { CLOUDINARY_CORE_THUMB, CLOUDINARY_FULL, derivativeUrl } from "./cloudinary";
import { getCoreBrand } from "./core-kits";
import { FacilityDetailsMissingError, getFacilityDetails, listFacilityDetails } from "./facility-details";
import type { FacilityDetails } from "./facility-details-rules";
import { assetExpiryEnabled, coreAssetsEnabled, getFeatureFlags } from "./feature-flags";
import { mediaDelivery } from "./media-delivery";
import { LINK_TTL_S } from "./media-token";
import { isMissingRelation } from "./pg-errors";
import {
  addressKey,
  matchPortalToken,
  portalConfig,
  PORTAL_FAILURES_PER_WINDOW,
  PORTAL_READS_PER_WINDOW,
  refusalReason,
  WindowLimiter,
  type PortalKeySlot,
} from "./portal-auth-rules";
import { PORTAL_ENDPOINTS, PORTAL_LINK_NOTE, PORTAL_API_VERSION } from "./portal-catalogue";
import { listRegionsState } from "./regions";
import { REGIONS_UNAVAILABLE_MESSAGE } from "./region-rules";

/**
 * Marketing Portal read API (Nov 25, 2026). Every route under /api/portal/v1 calls `portalRead`,
 * which checks the service token (lib/portal-auth-rules.ts) before any data is read, limits the
 * rate, answers `no-store` JSON, and writes `portal.read` to the Activity log (actor
 * `service:marketing-portal`, actor_kind `service`; endpoint and a coarse resource id only: never
 * the token, a response body, or a signed URL).
 *
 * The portal is a service, not a person: no staff cookie, guest session, or user JWT is read, and
 * it sees exactly what the brand templates use: facility details, approved and unexpired Branding
 * logos (after the photo-release and expiry checks), regions, and the public template art.
 *
 * Logo links are signed /api/media links for the Viewer role (what a Viewer sees on the Branding
 * page) that end after 10 minutes. Being `role` links, /api/media re-checks the file every time one
 * is opened and refuses it (403) once the logo is restricted (a revoked release included), expired,
 * or no longer approved; they are private, so no shared cache keeps them.
 */

export const PORTAL_ACTOR = "service:marketing-portal";

export const NOT_SET_UP_MESSAGE = "The Marketing Portal API is not set up in ALMDAM.";
const UNAUTHORIZED_MESSAGE = "Unauthorized";
const RATE_MESSAGE = "Too many requests. Wait and try again.";

const readLimiter = new WindowLimiter(PORTAL_READS_PER_WINDOW);
const failureLimiter = new WindowLimiter(PORTAL_FAILURES_PER_WINDOW);

/** Tests only: start every limit window again. */
export function resetPortalLimits(): void {
  readLimiter.reset();
  failureLimiter.reset();
}

const HEADERS = {
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

function answer(body: unknown, status = 200, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...HEADERS, ...extra } });
}

/** Thrown by a handler for an answer that is not a 200 (404, 403, 503). */
export class PortalAnswer extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.error ?? status));
    this.name = "PortalAnswer";
  }
}

export type PortalResult = { body: unknown; resource?: string | null };

function audit(action: "portal.read" | "portal.denied", endpoint: string, details: Record<string, unknown>, resource?: string | null) {
  logAudit({
    actorEmail: PORTAL_ACTOR,
    actorKind: "service",
    action,
    entityType: "portal",
    entityId: resource ?? endpoint,
    summary: buildAuditSummary({ action, actorEmail: PORTAL_ACTOR, detail: endpoint }),
    after: { endpoint, ...details },
  });
}

/**
 * Runs one read. Order: not set up (503) → token; a wrong one is 429 while its address is over the
 * refusal limit, else 401 → token over its read limit (429) → the handler. Nothing is read before
 * the token matches.
 */
export async function portalRead(request: Request, endpoint: string, work: () => Promise<PortalResult>): Promise<NextResponse> {
  const config = portalConfig(process.env);
  if (!config.ok) {
    if (config.reason !== "unset") console.warn(`[portal] token not usable (${config.reason})`);
    return answer({ error: NOT_SET_UP_MESSAGE }, 503);
  }
  const address = addressKey(request.headers);
  const header = request.headers.get("authorization");
  const slot: PortalKeySlot | null = matchPortalToken(header, config.tokens);
  if (!slot) {
    // An address that keeps sending wrong tokens waits out the minute. The right token always gets
    // through, so someone else on a shared outgoing address cannot lock the portal out.
    const blocked = failureLimiter.blockedFor(address);
    if (blocked > 0) return answer({ error: RATE_MESSAGE }, 429, { "Retry-After": String(blocked) });
    failureLimiter.hit(address);
    if (failureLimiter.firstInWindow(address)) audit("portal.denied", endpoint, { refused: refusalReason(header) });
    return answer({ error: UNAUTHORIZED_MESSAGE }, 401, { "WWW-Authenticate": 'Bearer realm="almdam-portal"' });
  }
  const wait = readLimiter.hit(slot);
  if (wait > 0) return answer({ error: RATE_MESSAGE }, 429, { "Retry-After": String(wait) });

  try {
    const result = await work();
    audit("portal.read", endpoint, { resource: result.resource ?? null, status: 200, key_slot: slot }, result.resource);
    return answer(result.body);
  } catch (error) {
    if (error instanceof PortalAnswer) {
      audit("portal.read", endpoint, { status: error.status, key_slot: slot });
      return answer(error.body, error.status);
    }
    if (error instanceof FacilityDetailsMissingError) {
      audit("portal.read", endpoint, { status: 503, key_slot: slot });
      return answer({ error: error.message }, 503);
    }
    console.error("[portal]", endpoint, error instanceof Error ? error.name : "error");
    audit("portal.read", endpoint, { status: 500, key_slot: slot });
    return answer({ error: "ALMDAM could not answer. Try again." }, 500);
  }
}

// ---------------------------------------------------------------------------------------------
// Facilities

export type PortalFacility = {
  id: string;
  display_name: string;
  facility_id: string | null;
  facility_name: string | null;
  core_kit_id: string | null;
  core_kit_name: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  website: string | null;
  main_phone: string | null;
  fax: string | null;
  needs_review: boolean;
  updated_at: string;
};

/** Postgres `timestamptz::text` ("2026-10-18 12:00:00.5+00") as ISO 8601; the raw text when it does not parse. */
export function isoTime(value: string): string {
  const normal = value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
  const ms = Date.parse(normal);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
}

/** What the portal sees of a facility: everything stored except the admin notes and who edited it. */
export function portalFacility(row: FacilityDetails): PortalFacility {
  return {
    id: row.id,
    display_name: row.display_name,
    facility_id: row.facility_id,
    facility_name: row.facility_name,
    core_kit_id: row.core_kit_id,
    core_kit_name: row.core_kit_name,
    street: row.street,
    city: row.city,
    state: row.state,
    zip: row.zip,
    website: row.website,
    main_phone: row.main_phone,
    fax: row.fax,
    needs_review: Boolean(row.needs_review),
    updated_at: isoTime(row.updated_at),
  };
}

export async function listPortalFacilities(): Promise<PortalFacility[]> {
  return (await listFacilityDetails()).map(portalFacility);
}

export async function getPortalFacility(id: string): Promise<PortalFacility | null> {
  const row = await getFacilityDetails(id);
  return row ? portalFacility(row) : null;
}

// ---------------------------------------------------------------------------------------------
// Branding kits and logos

/** How long logo links work. Downloads and share redirects use the same 10 minutes. */
export const PORTAL_LINK_TTL_S = LINK_TTL_S;

/** Whose view the links are checked against when opened: a Viewer's (clean, approved files only). */
const PORTAL_LINK = {
  audience: { kind: "role", role: "viewer" } as const,
  lifetime: "redirect" as const,
  ttlSeconds: PORTAL_LINK_TTL_S,
  absolute: true,
};

export type PortalLogo = {
  id: string;
  filename: string;
  mime_type: string;
  label: string;
  layout: string | null;
  position: number;
  width: number | null;
  height: number | null;
  has_alpha: boolean | null;
  is_master_svg: boolean;
  /** Signed, absolute /api/media links (null when ALMDAM cannot make that picture). */
  urls: { original: string | null; preview: string | null; large: string | null };
  /** When these links stop: 10 minutes, or sooner when the file or its photo release expires first. */
  urls_expire_at: string;
};

export type PortalKit = {
  id: string;
  name: string;
  section: "corporate" | "facility" | "other";
  description: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  logos: PortalLogo[];
};

/**
 * The earliest moment each file stops being usable on its own: its expiry date (only while asset
 * expiry is on, as on the Branding page), or the first day a linked, unrevoked photo release is no
 * longer valid (expires_on, UTC midnight; release checks have no switch). /api/media checks the
 * stored state when a link is opened, not these deadlines, so links never last past them.
 */
async function fileDeadlines(assetIds: string[], assetExpiry: boolean): Promise<Map<string, number>> {
  const deadlines = new Map<string, number>();
  if (assetIds.length === 0) return deadlines;
  const { rows } = await db().query<{ id: string; ends: string | null }>(
    `select a.id::text as id,
            least(case when $2::boolean then a.expires_at end,
                  (select min(r.expires_on)::timestamp at time zone 'UTC'
                     from asset_library.asset_releases ar
                     join asset_library.photo_releases r on r.id = ar.release_id
                    where ar.asset_id = a.id and ar.removed_at is null and r.revoked_at is null))::text as ends
       from asset_library.assets a
      where a.id = any($1::uuid[])`,
    [assetIds, assetExpiry],
  );
  for (const row of rows) {
    const ms = row.ends ? Date.parse(isoTime(row.ends)) : NaN;
    if (Number.isFinite(ms)) deadlines.set(row.id, ms);
  }
  return deadlines;
}

/**
 * Opening a link can hand out a presigned R2 GET that works for 300 seconds, signed after the media
 * route has done its work (at most its `maxDuration`, 300 seconds) in app/api/media/[token]/route.ts.
 * A link near a deadline ends that much earlier, so nothing it leads to outlives the deadline.
 */
export const MEDIA_PRESIGN_S = 300;
export const MEDIA_ROUTE_MAX_S = 300;
export const PORTAL_REDIRECT_RESERVE_S = MEDIA_PRESIGN_S + MEDIA_ROUTE_MAX_S;

/**
 * Whole seconds a link may live: 10 minutes, or (when the file's deadline is sooner) ending early
 * enough that the R2 redirect it hands out also ends a second before the deadline.
 */
export function linkSeconds(signedFrom: number, deadline: number | undefined): number {
  if (deadline === undefined) return PORTAL_LINK_TTL_S;
  return Math.min(PORTAL_LINK_TTL_S, Math.floor((deadline - signedFrom) / 1000) - 1 - PORTAL_REDIRECT_RESERVE_S);
}

export function kitSection(name: string): PortalKit["section"] {
  const trimmed = name.trim();
  if (/^corporate\s*·/i.test(trimmed)) return "corporate";
  if (/^facility\s*·/i.test(trimmed)) return "facility";
  return "other";
}

export async function brandingOn(): Promise<Awaited<ReturnType<typeof getFeatureFlags>>> {
  const flags = await getFeatureFlags();
  if (!coreAssetsEnabled(flags)) {
    throw new PortalAnswer(403, { error: "Branding is turned off in ALMDAM." });
  }
  return flags;
}

/**
 * Approved, unexpired logos of one kit (or every Corporate kit for "corporate"), through
 * getCoreBrand, which runs the photo-release and asset-expiry checks on every file of the kit
 * first and reads approved files with no expiry only. Null for an unknown kit.
 */
export async function portalKitLogos(slug: string): Promise<{ kits: PortalKit[]; expires_at: string } | null> {
  const flags = await brandingOn();
  const brand = await getCoreBrand(slug);
  if (!brand) return null;
  const files = brand.flatMap((kit) => kit.variants).filter((v) => v.status === "approved" && !v.expired_at && !v.restriction_reason);
  const ids = files.map((file) => file.id);
  const [media, deadlines] = await Promise.all([mediaDelivery({ assetIds: ids }), fileDeadlines(ids, assetExpiryEnabled(flags))]);
  // Taken just before signing, in whole seconds, so no link ends before the advertised time.
  const signedFrom = Math.floor(Date.now() / 1000) * 1000;
  let earliest = signedFrom + PORTAL_LINK_TTL_S * 1000;
  const kits: PortalKit[] = brand.map((kit) => {
    const logos = kit.variants
      .filter((v) => v.status === "approved" && !v.expired_at && !v.restriction_reason)
      .flatMap((v): PortalLogo[] => {
        const ttlSeconds = linkSeconds(signedFrom, deadlines.get(v.id));
        // Too close to its deadline for even a short link plus the R2 redirect: leave it out.
        if (ttlSeconds < 5) return [];
        const ends = signedFrom + ttlSeconds * 1000;
        earliest = Math.min(earliest, ends);
        const ref = { assetId: v.id, mime: v.mime_type };
        const options = { ...PORTAL_LINK, ttlSeconds };
        // Only a signed engine link; never the bare delivery string (no R2 or signing key here).
        const url = (delivery: string) => (media.usesEngine(delivery, ref) ? media.url(delivery, ref, options) || null : null);
        return [{
          id: v.id,
          filename: v.filename,
          mime_type: v.mime_type,
          label: v.label,
          layout: v.layout,
          position: v.position,
          width: v.width,
          height: v.height,
          has_alpha: v.has_alpha,
          is_master_svg: kit.master_svg_asset_id === v.id,
          urls: {
            original: url(v.cloudinary_url),
            preview: url(derivativeUrl(v.cloudinary_url, v.mime_type, CLOUDINARY_CORE_THUMB, v.filename)),
            large: url(derivativeUrl(v.cloudinary_url, v.mime_type, CLOUDINARY_FULL, v.filename)),
          },
          urls_expire_at: new Date(ends).toISOString(),
        }];
      });
    return {
      id: kit.id,
      name: kit.name,
      section: kitSection(kit.name),
      description: kit.description,
      tintable: kit.tintable,
      master_svg_asset_id: logos.some((logo) => logo.is_master_svg) ? kit.master_svg_asset_id : null,
      logos,
    };
  });
  // The earliest link's end, so a caller that refreshes at this time never holds a dead link.
  return { kits, expires_at: new Date(earliest).toISOString() };
}

export type PortalKitSummary = {
  id: string;
  name: string;
  section: PortalKit["section"];
  description: string | null;
  tintable: boolean;
  approved_logo_count: number;
  facility_ids: string[];
};

/**
 * Every kit with how many approved, unexpired files it has (as last checked: the logos endpoint
 * runs the release and expiry checks and is the one to trust) and the facility details rows that
 * link to it.
 */
export async function listPortalKits(): Promise<PortalKitSummary[]> {
  await brandingOn();
  const base = `select k.id::text as id, k.name, k.description, k.tintable,
                       (select count(*)::int
                          from asset_library.core_kit_variants v
                          join asset_library.assets a on a.id = v.asset_id
                         where v.kit_id = k.id and a.status = 'approved' and a.expired_at is null
                           and a.restriction_reason is null) as approved_logo_count`;
  type Row = { id: string; name: string; description: string | null; tintable: boolean; approved_logo_count: number; facility_ids: string[] | null };
  let rows: Row[];
  try {
    ({ rows } = await db().query<Row>(
      `${base},
              coalesce((select array_agg(d.id::text order by lower(d.display_name))
                          from asset_library.facility_details d where d.core_kit_id = k.id), '{}') as facility_ids
         from asset_library.core_kits k
        order by lower(k.name), k.id`,
    ));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    ({ rows } = await db().query<Row>(`${base}, '{}'::text[] as facility_ids from asset_library.core_kits k order by lower(k.name), k.id`));
  }
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    section: kitSection(row.name),
    description: row.description,
    tintable: Boolean(row.tintable),
    approved_logo_count: Number(row.approved_logo_count) || 0,
    facility_ids: row.facility_ids ?? [],
  }));
}

export function isKitSlug(value: string): boolean {
  return value === "corporate" || isUuid(value);
}

// ---------------------------------------------------------------------------------------------
// Regions and the index

export async function listPortalRegions(): Promise<{ ready: boolean; regions: { id: string; name: string }[]; note?: string }> {
  const state = await listRegionsState();
  return state.ready ? { ready: true, regions: state.regions } : { ready: false, regions: [], note: REGIONS_UNAVAILABLE_MESSAGE };
}

export type DataQuality = {
  facilities: number;
  needs_review: number;
  missing_main_phone: number;
  missing_fax: number;
  missing_address: number;
  missing_website: number;
  no_kit_linked: number;
  note: string;
};

/** Live counts, so the note stays true as admins check facilities on /admin/facilities. */
export async function portalDataQuality(): Promise<DataQuality | null> {
  try {
    const { rows } = await db().query<Record<string, number>>(
      `select count(*)::int as facilities,
              count(*) filter (where needs_review)::int as needs_review,
              count(*) filter (where nullif(btrim(main_phone), '') is null)::int as missing_main_phone,
              count(*) filter (where nullif(btrim(fax), '') is null)::int as missing_fax,
              count(*) filter (where nullif(btrim(street), '') is null or nullif(btrim(city), '') is null)::int as missing_address,
              count(*) filter (where nullif(btrim(website), '') is null)::int as missing_website,
              count(*) filter (where core_kit_id is null)::int as no_kit_linked
         from asset_library.facility_details`,
    );
    const r = rows[0] ?? {};
    const n = (key: string) => Number(r[key]) || 0;
    return {
      facilities: n("facilities"),
      needs_review: n("needs_review"),
      missing_main_phone: n("missing_main_phone"),
      missing_fax: n("missing_fax"),
      missing_address: n("missing_address"),
      missing_website: n("missing_website"),
      no_kit_linked: n("no_kit_linked"),
      note:
        "Facility details were seeded from the letterhead PDFs (addresses and websites only) and are checked by an ALMDAM admin one by one. " +
        "needs_review true means not checked yet. Phones and fax were not in the PDFs. Values are returned as stored, nulls included; nothing is filled in.",
    };
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export async function portalIndex(): Promise<Record<string, unknown>> {
  return {
    api: "ALMDAM Marketing Portal read API",
    version: PORTAL_API_VERSION,
    auth: "Authorization: Bearer <service token>",
    endpoints: PORTAL_ENDPOINTS,
    links: PORTAL_LINK_NOTE,
    link_ttl_seconds: PORTAL_LINK_TTL_S,
    rate_limit: { per_minute: PORTAL_READS_PER_WINDOW, note: "Per ALMDAM server instance; 429 with Retry-After when over." },
    data_quality: await portalDataQuality(),
  };
}
