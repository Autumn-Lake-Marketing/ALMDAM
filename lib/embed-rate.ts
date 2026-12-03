/** Per-instance hit window. A flood on one lambda does not have to be exact. */

import { EMBED_HIT_WINDOW_MS } from "./embed-rules";

type Bucket = { start: number; count: number };

const windows = new Map<string, Bucket>();

/** Count of hits for this token in the current minute, including this one. */
export function embedWindowCount(token: string, now = Date.now()): number {
  const current = windows.get(token);
  if (!current || now - current.start >= EMBED_HIT_WINDOW_MS) {
    windows.set(token, { start: now, count: 1 });
    if (windows.size > 4000) {
      for (const [key, bucket] of windows) {
        if (now - bucket.start >= EMBED_HIT_WINDOW_MS) windows.delete(key);
      }
    }
    return 1;
  }
  current.count += 1;
  return current.count;
}
