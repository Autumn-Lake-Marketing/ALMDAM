/**
 * Per-connection limits for AI tool calls. Pure: the database keeps one counter row per
 * connection and bucket, and uses the same fixed windows as `rateWindowStart`.
 */

export const AI_RATE_BUCKETS = ["read", "write", "download_link"] as const;
export type AiRateBucket = (typeof AI_RATE_BUCKETS)[number];

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

export const AI_RATE_LIMITS: Record<AiRateBucket, { limit: number; windowMs: number; label: string }> = {
  read: { limit: 60, windowMs: MINUTE, label: "60 requests a minute" },
  write: { limit: 10, windowMs: MINUTE, label: "10 changes a minute" },
  download_link: { limit: 500, windowMs: DAY, label: "500 download links a day" },
};

/** Start of the fixed window that holds `now`: the minute, or the UTC day. */
export function rateWindowStart(bucket: AiRateBucket, now: number): number {
  const { windowMs } = AI_RATE_LIMITS[bucket];
  return Math.floor(now / windowMs) * windowMs;
}

/** Counter after one more call. A call in a new window starts the count again. */
export function nextRateCount(
  current: { windowStart: number; count: number } | null,
  bucket: AiRateBucket,
  now: number,
): { windowStart: number; count: number } {
  const windowStart = rateWindowStart(bucket, now);
  if (!current || current.windowStart !== windowStart) return { windowStart, count: 1 };
  return { windowStart, count: current.count + 1 };
}

export type RateDecision = {
  allowed: boolean;
  /** True only for the first refused call in a window, so a flood writes one Activity row. */
  firstRefusal: boolean;
  /** Seconds until the window resets. */
  retryAfterSeconds: number;
};

export function rateDecision(bucket: AiRateBucket, count: number, now: number): RateDecision {
  const { limit, windowMs } = AI_RATE_LIMITS[bucket];
  const resetAt = rateWindowStart(bucket, now) + windowMs;
  return {
    allowed: count <= limit,
    firstRefusal: count === limit + 1,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
  };
}

export function rateLimitMessage(bucket: AiRateBucket, retryAfterSeconds: number): string {
  const { label } = AI_RATE_LIMITS[bucket];
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const wait =
    retryAfterSeconds >= 3600
      ? plural(Math.ceil(retryAfterSeconds / 3600), "hour")
      : retryAfterSeconds >= 120
        ? plural(Math.ceil(retryAfterSeconds / 60), "minute")
        : plural(retryAfterSeconds, "second");
  return `This AI connection reached its limit of ${label}. Try again in about ${wait}.`;
}

/** Per-instance cap on unauthenticated app registrations from one IP (best effort, like sign-rate). */
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;
export const REGISTER_MAX_PER_WINDOW = 20;

type Bucket = { start: number; count: number };
const registerWindows = new Map<string, Bucket>();

/** True when this registration is over the cap. Counts it either way. */
export function registerRateLimited(key: string, now = Date.now(), store: Map<string, Bucket> = registerWindows): boolean {
  const current = store.get(key);
  if (!current || now - current.start >= REGISTER_WINDOW_MS) {
    store.set(key, { start: now, count: 1 });
    if (store.size > 4000) {
      for (const [k, bucket] of store) {
        if (now - bucket.start >= REGISTER_WINDOW_MS) store.delete(k);
      }
    }
    return false;
  }
  current.count += 1;
  return current.count > REGISTER_MAX_PER_WINDOW;
}
