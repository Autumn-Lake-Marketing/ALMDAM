/**
 * Per-instance cap on upload signatures for one outside upload link and one visitor (F-08).
 * Best effort: a flood across many server instances is not counted exactly.
 */

export const SIGN_WINDOW_MS = 10 * 60 * 1000;
/** Requests per window. Each request can sign up to the link's file cap. */
export const SIGN_MAX_PER_WINDOW = 30;

type Bucket = { start: number; count: number };

const windows = new Map<string, Bucket>();

/** True when this request is over the cap. Counts the request either way. */
export function signRateLimited(key: string, now = Date.now(), store: Map<string, Bucket> = windows): boolean {
  const current = store.get(key);
  if (!current || now - current.start >= SIGN_WINDOW_MS) {
    store.set(key, { start: now, count: 1 });
    if (store.size > 4000) {
      for (const [k, bucket] of store) {
        if (now - bucket.start >= SIGN_WINDOW_MS) store.delete(k);
      }
    }
    return false;
  }
  current.count += 1;
  return current.count > SIGN_MAX_PER_WINDOW;
}

/**
 * Multipart part signing on outside upload links: a 100 GB file needs about 140 batches, so
 * this cap is separate and much higher than the per-request signature cap.
 */
export const PART_SIGN_MAX_PER_WINDOW = 1500;

const partWindows = new Map<string, Bucket>();

export function partSignRateLimited(key: string, now = Date.now(), store: Map<string, Bucket> = partWindows): boolean {
  const current = store.get(key);
  if (!current || now - current.start >= SIGN_WINDOW_MS) {
    store.set(key, { start: now, count: 1 });
    if (store.size > 4000) {
      for (const [k, bucket] of store) {
        if (now - bucket.start >= SIGN_WINDOW_MS) store.delete(k);
      }
    }
    return false;
  }
  current.count += 1;
  return current.count > PART_SIGN_MAX_PER_WINDOW;
}
