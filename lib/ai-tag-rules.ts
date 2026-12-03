/** Pure merge/filter rules for Cloudinary multi-engine auto-tags. No I/O. */

export const AI_TAG_MIN_CONFIDENCE = 0.8;
export const AI_TAG_MAX = 10;
export const AI_TAG_ENGINES = ["aws_rek_tagging", "google_tagging", "imagga_tagging"] as const;
export const AI_TAG_CATEGORIZATION = AI_TAG_ENGINES.join(",");

export type AiTagEngine = (typeof AI_TAG_ENGINES)[number];

export const AI_TAG_DENYLIST = ["female", "male", "woman", "man", "boy", "girl", "child"] as const;

export type AiTagScore = { name: string; confidence: number | null };

type RawTag = { tag?: unknown; name?: unknown; confidence?: unknown };

type EngineBlock = { status?: unknown; data?: unknown };

export type CategorizationPayload = {
  info?: {
    categorization?: Partial<Record<AiTagEngine, EngineBlock>>;
  };
};

const DENY = new Set<string>(AI_TAG_DENYLIST);

export function isDeniedAiTag(name: string): boolean {
  return DENY.has(name.trim().toLowerCase());
}

export function asConfidence(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  const score = n > 1 ? n / 100 : n;
  if (score > 1) return null;
  return score;
}

function flattenTagData(data: unknown): RawTag[] {
  if (data == null) return [];
  if (Array.isArray(data)) {
    const out: RawTag[] = [];
    for (const item of data) {
      if (Array.isArray(item)) out.push(...flattenTagData(item));
      else if (item && typeof item === "object") out.push(item as RawTag);
    }
    return out;
  }
  if (typeof data === "object" && "tags" in data) {
    return flattenTagData((data as { tags: unknown }).tags);
  }
  return [];
}

/** Tags from one engine block, keeping scores ≥ 0.80. Does not denylist or cap. */
export function parseEngineTags(block: unknown): AiTagScore[] {
  if (!block || typeof block !== "object") return [];
  const data = "data" in block ? (block as EngineBlock).data : block;
  const seen = new Set<string>();
  const out: AiTagScore[] = [];
  for (const row of flattenTagData(data)) {
    const raw = typeof row.tag === "string" ? row.tag : typeof row.name === "string" ? row.name : "";
    const name = raw.trim();
    if (!name) continue;
    const confidence = asConfidence(row.confidence);
    if (confidence == null || confidence < AI_TAG_MIN_CONFIDENCE) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, confidence });
  }
  return out;
}

export function engineStatus(block: unknown): string {
  if (!block || typeof block !== "object" || !("status" in block)) return "";
  return String((block as EngineBlock).status ?? "").toLowerCase();
}

export function engineSettled(block: unknown): boolean {
  const status = engineStatus(block);
  return status === "complete" || status === "error" || status === "failed";
}

export function categorizationOf(payload: unknown): Partial<Record<AiTagEngine, EngineBlock>> {
  if (!payload || typeof payload !== "object") return {};
  const info = "info" in payload ? (payload as CategorizationPayload).info : undefined;
  const cat = info?.categorization;
  return cat && typeof cat === "object" ? cat : {};
}

export function enginesSettled(payload: unknown): boolean {
  const cat = categorizationOf(payload);
  return AI_TAG_ENGINES.every((engine) => engineSettled(cat[engine]));
}

/**
 * Case-insensitive merge: keep one row per name with the highest confidence,
 * drop denylist names, then cap at the top 10 by confidence.
 */
export function mergeAiTags(groups: AiTagScore[][]): AiTagScore[] {
  const best = new Map<string, AiTagScore>();
  for (const group of groups) {
    for (const tag of group) {
      const name = tag.name.trim();
      if (!name || isDeniedAiTag(name)) continue;
      const key = name.toLowerCase();
      const prev = best.get(key);
      const score = tag.confidence ?? -1;
      if (!prev || score > (prev.confidence ?? -1)) best.set(key, { name, confidence: tag.confidence });
    }
  }
  return [...best.values()]
    .sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1) || a.name.localeCompare(b.name))
    .slice(0, AI_TAG_MAX);
}

/** All three engines from a Cloudinary resource/update payload, already merged. */
export function parseCategorizationTags(payload: unknown): AiTagScore[] {
  const cat = categorizationOf(payload);
  return mergeAiTags(AI_TAG_ENGINES.map((engine) => parseEngineTags(cat[engine])));
}
