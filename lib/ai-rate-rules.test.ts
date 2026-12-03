import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_RATE_LIMITS,
  REGISTER_MAX_PER_WINDOW,
  REGISTER_WINDOW_MS,
  nextRateCount,
  rateDecision,
  rateLimitMessage,
  rateWindowStart,
  registerRateLimited,
} from "./ai-rate-rules";

test("limits match the plan: 60 reads a minute, 10 writes a minute, 500 download links a day", () => {
  assert.equal(AI_RATE_LIMITS.read.limit, 60);
  assert.equal(AI_RATE_LIMITS.read.windowMs, 60_000);
  assert.equal(AI_RATE_LIMITS.write.limit, 10);
  assert.equal(AI_RATE_LIMITS.download_link.limit, 500);
  assert.equal(AI_RATE_LIMITS.download_link.windowMs, 86_400_000);
});

test("windows are fixed minutes and UTC days", () => {
  const t = Date.UTC(2026, 9, 14, 13, 45, 30, 500);
  assert.equal(rateWindowStart("read", t), Date.UTC(2026, 9, 14, 13, 45, 0, 0));
  assert.equal(rateWindowStart("download_link", t), Date.UTC(2026, 9, 14, 0, 0, 0, 0));
});

test("counting allows the limit, refuses the next once as the first refusal, then resets", () => {
  const start = Date.UTC(2026, 9, 14, 13, 45, 0, 0);
  let counter: { windowStart: number; count: number } | null = null;
  const decisions = [];
  for (let i = 0; i < 62; i += 1) {
    counter = nextRateCount(counter, "read", start + i * 100);
    decisions.push(rateDecision("read", counter.count, start + i * 100));
  }
  assert.equal(decisions[59].allowed, true);
  assert.equal(decisions[60].allowed, false);
  assert.equal(decisions[60].firstRefusal, true);
  assert.equal(decisions[61].allowed, false);
  assert.equal(decisions[61].firstRefusal, false);
  assert.ok(decisions[61].retryAfterSeconds >= 53 && decisions[61].retryAfterSeconds <= 60);
  counter = nextRateCount(counter, "read", start + 60_000);
  assert.equal(counter.count, 1);
});

test("table: decisions at the edges", () => {
  const now = Date.UTC(2026, 9, 14, 23, 0, 0);
  const cases: { bucket: "read" | "write" | "download_link"; count: number; allowed: boolean; first: boolean }[] = [
    { bucket: "write", count: 10, allowed: true, first: false },
    { bucket: "write", count: 11, allowed: false, first: true },
    { bucket: "download_link", count: 500, allowed: true, first: false },
    { bucket: "download_link", count: 501, allowed: false, first: true },
    { bucket: "download_link", count: 502, allowed: false, first: false },
  ];
  for (const row of cases) {
    const got = rateDecision(row.bucket, row.count, now);
    assert.equal(got.allowed, row.allowed, JSON.stringify(row));
    assert.equal(got.firstRefusal, row.first, JSON.stringify(row));
  }
  assert.equal(rateDecision("download_link", 501, now).retryAfterSeconds, 3600);
  assert.match(rateLimitMessage("download_link", 3600), /500 download links a day.*about 1 hour\./);
  assert.match(rateLimitMessage("read", 30), /30 seconds/);
});

test("app registration cap per IP resets after an hour", () => {
  const store = new Map();
  const t0 = 1_000_000;
  for (let i = 0; i < REGISTER_MAX_PER_WINDOW; i += 1) assert.equal(registerRateLimited("ip", t0 + i, store), false);
  assert.equal(registerRateLimited("ip", t0 + 100, store), true);
  assert.equal(registerRateLimited("other", t0 + 100, store), false);
  assert.equal(registerRateLimited("ip", t0 + REGISTER_WINDOW_MS, store), false);
});
