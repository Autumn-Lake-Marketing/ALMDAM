import assert from "node:assert/strict";
import test from "node:test";
import {
  ACCESS_REQUEST_TITLE,
  accessRestrictionLifted,
  addUtcDays,
  assetNeedsAccessRequest,
  assetVisibleForAccessRequest,
  consentBanner,
  deliverableKindLabel,
  dueTone,
  exampleAttachmentError,
  exampleDownloadName,
  honeypotTripped,
  legacyDeliverableKinds,
  parseAccessRequestBody,
  fileAccessPrompt,
  fileRestrictionActions,
  parseFulfilBody,
  restrictedAccessShareSummary,
  parsePublicRequestBody,
  parseRequestLinkBody,
  parseRequestListQuery,
  parseRequestPatch,
  parseStaffRequestBody,
  publicSubmitResponse,
  requestCollectionName,
  requestDeliveryLabel,
  requestLinkOpen,
  requestLinkStatus,
  submissionAllowed,
  toPublicRequestStatus,
} from "./asset-request-rules";

const ID = "3f2a9c1e-1111-4111-8111-111111111111";
const OTHER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("due tone colors open requests and leaves closed ones neutral", () => {
  const today = "2026-10-06";
  const cases: [string | null, "new" | "in_progress" | "fulfilled" | "declined", string][] = [
    [null, "new", "none"],
    ["2026-10-05", "new", "overdue"],
    ["2026-10-06", "in_progress", "soon"],
    ["2026-10-09", "new", "soon"],
    ["2026-10-10", "new", "later"],
    ["2026-10-01", "fulfilled", "none"],
    ["2026-10-01", "declined", "none"],
  ];
  for (const [due, status, tone] of cases) {
    assert.equal(dueTone(due, status, today), tone, `${due} ${status}`);
  }
  assert.equal(addUtcDays("2026-10-06", 3), "2026-10-09");
});

test("access requests are for restricted or expired assets a viewer can see", () => {
  assert.equal(assetNeedsAccessRequest({ status: "approved" }), false);
  assert.equal(assetNeedsAccessRequest({ status: "restricted", restriction_reason: "manual" }), true);
  assert.equal(assetNeedsAccessRequest({ status: "approved", expired_at: "2026-10-01" }), true);
  assert.equal(assetNeedsAccessRequest({ status: "approved", restriction_reason: "asset_expired" }), true);
  assert.equal(assetVisibleForAccessRequest("restricted", false), true);
  assert.equal(assetVisibleForAccessRequest("approved", false), true);
  assert.equal(assetVisibleForAccessRequest("pending", false), false);
  assert.equal(assetVisibleForAccessRequest("archived", false), false);
  assert.equal(assetVisibleForAccessRequest("pending", true), true);
  assert.equal(consentBanner({ releasesOn: true, residents: "yes", status: "new" }), true);
  assert.equal(consentBanner({ releasesOn: false, residents: "yes", status: "new" }), false);
  assert.equal(consentBanner({ releasesOn: true, residents: "unsure", status: "new" }), false);
  assert.equal(consentBanner({ releasesOn: true, residents: "no", status: "new" }), false);
  assert.equal(consentBanner({ releasesOn: true, residents: "yes", status: "fulfilled" }), false);
  assert.equal(consentBanner({ releasesOn: true, residents: "yes", status: "declined" }), false);
});

test("public status payload keeps title, status, due, decline reason, and share path", () => {
  const view = toPublicRequestStatus({
    title: "Oakwood flyer",
    status: "fulfilled",
    due_on: "2026-10-20",
    decline_reason: "no",
    share_token: "abcDEF12_token",
    facility_name: "Oakwood",
    target_asset_id: ID,
    details: "resident Jane",
    requester_name: "Pat",
    deliverable_kind: "logo",
    example_object_path: "requests/secret/file.pdf",
    example_filename: "jane-resident.pdf",
  } as Parameters<typeof toPublicRequestStatus>[0]);
  assert.deepEqual(view, {
    title: "Oakwood flyer",
    status: "fulfilled",
    due_on: "2026-10-20",
    decline_reason: null,
    share_url: "/s/abcDEF12_token",
    restriction_lifted: false,
  });
  assert.equal(JSON.stringify(view).includes(ID), false);
  assert.equal(JSON.stringify(view).includes("Jane"), false);
  assert.equal(JSON.stringify(view).includes("example"), false);
  assert.equal(JSON.stringify(view).includes("requests/secret"), false);
  assert.equal(JSON.stringify(view).includes("Oakwood flyer"), true);

  const declined = toPublicRequestStatus({
    title: "Banner",
    status: "declined",
    due_on: null,
    decline_reason: "No file on hand",
    share_token: "abcDEF12_token",
  });
  assert.equal(declined?.decline_reason, "No file on hand");
  assert.equal(declined?.share_url, null);
  assert.equal(toPublicRequestStatus({ title: " ", status: "new", due_on: null }), null);
});

