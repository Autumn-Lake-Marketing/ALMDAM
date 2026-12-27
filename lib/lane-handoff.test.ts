import assert from "node:assert/strict";
import test from "node:test";
import { handoffFailureWords, handoffRetryable, LANE_MAX_HOPS } from "./lane-handoff-rules";
import { startLaneWith, type HandoffPorts } from "./lane-handoff";

const ORIGIN = "https://assets.autumnlakemarketing.com";
const RUN = "00000000-0000-4000-8000-000000000001";

/** Ports on a fake clock: `relay` answers with a request id or null, statuses come in order. */
function ports(input: { relay: string | null; relayStatuses?: (number | null)[]; direct?: (number | null)[] }) {
  let now = 0;
  const calls = { relay: 0, status: 0, post: [] as number[], hops: [] as number[] };
  const relayStatuses = [...(input.relayStatuses ?? [])];
  const direct = [...(input.direct ?? [])];
  const p: HandoffPorts = {
    now: () => now,
    sleep: async (ms) => void (now += ms),
    relay: async (_origin, _run, hop) => {
      calls.relay++;
      calls.hops.push(hop);
      return input.relay;
    },
    relayStatus: async () => {
      calls.status++;
      return relayStatuses.length > 0 ? (relayStatuses.shift() ?? null) : null;
    },
    post: async () => {
      calls.post.push(now);
      now += 200;
      return direct.length > 0 ? (direct.shift() ?? null) : null;
    },
  };
  return { p, calls };
}

test("handoff: through the database relay once pg_net reports the run route's 202; no direct call", async () => {
  const { p, calls } = ports({ relay: "41", relayStatuses: [null, null, 202] });
  const start = await startLaneWith(p, ORIGIN, RUN, 7, 285_000);
  assert.deepEqual(start, { ok: true, via: "relay", words: "started" });
  assert.deepEqual(calls.hops, [7]);
  assert.equal(calls.post.length, 0);
});

test("handoff: no relay (migration not applied): a direct call, tried again after no answer", async () => {
  const { p, calls } = ports({ relay: null, direct: [null, 503, 202] });
  const start = await startLaneWith(p, ORIGIN, RUN, 1, 285_000);
  assert.deepEqual(start, { ok: true, via: "direct", words: "started" });
  assert.equal(calls.post.length, 3);
});

test("handoff: a 508 (Vercel's loop guard) is never retried, and the log says why", async () => {
  const { p, calls } = ports({ relay: null, direct: [508, 202] });
  const start = await startLaneWith(p, ORIGIN, RUN, 4, 285_000);
  assert.equal(start.ok, false);
  assert.match(start.words, /loop \(508\)/);
  assert.equal(calls.post.length, 1);
});

test("handoff: a relayed POST that failed falls back to a direct call", async () => {
  const { p } = ports({ relay: "9", relayStatuses: [-1], direct: [202] });
  assert.deepEqual(await startLaneWith(p, ORIGIN, RUN, 2, 285_000), { ok: true, via: "direct", words: "started" });
  const refused = ports({ relay: "9", relayStatuses: [401], direct: [401] });
  const start = await startLaneWith(refused.p, ORIGIN, RUN, 2, 285_000);
  assert.equal(start.ok, false);
  assert.equal(start.words, "relay: status 401; direct: status 401");
});

test("handoff: retries stop at the deadline; no site address or too long a chain starts nothing", async () => {
  const { p, calls } = ports({ relay: null, direct: [null, null, null, null, null] });
  const start = await startLaneWith(p, ORIGIN, RUN, 1, 6_000);
  assert.equal(start.ok, false);
  assert.ok(calls.post.every((at) => at < 6_000), "no try after the deadline");
  assert.ok(calls.post.length < 5);
  assert.equal((await startLaneWith(p, null, RUN, 1, 285_000)).words, "no site address");
  const long = ports({ relay: "1", relayStatuses: [202] });
  assert.equal((await startLaneWith(long.p, ORIGIN, RUN, LANE_MAX_HOPS + 1, 285_000)).ok, false);
  assert.equal(long.calls.relay, 0);
});

test("handoff: retry what may pass; never a 508 (Vercel's loop guard) or a refusal", () => {
  assert.equal(handoffRetryable(null), true, "no answer: a cold instance or a dropped connection");
  assert.equal(handoffRetryable(503), true);
  assert.equal(handoffRetryable(429), true);
  assert.equal(handoffRetryable(202), false);
  assert.equal(handoffRetryable(508), false);
  assert.equal(handoffRetryable(401), false);
  assert.equal(handoffRetryable(400), false);
  assert.match(handoffFailureWords(508), /loop \(508\)/);
  assert.equal(handoffFailureWords(null), "no answer");
  assert.equal(handoffFailureWords(503), "status 503");
});
