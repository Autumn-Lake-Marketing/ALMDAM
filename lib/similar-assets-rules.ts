/** Tag-overlap scoring and merge with vector neighbors. Pure. */

import { CORE_VARIANT_SQL, isCoreVariant } from "./ai-tag-source";

export const SIMILAR_LIMIT = 12;

/**
 * More like this only offers approved files a viewer may open.
 * Restricted, expired, pending, rejected, archived, and Core kit variants stay out.
 * The asset alias in SQL must be `a`.
 */
export const SIMILAR_CANDIDATE_SQL = `a.status = 'approved'
  and a.expired_at is null
  and a.restriction_reason is null
  and (a.expires_at is null or a.expires_at > now())
  and not ${CORE_VARIANT_SQL}`;

export type SimilarCandidate = {
  status: string;
  expiredAt?: string | null;
  expiresAt?: string | null;
  restrictionReason?: string | null;
  uploadedBy?: string | null;
  coreKitId?: string | null;
};

/** Same rule as {@link SIMILAR_CANDIDATE_SQL}. `now` is the clock for a due expiry date. */
export function isSimilarCandidate(asset: SimilarCandidate, now = new Date()): boolean {
  if (asset.status !== "approved") return false;
  if (asset.expiredAt) return false;
  if (asset.restrictionReason) return false;
  if (asset.expiresAt) {
    const at = new Date(asset.expiresAt).getTime();
    if (!Number.isNaN(at) && at <= now.getTime()) return false;
  }
  if (isCoreVariant({ uploaded_by: asset.uploadedBy, core_kit_id: asset.coreKitId })) return false;
  return true;
}
export const GENERIC_SIMILAR_TAGS = [
  "person",
  "people",
  "indoor",
  "outdoor",
  "adult",
  "human",
  "man",
  "woman",
  "face",
  "portrait",
  "clothing",
  "smile",
] as const;

const GENERIC = new Set<string>(GENERIC_SIMILAR_TAGS);

export function isGenericSimilarTag(name: string): boolean {
  return GENERIC.has(name.trim().toLowerCase());
}

export function tagOverlapScore(input: {
  sharedDescriptive: readonly string[];
  sharedAi: readonly string[];
  sharedFacility: boolean;
  sameContentType: boolean;
}): number {
  let score = 0;
  for (const tag of input.sharedDescriptive) {
    if (tag.trim()) score += 2;
  }
  for (const tag of input.sharedAi) {
    if (tag.trim() && !isGenericSimilarTag(tag)) score += 1;
  }
  if (input.sharedFacility) score += 1;
  if (input.sameContentType) score += 0.5;
  return score;
}

export type SimilarHit = { assetId: string; score: number };

/** Vector neighbors first, then tag-overlap fill, excluding ids already chosen. */
export function mergeSimilar(
  vector: readonly SimilarHit[],
  tags: readonly SimilarHit[],
  limit = SIMILAR_LIMIT,
): SimilarHit[] {
  const out: SimilarHit[] = [];
  const seen = new Set<string>();
  const rankedVector = [...vector].sort((a, b) => b.score - a.score || a.assetId.localeCompare(b.assetId));
  for (const hit of rankedVector) {
    if (!hit.assetId || seen.has(hit.assetId) || hit.score <= 0) continue;
    seen.add(hit.assetId);
    out.push(hit);
    if (out.length >= limit) return out;
  }
  const rankedTags = [...tags].sort((a, b) => b.score - a.score || a.assetId.localeCompare(b.assetId));
  for (const hit of rankedTags) {
    if (!hit.assetId || seen.has(hit.assetId) || hit.score <= 0) continue;
    seen.add(hit.assetId);
    out.push(hit);
    if (out.length >= limit) return out;
  }
  return out;
}