test("public submit response is only the status path", () => {
  const ok = publicSubmitResponse("abcDEF12_token");
  assert.deepEqual(ok, { ok: true, statusPath: "/r/status/abcDEF12_token" });
  assert.equal("id" in ok, false);
  assert.deepEqual(publicSubmitResponse("../etc"), { error: "Could not create a status link." });
});

test("honeypot and hourly submit cap", () => {
  assert.equal(honeypotTripped(""), false);
  assert.equal(honeypotTripped("   "), false);
  assert.equal(honeypotTripped("http://spam"), true);
  assert.equal(submissionAllowed(0), true);
  assert.equal(submissionAllowed(9), true);
  assert.equal(submissionAllowed(10), false);
  const parsed = parsePublicRequestBody({ title: "Flyer", company_website: "spam" });
  assert.deepEqual(parsed, { honeypot: true });
});

test("public body ignores library fields and keeps the requester's own answers", () => {
  const parsed = parsePublicRequestBody({
    title: "  Fall open house  ",
    details: "Need a flyer",
    due_on: "2026-10-20",
    identifiable_residents: "yes",
    intended_uses: ["social", "social", "print"],
    requester_name: "Pat",
    requester_email: "Pat@Example.com",
    deliverable_kind: "logo",
    facility_id: ID,
    assetIds: [ID],
    example_object_path: "requests/secret/file.pdf",
  });
  assert.deepEqual(parsed, {
    input: {
      title: "Fall open house",
      details: "Need a flyer",
      due_on: "2026-10-20",
      identifiable_residents: "yes",
      intended_uses: ["social", "print"],
      requester_name: "Pat",
      requester_email: "pat@example.com",
      deliverable_kinds: ["logo"],
    },
  });
  assert.equal("error" in parsePublicRequestBody({ title: "Flyer" }), true);
  assert.equal("facility_id" in (parsed as { input: object }).input, false);
});

test("staff and access bodies", () => {
  const staff = parseStaffRequestBody({
    title: "Flyer",
    facility_id: ID,
    identifiable_residents: "no",
    intended_uses: "internal,print",
    deliverable_kind: "logo",
  });
  assert.equal("input" in staff && staff.input.facility_id, ID);
  const access = parseAccessRequestBody({ target_asset_id: ID, reason: "Need the original", title: "jane.jpg" });
  assert.deepEqual(
    "input" in access ? { title: access.input.title, details: access.input.details } : access,
    { title: ACCESS_REQUEST_TITLE, details: "Need the original" },
  );
  assert.deepEqual(parseAccessRequestBody({ target_asset_id: ID }), { error: "A reason is required." });
  assert.equal("error" in parseStaffRequestBody({ title: "  " }), true);
});

test("request link is open or password, and expiry closes it", () => {
  const open = parseRequestLinkBody({ name: "Oakwood desk", access_mode: "open" });
  assert.equal("input" in open && open.input.password, null);
  assert.equal("error" in parseRequestLinkBody({ name: "Desk", access_mode: "password", password: "short" }), true);
  const locked = parseRequestLinkBody({ name: "Desk", access_mode: "password", password: "long-enough" });
  assert.equal("input" in locked && locked.input.access_mode, "password");
  const now = Date.parse("2026-10-06T12:00:00Z");
  assert.equal(requestLinkOpen({ active: true, expires_at: null }, now), true);
  assert.equal(requestLinkOpen({ active: false, expires_at: null }, now), false);
  assert.equal(requestLinkOpen({ active: true, expires_at: "2026-10-06T12:00:00Z" }, now), false);
  assert.equal(requestLinkStatus({ active: false, expires_at: null }, now), "revoked");
  assert.equal(requestLinkStatus({ active: true, expires_at: "2026-10-01T00:00:00Z" }, now), "expired");
});

test("patch requires a decline reason and cannot mark fulfilled", () => {
  assert.equal("error" in parseRequestPatch({ status: "fulfilled" }), true);
  assert.equal("error" in parseRequestPatch({ status: "declined" }), true);
  const declined = parseRequestPatch({ status: "declined", decline_reason: "No match" });
  assert.equal("patch" in declined && declined.patch.decline_reason, "No match");
  const assigned = parseRequestPatch({ assignee_email: "A@Example.com", status: "in_progress" });
  assert.equal("patch" in assigned && assigned.patch.assignee_email, "a@example.com");
});

test("fulfil is assets, a collection, a private link, or lifting the restriction", () => {
  assert.equal("error" in parseFulfilBody({ access: true }), true);
  const link = parseFulfilBody({ access: "link", share: { viewer_access: "login" } });
  assert.equal("choice" in link && link.choice.kind === "access" && link.choice.mode === "link", true);
  if ("choice" in link && link.choice.kind === "access" && link.choice.mode === "link") {
    assert.equal(link.choice.share.viewer_access, "login");
  }
  const lift = parseFulfilBody({ access: "lift" });
  assert.deepEqual(lift, { choice: { kind: "access", mode: "lift" } });
  const assets = parseFulfilBody({ assetIds: [ID, ID], share: { viewer_access: "link" } });
  assert.equal("choice" in assets && assets.choice.kind === "assets" && assets.choice.assetIds.length, 1);
  const collection = parseFulfilBody({ collectionId: OTHER, share: { viewer_access: "password" } });
  assert.equal("choice" in collection && collection.choice.kind, "collection");
  assert.equal("error" in parseFulfilBody({ assetIds: [ID], collectionId: OTHER }), true);
  assert.equal("error" in parseFulfilBody({}), true);
});

