/**
 * How a background lane hands off to its next run: the pure part (no I/O). Used by the engine
 * warm-up (lib/media-warm-batch.ts, app/api/admin/media-warm/run/route.ts). Moved here unchanged
 * from the retired media parity check (lib/media-parity-batch-rules.ts) when Cloudinary went.
 */

/**
 * Invocations one lane chain makes at most (about 16 hours at 4 minutes each), the app's own stop
 * for a chain that should have ended. The warm-up wraps its hop count back to 0 past it.
 */
export const LANE_MAX_HOPS = 240;
/** Waits before each try of a direct handoff (a cold instance, a dropped connection). */
export const HANDOFF_RETRY_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000] as const;
/** How long a lane waits for the database relay to report its POST's status. */
export const RELAY_CONFIRM_MS = 20_000;

/**
 * Whether another direct handoff try may help, from the run route's answer (null: no answer, a
 * timeout or a dropped connection). 202 is a start. 508 is Vercel refusing a function's call to
 * its own deployment as a loop (its recursion protection adds the calling request's x-vercel-id
 * to every outbound fetch, so each lane's call to its next run is nested in the one before and
 * the chain is refused after a few hops); calling the same way again cannot help. That is why
 * lanes hand off through the database relay when it is there.
 */
export function handoffRetryable(status: number | null): boolean {
  if (status == null) return true;
  if (status === 202 || status === 508) return false;
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Plain words for a failed handoff, for the log (status codes only, never URLs or secrets). */
export function handoffFailureWords(status: number | null): string {
  if (status == null) return "no answer";
  if (status === 508) return "Vercel refused the call as a loop (508)";
  return `status ${status}`;
}
