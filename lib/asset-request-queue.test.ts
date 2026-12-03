import assert from "node:assert/strict";
import test from "node:test";
import {
  parseRequestListQuery,
  requestDueLabel,
  requesterLabel,
  requestFiltersActive,
  requestQueueHref,
  shortRequestDay,
} from "./asset-request-rules";

const today = "2026-10-14";

test("due labels count days for open requests", () => {
  assert.equal(requestDueLabel(null, "new", today), null);
  assert.equal(requestDueLabel("2026-10-12", "new", today), "Overdue by 2 days");
  assert.equal(requestDueLabel("2026-10-13", "in_progress", today), "Overdue by 1 day");
  assert.equal(requestDueLabel("2026-10-14", "new", today), "Due today");
  assert.equal(requestDueLabel("2026-10-15", "new", today), "Due tomorrow");
  assert.equal(requestDueLabel("2026-10-18", "new", today), "Due in 4 days");
  assert.equal(requestDueLabel("2026-11-02", "new", today), "Due Nov 2");
});

test("closed requests show the plain date, never overdue", () => {
  assert.equal(requestDueLabel("2026-10-01", "fulfilled", today), "Due Oct 1");
  assert.equal(requestDueLabel("2026-10-01", "declined", today), "Due Oct 1");
});

test("short days add the year only when it differs", () => {
  assert.equal(shortRequestDay("2026-10-02", today), "Oct 2");
  assert.equal(shortRequestDay("2025-12-30", today), "Dec 30, 2025");
});

test("requester shows the person, or the link a visitor used", () => {
  assert.equal(requesterLabel({ source: "staff", requester_name: null, requester_email: "pat@autumnhc.net", request_link_name: null }), "pat@autumnhc.net");
  assert.equal(requesterLabel({ source: "staff", requester_name: "Pat", requester_email: "pat@autumnhc.net", request_link_name: null }), "Pat");
  assert.equal(
    requesterLabel({ source: "public_link", requester_name: "Sam", requester_email: null, request_link_name: "Oak Ridge" }),
    "Sam via Oak Ridge",
  );
  assert.equal(requesterLabel({ source: "public_link", requester_name: null, requester_email: null, request_link_name: null }), "Via request link");
});

test("queue links keep the other filters and drop empty ones", () => {
  const query = parseRequestListQuery({ status: "new", type: "access" });
  assert.equal(requestQueueHref(query, {}), "/requests?status=new&type=access");
  assert.equal(requestQueueHref(query, { status: "" }), "/requests?type=access");
  assert.equal(requestQueueHref(query, { status: "", type: "" }), "/requests");
  assert.equal(requestFiltersActive(query), true);
  assert.equal(requestFiltersActive(parseRequestListQuery({ status: "new" })), false);
});
