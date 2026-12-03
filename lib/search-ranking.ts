import "server-only";

import type { AssetRanking } from "./assets";
import { db } from "./db";
import { isMissingAppSettings, readStringSetting } from "./feature-flags";
import { isMissingRelation } from "./pg-errors";
import {
  DEFAULT_RANKING_WEIGHTS,
  facilityAffinity,
  parseRankingWeights,
  RANKING_SETTING_KEY,
  type FacilityAffinity,
  type FacilityUse,
  type RankingWeights,
  withProfileFacility,
} from "./search-ranking-rules";

/**
 * The signals behind the Library's order (lib/search-ranking-rules.ts) that need the database:
 * the admin's weight override and the facilities a person works with most. Both are cached in
 * memory per server instance for a few minutes, so a typing burst does one read, not one per
 * keystroke.
 */

/** Person this ranking is for. Without one (or with no history) only the shared signals count. */
export type RankingPerson = { id?: string | null; email?: string | null };

const CACHE_MS = 5 * 60 * 1000;
const AFFINITY_CACHE_MAX = 500;
/** Days of filters, downloads, and uploads that say where someone works. */
const AFFINITY_WINDOW_DAYS = 180;

let weightsCache: { at: number; value: RankingWeights } | null = null;
const affinityCache = new Map<string, { at: number; value: FacilityAffinity[] }>();

export async function rankingWeights(): Promise<RankingWeights> {
  const now = Date.now();
  if (weightsCache && now - weightsCache.at < CACHE_MS) return weightsCache.value;
  let value: RankingWeights = { ...DEFAULT_RANKING_WEIGHTS };
  try {
    const { rows } = await db().query<{ value: unknown }>(
      `select value from asset_library.app_settings where key = $1`,
      [RANKING_SETTING_KEY],
    );
    if (rows[0]) value = parseRankingWeights(readStringSetting(rows[0].value) ?? rows[0].value);
  } catch (error) {
    if (!isMissingAppSettings(error)) throw error;
  }
  weightsCache = { at: now, value };
  return value;
}

/** Forget cached values (tests, and right after an admin changes the weights). */
export function clearRankingCache(): void {
  weightsCache = null;
  affinityCache.clear();
}

async function safeRows<T extends Record<string, unknown>>(sql: string, params: unknown[]): Promise<T[]> {
  try {
    return (await db().query<T>(sql, params)).rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** The facility on this person's profile (null when blank, or before 20261025120100 is applied). */
export async function profileFacilityId(userId: string | null | undefined): Promise<string | null> {
  const id = userId?.trim();
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    const { rows } = await db().query<{ facility_id: string | null }>(
      `select facility_id::text as facility_id from asset_library.app_users where id = $1::uuid`,
      [id],
    );
    return rows[0]?.facility_id ?? null;
  } catch (error) {
    // Before the profile facility migration: the column is missing.
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42703" || isMissingRelation(error)) return null;
    throw error;
  }
}

/**
 * This person's facilities, strongest first: the facility on their profile (weight 1) when an
 * admin set one, then the ones they filter by, download from, and upload to most
 * (withProfileFacility). Someone new with no profile facility has none.
 */
export async function personFacilityAffinity(person: RankingPerson): Promise<FacilityAffinity[]> {
  const id = person.id?.trim() || null;
  const email = person.email?.trim().toLowerCase() || null;
  if (!id && !email) return [];
  const key = `${id ?? ""}\n${email ?? ""}`;
  const now = Date.now();
  const hit = affinityCache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value;

  const window = `interval '${AFFINITY_WINDOW_DAYS} days'`;
  const [profile, filters, downloads, uploads] = await Promise.all([
    profileFacilityId(id),
    id
      ? safeRows<{ facility_id: string; n: number }>(
          `select f.value as facility_id, count(*)::int as n
             from asset_library.search_events se
             cross join lateral jsonb_array_elements_text(
               case when jsonb_typeof(se.filters->'facilityIds') = 'array' then se.filters->'facilityIds' else '[]'::jsonb end
             ) f(value)
            where se.user_id = $1::uuid and se.occurred_at > now() - ${window}
              and f.value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            group by f.value`,
          [id],
        )
      : Promise.resolve([]),
    email
      ? safeRows<{ facility_id: string; n: number }>(
          `select af.facility_id::text as facility_id, count(*)::int as n
             from asset_library.download_events de
             join asset_library.asset_facilities af on af.asset_id = de.asset_id
            where lower(de.user_email) = $1 and de.created_at > now() - ${window}
            group by af.facility_id`,
          [email],
        )
      : Promise.resolve([]),
    id
      ? safeRows<{ facility_id: string; n: number }>(
          `select af.facility_id::text as facility_id, count(distinct cr.asset_id)::int as n
             from asset_library.asset_creators cr
             join asset_library.asset_facilities af on af.asset_id = cr.asset_id
            where cr.user_id = $1::uuid and cr.created_at > now() - ${window}
            group by af.facility_id`,
          [id],
        )
      : Promise.resolve([]),
  ]);

  const uses = new Map<string, FacilityUse>();
  const entryFor = (facilityId: string) => {
    const existing = uses.get(facilityId);
    if (existing) return existing;
    const fresh: FacilityUse = { facilityId, filters: 0, downloads: 0, uploads: 0 };
    uses.set(facilityId, fresh);
    return fresh;
  };
  for (const row of filters) entryFor(row.facility_id.toLowerCase()).filters += Number(row.n) || 0;
  for (const row of downloads) entryFor(row.facility_id).downloads += Number(row.n) || 0;
  for (const row of uploads) entryFor(row.facility_id).uploads += Number(row.n) || 0;
  const value = withProfileFacility(profile, facilityAffinity([...uses.values()]));

  if (affinityCache.size >= AFFINITY_CACHE_MAX) {
    const oldest = affinityCache.keys().next().value;
    if (oldest !== undefined) affinityCache.delete(oldest);
  }
  affinityCache.set(key, { at: now, value });
  return value;
}

/** Everything `listAssets({ sort: "ranked" })` needs for this person and these words. */
export async function rankingFor(person: RankingPerson | null, q: string): Promise<AssetRanking> {
  const [weights, affinity] = await Promise.all([
    rankingWeights(),
    person ? personFacilityAffinity(person) : Promise.resolve([] as FacilityAffinity[]),
  ]);
  return { weights, q, email: person?.email?.trim().toLowerCase() || null, affinity };
}
