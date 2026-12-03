import assert from "node:assert/strict";
import test from "node:test";
import { versionStatusAfterUpload } from "./version-status";

test("versionStatusAfterUpload", () => {
  const cases: {
    prev: string;
    reason: string | null;
    status: string;
    needsReview: boolean;
    resubmitted: boolean;
  }[] = [
    { prev: "approved", reason: null, status: "pending", needsReview: true, resubmitted: false },
    { prev: "restricted", reason: "manual", status: "pending", needsReview: true, resubmitted: false },
    { prev: "restricted", reason: "release_expired", status: "pending", needsReview: true, resubmitted: false },
    { prev: "restricted", reason: "release_revoked", status: "pending", needsReview: true, resubmitted: false },
    { prev: "restricted", reason: null, status: "pending", needsReview: true, resubmitted: false },
    { prev: "restricted", reason: "asset_expired", status: "restricted", needsReview: false, resubmitted: false },
    { prev: "rejected", reason: null, status: "pending", needsReview: false, resubmitted: true },
    { prev: "pending", reason: null, status: "pending", needsReview: false, resubmitted: false },
    { prev: "archived", reason: null, status: "archived", needsReview: false, resubmitted: false },
  ];
  for (const c of cases) {
    assert.deepEqual(
      versionStatusAfterUpload(c.prev, c.reason),
      { status: c.status, needsReview: c.needsReview, resubmitted: c.resubmitted },
      `${c.prev}/${c.reason}`,
    );
  }
});
