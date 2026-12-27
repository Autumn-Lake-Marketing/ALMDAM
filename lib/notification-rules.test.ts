import assert from "node:assert/strict";
import test from "node:test";
import {
  ALMDAM_ORIGIN,
  buildSlackText,
  dedupeKey,
  notificationTitle,
  reviewPendingTitle,
  safeNotificationPath,
  shareRollupCount,
  shortId,
  shouldSendBell,
} from "./notification-rules";

const ASSET = "3f2a9c1e-1111-4111-8111-111111111111";

test("short ids are eight hex characters", () => {
  assert.equal(shortId(ASSET), "3f2a9c1e");
  assert.equal(shortId("---"), "unknown");
});

test("bell titles use names and slack still uses ids", () => {
  assert.equal(
    notificationTitle({ kind: "review_pending", entityId: ASSET, displayTitle: "Fall Open House flyer" }),
    "“Fall Open House flyer” is waiting for review",
  );
  assert.equal(
    notificationTitle({ kind: "asset_expiring", entityId: ASSET, days: 7, displayTitle: "Fall Open House flyer" }),
    "“Fall Open House flyer” expires in 7 days",
  );
  assert.equal(
    notificationTitle({ kind: "asset_expired", entityId: ASSET, displayTitle: "Fall Open House flyer" }),
    "“Fall Open House flyer” has expired",
  );
  assert.equal(notificationTitle({ kind: "release_expiring", entityId: ASSET, days: 3 }), "A photo release expires in 3 days");
  assert.equal(notificationTitle({ kind: "embed_blocked", entityId: ASSET, host: "news.example" }), "An embed was blocked on news.example");
  assert.equal(
    notificationTitle({ kind: "request_update", entityId: ASSET, requestNotice: "submitted", displayTitle: "Banana flyer" }),
    "New request: “Banana flyer”",
  );
  assert.equal(
    notificationTitle({ kind: "request_update", entityId: ASSET, requestNotice: "assigned", displayTitle: "Banana flyer" }),
    "“Banana flyer” was assigned to you",
  );
  assert.equal(
    notificationTitle({ kind: "request_update", entityId: ASSET, requestNotice: "fulfilled", displayTitle: "Banana flyer" }),
    "Your request “Banana flyer” is ready",
  );
  assert.equal(
    notificationTitle({ kind: "request_update", entityId: ASSET, requestNotice: "due_tomorrow", displayTitle: "Banana flyer" }),
    "“Banana flyer” is due tomorrow",
  );
  assert.equal(
    notificationTitle({ kind: "request_update", entityId: ASSET, requestNotice: "overdue", displayTitle: "Banana flyer" }),
    "“Banana flyer” is overdue",
  );
  assert.equal(notificationTitle({ kind: "phi_flagged", entityId: ASSET }), "Approved assets flagged for PHI review");
  assert.equal(reviewPendingTitle(5), "5 new uploads are waiting for review");
  assert.equal(reviewPendingTitle(1), "1 new upload is waiting for review");
  assert.equal(notificationTitle({ kind: "review_pending", count: 5 }), "5 new uploads are waiting for review");
});

test("slack text is kind, short id, and an ALMDAM link", () => {
  const poisoned = {
    kind: "asset_expiring",
    entityId: ASSET,
    linkPath: `/assets/${ASSET}`,
    origin: "https://evil.example",
    title: "Jane Resident portrait.jpg",
    filename: "jane-resident.jpg",
    subjectName: "Jane Resident",
    full_name: "Hidden Resident",
  };
  const text = buildSlackText(poisoned);
  assert.equal(text, `asset_expiring 3f2a9c1e ${ALMDAM_ORIGIN}/assets/${ASSET}`);
  assert.equal(text.includes("Jane"), false);
  assert.equal(text.includes("Resident"), false);
  assert.equal(text.includes("portrait"), false);
  assert.equal(text.includes("filename"), false);
  assert.equal(text.includes("evil.example"), false);
  assert.match(text, /^asset_expiring 3f2a9c1e https:\/\/assets\.autumnlakemarketing\.com\/assets\//);
});

test("slack accepts the production origin and localhost only", () => {
  const local = buildSlackText({
    kind: "review_pending",
    entityId: ASSET,
    linkPath: "/review",
    origin: "http://localhost:3000",
  });
  assert.equal(local, "review_pending 3f2a9c1e http://localhost:3000/review");
  const prod = buildSlackText({
    kind: "share_link_opened",
    entityId: ASSET,
    linkPath: "/collections/abc",
    origin: "https://assets.autumnlakemarketing.com/",
  });
  assert.ok(prod.startsWith("share_link_opened 3f2a9c1e https://assets.autumnlakemarketing.com/collections/abc"));
});

test("notification paths stay relative", () => {
  assert.equal(safeNotificationPath("/assets/abc"), "/assets/abc");
  assert.equal(safeNotificationPath("https://assets.autumnlakemarketing.com/assets/abc"), null);
  assert.equal(safeNotificationPath("//evil"), null);
  assert.equal(safeNotificationPath(null), null);
});

test("bell skips share opens and generic request updates", () => {
  const cases: [{ kind: "share_link_opened" | "request_update" | "review_pending"; requestNotice?: "submitted" | "assigned" | "fulfilled" | "updated" | "due_tomorrow" | "overdue" | null }, boolean][] = [
    [{ kind: "share_link_opened" }, false],
    [{ kind: "request_update", requestNotice: "updated" }, false],
    [{ kind: "request_update", requestNotice: null }, false],
    [{ kind: "request_update" }, false],
    [{ kind: "request_update", requestNotice: "submitted" }, true],
    [{ kind: "request_update", requestNotice: "assigned" }, true],
    [{ kind: "request_update", requestNotice: "fulfilled" }, true],
    [{ kind: "request_update", requestNotice: "due_tomorrow" }, true],
    [{ kind: "request_update", requestNotice: "overdue" }, true],
    [{ kind: "review_pending" }, true],
  ];
  for (const [input, expected] of cases) {
    assert.equal(shouldSendBell(input), expected, `${input.kind} ${input.requestNotice ?? ""}`);
  }
});

test("share roll-up skips the first open and keeps later days", () => {
  assert.equal(shareRollupCount({ dayCount: 1, day: "2026-10-06", firstOpenedOn: "2026-10-06" }), 0);
  assert.equal(shareRollupCount({ dayCount: 5, day: "2026-10-06", firstOpenedOn: "2026-10-06" }), 4);
  assert.equal(shareRollupCount({ dayCount: 3, day: "2026-10-07", firstOpenedOn: "2026-10-06" }), 3);
  assert.equal(dedupeKey("asset_expiring", [ASSET, "2026-10-20"]), `asset_expiring:${ASSET}:2026-10-20`);
});
