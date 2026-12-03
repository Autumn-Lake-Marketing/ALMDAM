import assert from "node:assert/strict";
import test from "node:test";
import {
  liveCounters,
  outcomeWords,
  refusalGroup,
  refusalKindOf,
  refusedWords,
  summarizeUsage,
  usageDayStart,
  type UsageCountRow,
} from "./ai-usage-rules";

function row(patch: Partial<UsageCountRow>): UsageCountRow {
  return {
    connection_id: "c1",
    tool: "search_library",
    outcome: "ok",
    refusal: null,
    today: 0,
    last7: 0,
    last30: 0,
    last_at: null,
    ...patch,
  };
}

test("usage adds up calls, reads vs writes, confirms, refusals, errors, and top tools", () => {
  const usage = summarizeUsage([
    row({ tool: "search_library", today: 3, last7: 10, last30: 20, last_at: "2026-10-14T10:00:00Z" }),
    row({ tool: "read_resource", today: 1, last7: 2, last30: 2, last_at: "2026-10-13T10:00:00Z" }),
    row({ tool: "approve_assets", outcome: "ok", today: 0, last7: 1, last30: 4, last_at: "2026-10-14T11:00:00Z" }),
    row({ tool: "approve_assets", outcome: "confirm", last7: 1, last30: 2 }),
    row({ tool: "get_download_link", outcome: "refused", refusal: "rate_limit", today: 1, last7: 1, last30: 1 }),
    row({ tool: "reject_assets", outcome: "refused", refusal: "connection_off", last30: 3 }),
    row({ tool: "delete_assets", outcome: "refused", refusal: "role_off", last30: 1 }),
    row({ tool: "start_upload", outcome: "refused", refusal: "level", last30: 1 }),
    row({ tool: "update_asset_details", outcome: "refused", refusal: "role", last30: 1 }),
    row({ tool: "get_asset", outcome: "refused", refusal: null, last30: 2 }),
    row({ tool: "get_asset", outcome: "error", last30: 1 }),
    row({ connection_id: "c2", tool: "list_users", today: 5, last7: 5, last30: 5 }),
  ]);
  const one = usage.get("c1");
  assert.ok(one);
  assert.equal(one.today, 5);
  assert.equal(one.last7, 15);
  assert.equal(one.last30, 38);
  // Writes: approve 4+2, reject 3, delete 1, start_upload 1, update_asset_details 1.
  assert.equal(one.writes, 12);
  assert.equal(one.reads, 26);
  assert.equal(one.reads + one.writes, one.last30);
  assert.equal(one.confirms, 2);
  assert.equal(one.errors, 1);
  assert.deepEqual(one.refused, { total: 9, rate_limit: 1, level: 1, role: 1, turned_off: 4, other: 2 });
  assert.equal(one.lastCallAt, "2026-10-14T11:00:00Z");
  assert.deepEqual(one.topTools, [
    { tool: "search_library", count: 20 },
    { tool: "approve_assets", count: 6 },
    { tool: "get_asset", count: 3 },
    { tool: "reject_assets", count: 3 },
    { tool: "read_resource", count: 2 },
  ]);
  assert.equal(usage.get("c2")?.today, 5);
  assert.equal(usage.get("c3"), undefined);
});

test("counts arrive as strings from Postgres and bad values count as zero", () => {
  const usage = summarizeUsage([row({ today: "2", last7: "4", last30: "x" as unknown as string })]);
  assert.equal(usage.get("c1")?.today, 2);
  assert.equal(usage.get("c1")?.last30, 0);
});

test("refusal kinds: stored kind wins, old rate-limit rows are recognized", () => {
  assert.equal(refusalKindOf("level"), "level");
  assert.equal(refusalKindOf(null, "AI app “x” was refused (get_asset) for a@b: This AI connection reached its limit of 60 requests a minute."), "rate_limit");
  assert.equal(refusalKindOf(null, "AI app “x” was refused: Restricted"), "rule");
  assert.equal(refusalKindOf("nonsense"), "rule");
  assert.equal(refusalGroup("connection_off"), "turned_off");
  assert.equal(refusalGroup("feature_off"), "turned_off");
  assert.equal(refusalGroup("rule"), "other");
});

test("live counters only count the current window", () => {
  const now = Date.parse("2026-10-14T10:30:20Z");
  const rows = [
    { connection_id: "c1", bucket: "read", window_start: "2026-10-14T10:30:00Z", count: 12 },
    { connection_id: "c1", bucket: "write", window_start: "2026-10-14T10:29:00Z", count: 4 },
    { connection_id: "c1", bucket: "download_link", window_start: "2026-10-14T00:00:00Z", count: "37" },
    { connection_id: "c2", bucket: "read", window_start: "2026-10-14T10:30:00Z", count: 50 },
  ];
  assert.deepEqual(liveCounters(rows, "c1", now), {
    callsThisMinute: { used: 12, limit: 60 },
    changesThisMinute: { used: 0, limit: 10 },
    downloadLinksToday: { used: 37, limit: 500 },
  });
  assert.equal(usageDayStart(now).toISOString(), "2026-10-14T00:00:00.000Z");
});

test("plain words for outcomes and refusals", () => {
  assert.equal(outcomeWords("ok", null), "Done");
  assert.equal(outcomeWords("confirm", null), "Asked the person to confirm");
  assert.equal(outcomeWords("refused", "connection_off"), "Refused (turned off)");
  assert.equal(outcomeWords("refused", null, "reached its limit of 10 changes a minute"), "Refused (rate limit)");
  assert.equal(outcomeWords("error", null), "Something went wrong");
  assert.equal(refusedWords({ total: 0, rate_limit: 0, level: 0, role: 0, turned_off: 0, other: 0 }), "");
  assert.equal(
    refusedWords({ total: 3, rate_limit: 2, level: 0, role: 0, turned_off: 1, other: 0 }),
    "3 refused (2 rate limit, 1 turned off)",
  );
});