test("access fulfil outcomes and who can ask for a file", () => {
  assert.equal(
    restrictedAccessShareSummary(" Ada@Autumnhc.net "),
    "Shared a restricted file with Ada@Autumnhc.net for an access request",
  );
  assert.equal(restrictedAccessShareSummary("  "), "Shared a restricted file with the requester for an access request");
  assert.equal(
    accessRestrictionLifted({
      requestType: "access",
      status: "fulfilled",
      shareToken: null,
      assetStatus: "approved",
    }),
    true,
  );
  assert.equal(
    accessRestrictionLifted({
      requestType: "access",
      status: "fulfilled",
      shareToken: null,
      assetStatus: "restricted",
    }),
    false,
  );
  assert.equal(
    accessRestrictionLifted({
      requestType: "access",
      status: "fulfilled",
      shareToken: "abcDEF12_token",
      assetStatus: "approved",
    }),
    false,
  );
  assert.equal(fileAccessPrompt({ approver: true, guest: false, enabled: true, needsAccess: true, pending: false }), "hidden");
  assert.equal(fileAccessPrompt({ approver: false, guest: true, enabled: true, needsAccess: true, pending: false }), "hidden");
  assert.equal(fileAccessPrompt({ approver: false, guest: false, enabled: true, needsAccess: true, pending: false }), "request");
  assert.equal(fileAccessPrompt({ approver: false, guest: false, enabled: true, needsAccess: true, pending: true }), "requested");
  assert.equal(fileAccessPrompt({ approver: false, guest: false, enabled: false, needsAccess: true, pending: false }), "hidden");
  assert.deepEqual(fileRestrictionActions(true, "approved"), { restrict: true, lift: false });
  assert.deepEqual(fileRestrictionActions(true, "restricted"), { restrict: false, lift: true });
  assert.deepEqual(fileRestrictionActions(false, "restricted"), { restrict: false, lift: false });
  const lifted = toPublicRequestStatus({
    title: "Access",
    status: "fulfilled",
    due_on: null,
    request_type: "access",
    asset_status: "approved",
  });
  assert.equal(lifted?.restriction_lifted, true);
  assert.equal(lifted?.share_url, null);
});

test("collection name is the request title", () => {
  assert.equal(requestCollectionName(ID, "Fall flyer"), "Fall flyer");
  assert.equal(requestCollectionName(ID, "line\nbreak").includes("\n"), false);
});

test("delivered files show as Delivered and a closed access request stays Fulfilled", () => {
  assert.deepEqual(requestDeliveryLabel({ status: "fulfilled", shareToken: "abcDEF12_token", shareActive: true }), {
    label: "Delivered",
    filesHref: "/s/abcDEF12_token",
    turnedOff: false,
  });
  assert.deepEqual(requestDeliveryLabel({ status: "fulfilled", shareToken: "abcDEF12_token", shareActive: false }), {
    label: "Delivered",
    filesHref: null,
    turnedOff: true,
  });
  assert.deepEqual(requestDeliveryLabel({ status: "fulfilled", shareToken: null }), {
    label: "Fulfilled",
    filesHref: null,
    turnedOff: false,
  });
  assert.equal(requestDeliveryLabel({ status: "new" }).label, "New");
  assert.equal(requestDeliveryLabel({ status: "in_progress" }).label, "In progress");
});

test("deliverable type and example file rules", () => {
  assert.equal(deliverableKindLabel("logo"), "Logo");
  assert.equal(deliverableKindLabel("design"), "Design / graphic");
  assert.deepEqual(legacyDeliverableKinds("flyer"), ["design"]);
  assert.deepEqual(legacyDeliverableKinds("social_graphic"), ["design"]);
  assert.equal(deliverableKindLabel("nope"), null);
  assert.equal(exampleAttachmentError({ size: 0, sniffed: null }), null);
  assert.equal(exampleAttachmentError({ size: 10, sniffed: { mime: "image/png", ext: "png" } }), null);
  assert.equal(
    exampleAttachmentError({ size: 10, sniffed: null }),
    "Example must be a JPEG, PNG, WebP, or PDF.",
  );
  assert.equal(
    exampleAttachmentError({ size: 8 * 1024 * 1024 + 1, sniffed: { mime: "image/png", ext: "png" } }),
    "Example file must be 8 MB or smaller.",
  );
  assert.equal(exampleDownloadName("Fall flyer (final).pdf", "pdf"), "Fall-flyer-final.pdf");
  assert.equal(exampleDownloadName(null, "png"), "example.png");
});

test("list filters drop unknown values", () => {
  assert.deepEqual(
    parseRequestListQuery({ status: "new", facility: ID, due: "soon", type: "access", source: "nope" }),
    { status: "new", facilityId: ID, due: "soon", type: "access", source: "" },
  );
});
