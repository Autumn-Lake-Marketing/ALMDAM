/**
 * How a background lane starts its next run, with the I/O behind ports so the order is tested
 * without a database or a network (lib/lane-handoff.test.ts). Real ports: lib/media-warm-batch.ts
 * (the engine warm-up). Moved here unchanged from the retired media parity check.
 *
 * 1. The database relay (pg_net posts from outside Vercel, so the new run is a fresh request).
 *    It counts once pg_net reports the run route's 202.
 * 2. Otherwise, or when the relay did not get a 202 in time, a direct POST, tried again after no
 *    answer or a 5xx, never after a 508: Vercel's recursion protection refuses a function's
 *    chain of calls to its own deployment, and calling the same way again cannot help.
 */

import { HANDOFF_RETRY_DELAYS_MS, handoffFailureWords, handoffRetryable, LANE_MAX_HOPS, RELAY_CONFIRM_MS } from "./lane-handoff-rules";

export type HandoffPorts = {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Queue the POST in the database; the request id, or null when the relay is not there. */
  relay(origin: string, runId: string, hop: number): Promise<string | null>;
  /** The relayed POST's status (-1: failed without one), or null while pending. */
  relayStatus(requestId: string): Promise<number | null>;
  /** One direct POST of the run route; its status, or null without an answer. */
  post(origin: string, runId: string, hop: number, timeoutMs: number): Promise<number | null>;
};

export type LaneStart = { ok: boolean; via: "relay" | "direct" | null; words: string };

const RELAY_POLL_MS = 1_000;
const DIRECT_TIMEOUT_MS = 15_000;

export async function startLaneWith(ports: HandoffPorts, origin: string | null | undefined, runId: string, hop: number, deadline: number): Promise<LaneStart> {
  if (!origin) return { ok: false, via: null, words: "no site address" };
  if (hop > LANE_MAX_HOPS) return { ok: false, via: null, words: `the chain reached ${LANE_MAX_HOPS} runs` };
  let relayWords: string | null = null;
  const requestId = await ports.relay(origin, runId, hop);
  if (requestId) {
    const until = Math.min(deadline, ports.now() + RELAY_CONFIRM_MS);
    let status: number | null = null;
    while (status == null && ports.now() < until) {
      status = await ports.relayStatus(requestId);
      if (status == null) await ports.sleep(RELAY_POLL_MS);
    }
    if (status === 202) return { ok: true, via: "relay", words: "started" };
    relayWords = `relay: ${status == null ? "no answer yet" : status < 0 ? "failed" : `status ${status}`}`;
  }
  let status: number | null = null;
  for (const delay of HANDOFF_RETRY_DELAYS_MS) {
    if (delay > 0) {
      if (ports.now() + delay + 1_000 > deadline) break;
      await ports.sleep(delay);
    }
    status = await ports.post(origin, runId, hop, Math.max(1_000, Math.min(DIRECT_TIMEOUT_MS, deadline - ports.now())));
    if (status === 202) return { ok: true, via: "direct", words: "started" };
    if (!handoffRetryable(status)) break;
  }
  const words = handoffFailureWords(status);
  return { ok: false, via: null, words: relayWords ? `${relayWords}; direct: ${words}` : words };
}
