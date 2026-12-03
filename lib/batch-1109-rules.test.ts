/**
 * Nov 9, 2026 follow-ups to the Dropbox background import: the Upload page's "sent" view after a
 * Dropbox pick, and Review's batch decisions in one request. Pure rules, plus two source checks that
 * keep the page from going back to one request per file.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
  bulkDecisionSkips,
  bulkResultLine,
  bulkToastLine,
  chunkList,
  REVIEW_DECISION_BATCH_MAX,
  reviewDecisionBody,
  reviewDecisionItem,
} from "./review-bulk-rules";
import { dropboxReviewHref, dropboxSentDetails } from "./dropbox-import-rules";
import { reviewGroupKeyFromParam } from "./review-groups";

const source = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("Review batch decisions", () => {
  test("the toast says how many, in plain words", () => {
    assert.equal(bulkToastLine({ action: "approve", done: 34, skipped: 0 }), "34 approved");
    assert.equal(bulkToastLine({ action: "restrict", done: 34, skipped: 0 }), "34 restricted");
    assert.equal(bulkToastLine({ action: "reject", done: 34, skipped: 0 }), "34 sent back");
    assert.equal(bulkToastLine({ action: "approve", done: 1200, skipped: 3 }), "1,200 approved · 3 not changed");
    // The summary above the rows keeps its words.
    assert.equal(bulkResultLine({ action: "approve", done: 34, skipped: 0 }), "Approved 34 files.");
  });

  test("each file's part of the request is its PATCH body without the shared action and reason", () => {
    const body = reviewDecisionBody({
      action: "reject",
      canEditLabels: true,
      facilityIds: ["f1"],
      tags: ["spring"],
      filename: "Fair.jpg",
      rejectionReason: "Blurry",
    });
    assert.deepEqual(reviewDecisionItem("a1", body), { id: "a1", facility_ids: ["f1"], tags: ["spring"], filename: "Fair.jpg" });
    const approve = reviewDecisionBody({ action: "approve", canEditLabels: false, facilityIds: [], tags: [], phiChecked: true });
    assert.deepEqual(reviewDecisionItem("a2", approve), { id: "a2", phi_checked: true });
  });

  test("big batches go in parts; refusals become the summary's list with names and reasons", () => {
    const ids = Array.from({ length: REVIEW_DECISION_BATCH_MAX * 2 + 1 }, (_, i) => i);
    assert.deepEqual(chunkList(ids, REVIEW_DECISION_BATCH_MAX).map((part) => part.length), [REVIEW_DECISION_BATCH_MAX, REVIEW_DECISION_BATCH_MAX, 1]);
    assert.deepEqual(chunkList([], 10), []);
    const names = new Map([["a", "hallway.jpg"], ["b", "lobby.jpg"]]);
    assert.deepEqual(
      bulkDecisionSkips(
        [
          { id: "a", error: "Check the flagged areas before approving.", status: 409, blockers: ["phi_flags_unreviewed"] },
          { id: "b", error: "Privacy checklist incomplete: Answer it.", status: 409 },
          { id: "c", status: 403 },
        ],
        names,
      ),
      [
        { id: "a", filename: "hallway.jpg", reason: "Possible PHI not checked yet: tick “I checked the flagged areas”." },
        { id: "b", filename: "lobby.jpg", reason: "Privacy checklist incomplete: Answer it." },
        { id: "c", filename: "c", reason: "You do not have access to that." },
      ],
    );
  });

  test("Review sends a batch in one request and removes every decided row at once", () => {
    const client = source("app/components/ReviewClient.tsx");
    const runBatch = client.slice(client.indexOf("async function runBatch("), client.indexOf("function startApproveAll("));
    assert.ok(runBatch.length > 0);
    assert.doesNotMatch(runBatch, /await decide\(/, "no request per file");
    assert.match(runBatch, /decideMany\(/);
    assert.match(runBatch, /showToast\(/);
    assert.match(client, /"\/api\/review\/decisions"/);
  });
});

describe("Upload after a Dropbox pick", () => {
  test("Go to Review opens this pick's upload once a file has landed, else the Review list", () => {
    assert.equal(dropboxReviewHref({ reviewHref: null, batchId: "b1", landed: 3 }), null, "no Review queue, no link");
    assert.equal(dropboxReviewHref({ reviewHref: "/review", batchId: null, landed: 3 }), "/review");
    assert.equal(dropboxReviewHref({ reviewHref: "/review", batchId: "b1", landed: 0 }), "/review", "nothing in Review yet");
    const href = dropboxReviewHref({ reviewHref: "/review", batchId: "4f1c", landed: 1 });
    assert.ok(href?.startsWith("/review/"));
    assert.equal(reviewGroupKeyFromParam(href!.slice("/review/".length)), "batch:4f1c", "the Review upload page's own key");
  });

  test("the sent view reads back what went with the files", () => {
    assert.deepEqual(
      dropboxSentDetails({
        facilityNames: ["Alice Manor", "Arlington West"],
        tags: ["spring", "fair"],
        creatorNames: ["Ari Winters"],
        uploadedBy: "  ",
        expiresOn: "2027-01-31",
        expiryAction: "archive",
      }),
      [
        { label: "Facilities", value: "Alice Manor, Arlington West" },
        { label: "Who made this", value: "Ari Winters" },
        { label: "Tags", value: "spring, fair" },
        { label: "Expires", value: "2027-01-31 (then archived)" },
      ],
    );
    assert.deepEqual(
      dropboxSentDetails({ facilityNames: [], tags: [], creatorNames: [], uploadedBy: "Marketing" }).map((row) => row.value),
      ["None", "You", "None", "Marketing"],
    );
  });

  test("the Upload form swaps its fields for the sent view, with Upload more and Go to Review", () => {
    const form = source("app/components/UploadForm.tsx");
    assert.match(form, /if \(sent\) \{/);
    assert.match(form, />\s*Upload more\s*</);
    assert.match(form, />\s*Go to Review\s*</);
    assert.match(form, /function uploadMore\(\)/);
    assert.doesNotMatch(form, /stay here so their progress shows/);
  });
});
