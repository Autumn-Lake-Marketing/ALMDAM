import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  AI_RERUN_BRANDING_REASON,
  AI_RERUN_DELETED_REASON,
  AI_RERUN_TYPE_REASON,
  BULK_AI_RERUN_BUDGET_MS,
  BULK_AI_RERUN_CONCURRENCY,
  aiRerunOutcome,
  aiRerunRefusal,
  bulkAiStartLine,
  bulkAiToastLine,
  runBounded,
} from "./bulk-ai-rerun-rules";
import { readingSkipReason } from "./ai-analysis-rules";
import { BULK_ACTION_NEED, bulkActionAllowed } from "./bulk-action-rules";
import { effectiveCapabilities } from "./access-grant-rules";

const root = process.cwd();

test("only files the AI cannot read at all are refused before reading", () => {
  assert.equal(aiRerunRefusal({ mime_type: "image/jpeg", uploaded_by: "a@autumnhc.net" }), null);
  assert.equal(aiRerunRefusal({ mime_type: "image/png", uploaded_by: null }), null);
  assert.equal(aiRerunRefusal({ mime_type: "application/pdf", uploaded_by: null }), null);
  assert.equal(aiRerunRefusal({ mime_type: "image/svg+xml", uploaded_by: null }), null);
  assert.equal(aiRerunRefusal({ mime_type: "video/mp4", uploaded_by: null }), AI_RERUN_TYPE_REASON);
  assert.equal(aiRerunRefusal({ mime_type: "application/zip", uploaded_by: null }), AI_RERUN_TYPE_REASON);
  assert.equal(aiRerunRefusal({ mime_type: "image/png", uploaded_by: "core-folder-import" }), AI_RERUN_BRANDING_REASON);
  assert.equal(aiRerunRefusal({ mime_type: "image/jpeg", uploaded_by: null, purged_at: "2026-11-01" }), AI_RERUN_DELETED_REASON);
});

test("a finished reading is updated; anything else gets the file page's reason", () => {
  assert.deepEqual(aiRerunOutcome({ status: "done" }), { ok: true });
  for (const code of ["flag_off", "daily_cap", "auth", "unavailable", "core_variant", "unsupported_type", undefined]) {
    assert.deepEqual(aiRerunOutcome({ status: "error", code }), { ok: false, reason: readingSkipReason(code) });
  }
  assert.deepEqual(aiRerunOutcome(null), { ok: false, reason: readingSkipReason(null) });
  // The old add-on message is gone for good.
  const reason = (aiRerunOutcome({ status: "skipped" }) as { reason: string }).reason;
  assert.doesNotMatch(reason, /after upload/);
});

test("toast lines", () => {
  assert.equal(bulkAiStartLine(1), "Re-reading 1 file…");
  assert.equal(bulkAiStartLine(4), "Re-reading 4 files…");
  assert.equal(bulkAiToastLine({ updated: 4, notChanged: 0 }), "4 updated");
  assert.equal(bulkAiToastLine({ updated: 3, notChanged: 1 }), "3 updated · 1 not changed");
  assert.equal(bulkAiToastLine({ updated: 20, notChanged: 1, queued: 5 }), "20 updated · 5 waiting · 1 not changed");
  assert.equal(bulkAiToastLine({ updated: 0, notChanged: 4 }), "0 updated · 4 not changed");
});

test("runBounded keeps to its width and leaves what never started", async () => {
  let inFlight = 0;
  let most = 0;
  const done: number[] = [];
  const left = await runBounded(
    Array.from({ length: 10 }, (_, i) => i),
    async (i) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      done.push(i);
      inFlight -= 1;
    },
    { concurrency: 3, budgetMs: 60_000 },
  );
  assert.equal(most, 3);
  assert.deepEqual(left, []);
  assert.deepEqual([...done].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  let clock = 0;
  const started: number[] = [];
  const rest = await runBounded(
    [1, 2, 3, 4, 5],
    async (i) => {
      started.push(i);
      clock += 100;
    },
    { concurrency: 1, budgetMs: 250, now: () => clock },
  );
  assert.deepEqual(started, [1, 2, 3]);
  assert.deepEqual(rest, [4, 5]);
  assert.deepEqual(await runBounded([], async () => {}, { concurrency: 4, budgetMs: 1 }), []);
});

test("bulk Re-run AI tags follows the file page: Approver, a few at a time, inside the route's time", () => {
  assert.equal(BULK_ACTION_NEED.ai_tags, "approver");
  const access = (role: "viewer" | "contributor" | "approver" | "admin") => ({ role, capabilities: effectiveCapabilities(role, []) });
  assert.equal(bulkActionAllowed(access("contributor"), "ai_tags"), false);
  assert.equal(bulkActionAllowed(access("approver"), "ai_tags"), true);
  assert.equal(bulkActionAllowed(access("admin"), "ai_tags"), true);
  assert.ok(BULK_AI_RERUN_CONCURRENCY >= 2 && BULK_AI_RERUN_CONCURRENCY <= 6);
  const route = readFileSync(path.join(root, "app/api/assets/bulk/route.ts"), "utf8");
  const maxDuration = Number(/maxDuration = (\d+)/.exec(route)?.[1]);
  assert.ok(BULK_AI_RERUN_BUDGET_MS + 60_000 <= maxDuration * 1000, "the last reading has a minute to finish");
});

test("the stub that refused every file is gone", () => {
  const tags = readFileSync(path.join(root, "lib/ai-tags.ts"), "utf8");
  const bulk = readFileSync(path.join(root, "lib/bulk-actions.ts"), "utf8");
  assert.doesNotMatch(tags, /image reading after upload/);
  assert.doesNotMatch(bulk, /applyAiTags/);
  assert.match(bulk, /rereadFilesNow/);
});

test("the selected wash is a flat white cover with no blur", () => {
  const css = readFileSync(path.join(root, "app/globals.css"), "utf8");
  const start = css.indexOf(".select-wash {");
  const end = css.indexOf("/* Status and expiry badges stay crisp above the wash. */");
  assert.ok(start > 0 && end > start);
  const block = css.slice(start, end);
  assert.doesNotMatch(block, /backdrop-filter|blur\(/);
  assert.doesNotMatch(block, /gradient/);
  assert.doesNotMatch(css, /\.select-wash\[data-matte|data-matte="light"\] \.select-wash/);
  const alpha = Number(/background: rgb\(255 255 255 \/ (0\.\d+)\)/.exec(block)?.[1]);
  assert.ok(alpha >= 0.55 && alpha <= 0.65, `white at ${alpha}`);
  // Every place #144 put the wash still uses it, with the check on top.
  for (const file of ["app/components/library/AssetCard.tsx", "app/components/LibraryHome.tsx", "app/components/ReviewClient.tsx"]) {
    assert.match(readFileSync(path.join(root, file), "utf8"), /className="select-wash"/, file);
  }
});
