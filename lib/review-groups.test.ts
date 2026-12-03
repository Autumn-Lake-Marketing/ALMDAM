import assert from "node:assert/strict";
import test from "node:test";
import {
  groupReviewAssets,
  reviewBatchTitle,
  reviewFileCountLine,
  reviewGroupHref,
  reviewGroupKeyFromParam,
  reviewListHref,
  reviewStatusChips,
  uploaderLabel,
  type ReviewAssetRef,
} from "./review-groups";

function row(partial: Partial<ReviewAssetRef> & Pick<ReviewAssetRef, "id" | "created_at">): ReviewAssetRef {
  return {
    uploaded_by: "Ari Winters <ari@autumnlakemarketing.com>",
    source: "manual",
    upload_link_id: null,
    upload_link_name: null,
    upload_batch_id: null,
    ...partial,
  };
}

test("uploader label prefers a display name", () => {
  assert.equal(uploaderLabel("Ari Winters <ari@autumnlakemarketing.com>"), "Ari Winters");
  assert.equal(uploaderLabel("ari@autumnlakemarketing.com"), "ari");
  assert.equal(uploaderLabel("Dropbox"), "Dropbox");
  assert.equal(uploaderLabel(null), "Someone");
});

test("uploads group by batch, newest first, and person merges them", () => {
  const assets = [
    row({ id: "a", created_at: "2026-10-11T18:10:00.000Z", upload_batch_id: "batch-1" }),
    row({ id: "b", created_at: "2026-10-11T18:11:00.000Z", upload_batch_id: "batch-1" }),
    row({ id: "c", created_at: "2026-10-11T20:00:00.000Z", upload_batch_id: "batch-2" }),
    row({
      id: "d",
      created_at: "2026-10-11T15:00:00.000Z",
      source: "upload_link",
      upload_link_id: "link-1",
      upload_link_name: "Family weekend",
      uploaded_by: "Jordan Lee <jordan@example.com>",
      upload_batch_id: "batch-3",
    }),
  ];
  const uploads = groupReviewAssets(assets, "upload");
  assert.equal(uploads[0]?.assets.map((asset) => asset.id).join(""), "c");
  assert.equal(uploads[1]?.assets.map((asset) => asset.id).join(""), "ab");
  assert.match(uploads[1]?.label ?? "", /^Ari Winters · 2 files · /);
  assert.match(uploads[2]?.label ?? "", /^Outside upload link: Family weekend · 1 file · /);

  const people = groupReviewAssets(assets, "person");
  assert.equal(people.length, 2);
  assert.equal(people[0]?.assets.map((asset) => asset.id).sort().join(""), "abc");
  assert.equal(people[1]?.assets[0]?.id, "d");
});

test("batch links round-trip and privacy chips count files that cannot be approved", () => {
  assert.equal(reviewBatchTitle(row({ id: "a", created_at: "2026-10-11T18:00:00.000Z" })), "Ari Winters");
  assert.equal(
    reviewBatchTitle(
      row({
        id: "d",
        created_at: "2026-10-11T18:00:00.000Z",
        source: "upload_link",
        upload_link_id: "link-1",
        upload_link_name: "Family weekend",
      }),
    ),
    "Outside upload link: Family weekend",
  );
  assert.equal(reviewFileCountLine([{ status: "pending" }, { status: "pending" }, { status: "rejected" }]), "2 pending · 1 sent back");
  const key = "gap:ada@example.com|manual|:1";
  assert.equal(reviewGroupHref("upload", key), `/review/${encodeURIComponent(key)}`);
  assert.equal(reviewGroupHref("person", "person:ada@example.com", "dropbox"), "/review/person/person%3Aada%40example.com?source=dropbox");
  assert.equal(reviewListHref("person", "manual"), "/review?group=person&source=manual");
  assert.equal(reviewGroupKeyFromParam(encodeURIComponent(key)), key);
  assert.equal(reviewGroupKeyFromParam(key), key);

  const chips = reviewStatusChips(
    [
      { id: "a", status: "pending", ai_tags: [] },
      { id: "b", status: "pending", ai_tags: [] },
      { id: "c", status: "rejected", ai_tags: [] },
    ],
    {
      today: "2026-10-11",
      releasesEnabled: true,
      checklistRequired: true,
      privacyByAsset: {
        b: {
          contains_people: {
            checked: false,
            intended_uses: null,
            checked_by: "ada@example.com",
            checked_at: "2026-10-11T00:00:00.000Z",
          },
        },
      },
      phiOpen: { a: true },
    },
  );
  assert.deepEqual(chips, ["1 needs a privacy check", "1 possible PHI"]);
  assert.deepEqual(
    reviewStatusChips([{ id: "a", status: "pending", ai_tags: [] }], {
      today: "2026-10-11",
      releasesEnabled: true,
      checklistRequired: false,
    }),
    [],
  );
});

test("pending rows without a batch id cluster when uploads are under 10 minutes apart", () => {
  const assets = [
    row({ id: "a", created_at: "2026-10-11T18:00:00.000Z", uploaded_by: "ada@example.com" }),
    row({ id: "b", created_at: "2026-10-11T18:09:00.000Z", uploaded_by: "ada@example.com" }),
    row({ id: "c", created_at: "2026-10-11T18:30:00.000Z", uploaded_by: "ada@example.com" }),
  ];
  const groups = groupReviewAssets(assets, "upload");
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups.map((group) => group.assets.map((asset) => asset.id)),
    [["c"], ["a", "b"]],
  );
});
