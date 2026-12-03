import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_ANALYSIS_BATCH,
  AI_DAILY_ANALYSIS_CAP,
  AI_EMBED_BATCH,
  budgetExpired,
  orderBackfillCandidates,
  planBackfillBatch,
  remainingDailyAnalyses,
  splitInlineAnalysis,
} from "./ai-backfill-rules";

test("backfill candidates are queued, then never, then stale, newest first", () => {
  const ordered = orderBackfillCandidates([
    { id: "old-never", need: "never", createdAt: "2026-01-01" },
    { id: "new-stale", need: "stale", createdAt: "2026-08-01" },
    { id: "queued", need: "queued", createdAt: "2026-02-01" },
    { id: "new-never", need: "never", createdAt: "2026-09-01" },
  ]);
  assert.deepEqual(
    ordered.map((row) => row.id),
    ["queued", "new-never", "old-never", "new-stale"],
  );
});

test("a run respects the daily cap and the per-run caps", () => {
  const analysis = Array.from({ length: 40 }, (_, index) => ({
    id: `a${index}`,
    need: "never" as const,
    createdAt: `2026-01-${String(index + 1).padStart(2, "0")}`,
  }));
  const embeddings = [{ id: "e1", need: "never" as const, createdAt: "2026-02-01" }];
  const planned = planBackfillBatch({ analysis, embeddings, doneToday: AI_DAILY_ANALYSIS_CAP - 2 });
  assert.equal(planned.analyzeIds.length, 2);
  assert.ok(planned.embedIds.includes("e1"));
  assert.equal(remainingDailyAnalyses(AI_DAILY_ANALYSIS_CAP), 0);
  assert.equal(AI_ANALYSIS_BATCH, 25);
  assert.equal(AI_EMBED_BATCH, 200);
  const full = planBackfillBatch({ analysis, embeddings, doneToday: 0 });
  assert.equal(full.analyzeIds.length, 25);
  assert.ok(full.embedIds.length <= 200);
});

test("inline analysis keeps 25 now and queues the rest", () => {
  const ids = Array.from({ length: 30 }, (_, index) => `id-${index}`);
  const split = splitInlineAnalysis(ids);
  assert.equal(split.now.length, 25);
  assert.equal(split.queued.length, 5);
  assert.equal(budgetExpired(0, 240_000), true);
  assert.equal(budgetExpired(0, 239_999), false);
});
