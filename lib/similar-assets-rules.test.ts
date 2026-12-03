import assert from "node:assert/strict";
import test from "node:test";
import { isSimilarCandidate, mergeSimilar, SIMILAR_CANDIDATE_SQL, tagOverlapScore } from "./similar-assets-rules";
import { CORE_UPLOADED_BY } from "./ai-tag-source";

test("tag overlap scores descriptive tags higher and skips generic AI tags", () => {
  assert.equal(
    tagOverlapScore({
      sharedDescriptive: ["picnic", ""],
      sharedAi: ["person", "lanyard"],
      sharedFacility: true,
      sameContentType: true,
    }),
    2 + 1 + 1 + 0.5,
  );
  assert.equal(
    tagOverlapScore({
      sharedDescriptive: [],
      sharedAi: ["smile"],
      sharedFacility: false,
      sameContentType: false,
    }),
    0,
  );
});

test("more like this keeps approved library files only", () => {
  const now = new Date("2026-10-11T12:00:00.000Z");
  assert.equal(isSimilarCandidate({ status: "approved" }, now), true);
  assert.equal(isSimilarCandidate({ status: "approved", expiresAt: "2026-12-01T00:00:00.000Z" }, now), true);
  for (const status of ["restricted", "pending", "rejected", "archived"]) {
    assert.equal(isSimilarCandidate({ status }, now), false);
  }
  assert.equal(isSimilarCandidate({ status: "approved", expiredAt: "2026-10-01T00:00:00.000Z" }, now), false);
  assert.equal(isSimilarCandidate({ status: "approved", restrictionReason: "asset_expired" }, now), false);
  assert.equal(isSimilarCandidate({ status: "approved", expiresAt: "2026-10-11T12:00:00.000Z" }, now), false);
  assert.equal(isSimilarCandidate({ status: "approved", uploadedBy: CORE_UPLOADED_BY }, now), false);
  assert.equal(isSimilarCandidate({ status: "approved", coreKitId: "kit" }, now), false);
  assert.match(SIMILAR_CANDIDATE_SQL, /a\.status = 'approved'/);
  assert.match(SIMILAR_CANDIDATE_SQL, /a\.expired_at is null/);
  assert.match(SIMILAR_CANDIDATE_SQL, /a\.restriction_reason is null/);
  assert.match(SIMILAR_CANDIDATE_SQL, /a\.expires_at is null or a\.expires_at > now\(\)/);
  assert.match(SIMILAR_CANDIDATE_SQL, /core-folder-import/);
  assert.match(SIMILAR_CANDIDATE_SQL, /core_kit_variants/);
});

test("merge keeps vector neighbors first and fills with tag overlap", () => {
  const merged = mergeSimilar(
    [
      { assetId: "v1", score: 0.9 },
      { assetId: "v2", score: 0.2 },
    ],
    [
      { assetId: "v1", score: 5 },
      { assetId: "t1", score: 3 },
      { assetId: "t0", score: 0 },
    ],
    3,
  );
  assert.deepEqual(
    merged.map((hit) => hit.assetId),
    ["v1", "v2", "t1"],
  );
});
