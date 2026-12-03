import assert from "node:assert/strict";
import test from "node:test";
import { activityActionLabel, activityItem, activityKind, formatHistoryStart, plainSettingSummary } from "./activity-labels";

test("activity names are plain and settings use the display label", () => {
  assert.equal(activityActionLabel("request.fulfil"), "Fulfilled a request");
  assert.equal(activityActionLabel("share_link.opened"), "Shared link opened");
  assert.equal(activityActionLabel("notification.sent"), "Alert sent");
  assert.equal(
    plainSettingSummary("Feature toggle updated by a@b (core_assets_enabled on → off)"),
    "Changed setting: Branding (on → off)",
  );
  assert.equal(
    activityActionLabel(
      "setting.feature_toggle",
      "Changed setting: Who can still use expired files (approver → admin)",
    ),
    "Changed setting: Who can still use expired files (approver → admin)",
  );
  assert.equal(activityKind("request.fulfil"), "requests");
  assert.equal(activityKind("share_link.opened"), "sharing");
  assert.equal(activityKind("notification.sent"), "alerts");
  assert.equal(activityKind("user.role_change"), "people");
  assert.equal(activityKind("asset.approve"), "files");
  assert.equal(activityKind("setting.feature_toggle"), "settings");
  assert.equal(activityActionLabel("user.sign_in"), "Signed in");
  assert.equal(activityActionLabel("core.download"), "Downloaded a Branding kit");
  assert.equal(activityActionLabel("download.file", "Downloaded Picnic (Web large)"), "Downloaded Picnic (Web large)");
  assert.equal(
    activityActionLabel(
      "share_link.restricted_grant",
      "Shared a restricted file with ada@autumnhc.net for an access request",
    ),
    "Shared a restricted file with ada@autumnhc.net for an access request",
  );
  assert.equal(activityKind("share_link.restricted_grant"), "sharing");
  assert.equal(activityActionLabel("search.query", "Searched for “garden”"), "Searched for “garden”");
  assert.equal(activityKind("download.file"), "downloads");
  assert.equal(activityKind("search.query"), "searches");
  assert.equal(activityKind("core.create"), "files");
});

test("the item link follows what the event is about", () => {
  assert.deepEqual(
    activityItem({ entity_type: "request", entity_id: "11111111-1111-1111-1111-111111111111", asset_id: null }),
    { href: "/requests/11111111-1111-1111-1111-111111111111", label: "Request" },
  );
  assert.deepEqual(
    activityItem({ entity_type: "asset", entity_id: null, asset_id: "22222222-2222-2222-2222-222222222222" }),
    { href: "/assets/22222222-2222-2222-2222-222222222222", label: "File" },
  );
  assert.equal(activityItem({ entity_type: "share_link", entity_id: "x", asset_id: null })?.label, "Share link");
  assert.equal(activityItem({ entity_type: "user", entity_id: "x", asset_id: null })?.href, "/settings/users");
  assert.equal(activityItem({ entity_type: "core_kit", entity_id: "abc", asset_id: null })?.href, "/branding/abc");
  assert.equal(formatHistoryStart("2026-10-07T12:00:00.000Z"), "Oct 7, 2026");
});

test("AI rows: own kind, summary shown, item links to the file or the connection's history", () => {
  assert.equal(activityKind("ai.tool_call"), "ai");
  assert.equal(activityKind("ai.connect"), "ai");
  assert.equal(activityKind("setting.ai_limit"), "settings");
  assert.equal(
    activityActionLabel("ai.tool_call", "AI app “Claude” searched the library for ada@autumnhc.net"),
    "AI app “Claude” searched the library for ada@autumnhc.net",
  );
  assert.equal(activityActionLabel("ai.tool_call", ""), "An AI app used ALMDAM");
  assert.deepEqual(activityItem({ entity_type: "ai_connection", entity_id: "c1", asset_id: null }), {
    href: "/activity?connection=c1",
    label: "AI connection",
  });
  assert.equal(activityItem({ entity_type: "ai_connection", entity_id: "c1", asset_id: "a1" })?.href, "/assets/a1");
});
