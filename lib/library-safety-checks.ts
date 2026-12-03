import "server-only";
import { after } from "next/server";
import { enforceAssetExpiry } from "./asset-expiry";
import { enforceReleaseRestrictions } from "./photo-releases";

/**
 * The two library-wide safety updates the Library runs on read (asset expiry, and photo releases
 * that expired or were revoked). They almost never change a row, so a Library batch does not wait
 * on them: they run at most once a minute per instance (the pattern of lib/review-count.ts), in
 * the background. The nightly crons still run them, revoking or editing a release enforces its
 * files at once, and opening, downloading, sharing, and approving a file still check that file
 * first, so a file whose date has just passed is never downloadable.
 */
export const LIBRARY_SAFETY_INTERVAL_MS = 60_000;
/** After a failed run, try again sooner than a full interval. */
export const LIBRARY_SAFETY_RETRY_MS = 10_000;

export type SafetyRefresher = {
  /** Starts the checks when they are due; the promise ends when the run in flight (if any) ends. */
  refresh(now?: number): Promise<void>;
};

export function createSafetyRefresher(
  run: () => Promise<unknown>,
  intervalMs = LIBRARY_SAFETY_INTERVAL_MS,
  retryMs = LIBRARY_SAFETY_RETRY_MS,
): SafetyRefresher {
  let startedAt = Number.NEGATIVE_INFINITY;
  let running: Promise<void> | null = null;
  return {
    refresh(now = Date.now()) {
      if (running) return running;
      if (now - startedAt < intervalMs) return Promise.resolve();
      startedAt = now;
      running = run()
        .then(
          () => undefined,
          (error: unknown) => {
            startedAt = now - intervalMs + retryMs;
            console.error("library safety checks failed", error instanceof Error ? error.name : "error");
          },
        )
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}

const refresher = createSafetyRefresher(() => Promise.all([enforceAssetExpiry(), enforceReleaseRestrictions()]));

/**
 * Starts the library-wide checks when due, without making the caller wait. Inside a request the
 * run is kept alive with `after()`; the returned promise is for tests and scripts that want it.
 */
export function refreshLibrarySafetyChecks(): Promise<void> {
  const run = refresher.refresh();
  try {
    after(() => run);
  } catch {
    // Outside a request (tests, scripts): nothing to keep alive.
  }
  return run;
}
