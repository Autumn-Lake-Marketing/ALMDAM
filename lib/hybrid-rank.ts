/** Reciprocal rank fusion for library search. Pure. */

export const RRF_K = 60;
export const EXACT_KEYWORD_BOOST = 0.05;
export const SMART_MIN_SIMILARITY = 0.3;

export type VectorHit = { assetId: string; similarity: number };

export function fuseRankings(
  keywordIds: readonly string[],
  vectorHits: readonly VectorHit[],
  options?: {
    k?: number;
    minSimilarity?: number;
    exactIds?: readonly string[];
  },
): string[] {
  const k = options?.k ?? RRF_K;
  const minSimilarity = options?.minSimilarity ?? 0;
  const scores = new Map<string, number>();
  const seenKeyword = new Set<string>();
  let keywordRank = 0;
  for (const id of keywordIds) {
    if (!id || seenKeyword.has(id)) continue;
    seenKeyword.add(id);
    keywordRank += 1;
    scores.set(id, (scores.get(id) ?? 0) + 1 / (k + keywordRank));
  }
  const vectors = vectorHits.filter((hit) => hit.assetId && hit.similarity >= minSimilarity);
  const seenVector = new Set<string>();
  let vectorRank = 0;
  for (const hit of vectors) {
    if (seenVector.has(hit.assetId)) continue;
    seenVector.add(hit.assetId);
    vectorRank += 1;
    scores.set(hit.assetId, (scores.get(hit.assetId) ?? 0) + 1 / (k + vectorRank));
  }
  const exact = new Set(options?.exactIds ?? []);
  for (const id of exact) {
    if (!scores.has(id)) continue;
    scores.set(id, (scores.get(id) ?? 0) + EXACT_KEYWORD_BOOST);
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

/** Ids that appear in the vector list and not in the keyword list. */
export function vectorOnlyIds(keywordIds: readonly string[], vectorHits: readonly VectorHit[], minSimilarity: number): string[] {
  const keyword = new Set(keywordIds);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const hit of vectorHits) {
    if (hit.similarity < minSimilarity || keyword.has(hit.assetId) || seen.has(hit.assetId)) continue;
    seen.add(hit.assetId);
    out.push(hit.assetId);
  }
  return out;
}

export function normalizeSearchQuery(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export type QueryCacheEntry = { vector: number[]; at: number };

/** LRU of query embeddings. key is model + normalized query. */
export function readQueryCache(
  cache: Map<string, QueryCacheEntry>,
  key: string,
  now: number,
  ttlMs: number,
): number[] | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (now - hit.at > ttlMs) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, hit);
  return hit.vector;
}

export function writeQueryCache(
  cache: Map<string, QueryCacheEntry>,
  key: string,
  vector: number[],
  now: number,
  maxEntries: number,
): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { vector, at: now });
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest == null) break;
    cache.delete(oldest);
  }
}

export function shouldUseSmartSearch(input: {
  enabled: boolean;
  query: string;
  paused: boolean;
  hasEmbeddings: boolean;
}): boolean {
  return input.enabled && input.query.trim().length >= 3 && !input.paused && input.hasEmbeddings;
}
