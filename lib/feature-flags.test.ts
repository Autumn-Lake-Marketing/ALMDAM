import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_GATES,
  checklistRequiredOnApprove,
  coreAssetsEnabled,
  featureFlagsFromSettings,
  flagsAfterFormSubmit,
  ocrPhiEnabled,
  photoReleasesEnabled,
  publicUploadLinksEnabled,
  readBooleanSetting,
  readStringSetting,
  shareLinkLoginEnabled,
  shareLinkPasswordEnabled,
  accessRequestsEnabled,
  asanaRequestTasksEnabled,
  rejectedAutoDeleteEnabled,
  assetRequestsEnabled,
  publicRequestLinksEnabled,
  similarAssetsEnabled,
  smartSearchEnabled,
  staffNavHrefEnabled,
  type FeatureFlags,
} from "./feature-flags";
import { parseExpiryBypassRole } from "./asset-expiry-rules";

function flags(partial: Partial<FeatureFlags>): FeatureFlags {
  return { ...DEFAULT_FEATURE_FLAGS, ...partial };
}

test("feature flag defaults are on", () => {
  assert.equal(DEFAULT_FEATURE_FLAGS.share_link_password_enabled, true);
  assert.equal(DEFAULT_FEATURE_FLAGS.share_link_login_enabled, true);
  assert.equal(shareLinkPasswordEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(shareLinkLoginEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(DEFAULT_FEATURE_FLAGS.photo_releases_enabled, true);
  assert.equal(DEFAULT_FEATURE_FLAGS.photo_releases_require_checklist_on_approve, true);
  assert.equal(DEFAULT_FEATURE_FLAGS.core_assets_enabled, true);
  assert.equal(photoReleasesEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(coreAssetsEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(checklistRequiredOnApprove(DEFAULT_FEATURE_FLAGS), true);
});

test("master off means the checklist is not required", () => {
  const off = flags({
    photo_releases_enabled: false,
    photo_releases_require_checklist_on_approve: true,
  });
  assert.equal(photoReleasesEnabled(off), false);
  assert.equal(checklistRequiredOnApprove(off), false);
});

test("sub-toggle off with master on means the checklist is not required", () => {
  const off = flags({
    photo_releases_enabled: true,
    photo_releases_require_checklist_on_approve: false,
  });
  assert.equal(photoReleasesEnabled(off), true);
  assert.equal(checklistRequiredOnApprove(off), false);
});

test("nav hides Core and Releases, including child paths, when the module is off", () => {
  const off = flags({ photo_releases_enabled: false, core_assets_enabled: false });
  assert.equal(staffNavHrefEnabled("/releases", off), false);
  assert.equal(staffNavHrefEnabled("/releases/expiring", off), false);
  assert.equal(staffNavHrefEnabled("/branding", off), false);
  assert.equal(staffNavHrefEnabled("/branding/new", off), false);
  assert.equal(staffNavHrefEnabled("/", off), true);
  assert.equal(staffNavHrefEnabled("/collections", off), true);
  assert.equal(staffNavHrefEnabled("/libraries", off), true);
  assert.equal(staffNavHrefEnabled("/links", off), true);
  assert.equal(staffNavHrefEnabled("/releases", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(staffNavHrefEnabled("/branding?section=corporate", DEFAULT_FEATURE_FLAGS), true);
});

test("nav hides upload-link management when public upload links are off", () => {
  const off = flags({ public_upload_links_enabled: false });
  assert.equal(publicUploadLinksEnabled(off), false);
  assert.equal(staffNavHrefEnabled("/links", off), false);
  assert.equal(staffNavHrefEnabled("/links/new", off), false);
  assert.equal(staffNavHrefEnabled("/admin/links", off), false);
  assert.equal(staffNavHrefEnabled("/admin/links/new", off), false);
  assert.equal(staffNavHrefEnabled("/admin", off), true);
  assert.equal(staffNavHrefEnabled("/upload", off), true);
  assert.equal(staffNavHrefEnabled("/links", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(staffNavHrefEnabled("/admin/links", DEFAULT_FEATURE_FLAGS), true);
});

test("nav hides notifications when the module is off", () => {
  const off = flags({ notifications_enabled: false });
  assert.equal(staffNavHrefEnabled("/notifications", off), false);
  assert.equal(staffNavHrefEnabled("/notifications", DEFAULT_FEATURE_FLAGS), true);
});

test("nav hides Analytics when the module is off", () => {
  const off = flags({ analytics_enabled: false });
  assert.equal(staffNavHrefEnabled("/analytics", off), false);
  assert.equal(staffNavHrefEnabled("/analytics/export", off), false);
  assert.equal(staffNavHrefEnabled("/analytics", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(staffNavHrefEnabled("/", off), true);
});

test("nav hides Embeds when embed links are off", () => {
  const off = flags({ embed_links_enabled: false });
  assert.equal(staffNavHrefEnabled("/embeds", off), false);
  assert.equal(staffNavHrefEnabled("/embeds", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(staffNavHrefEnabled("/", off), true);
});

test("nav hides Activity when the activity log is off", () => {
  const off = flags({ activity_log_enabled: false });
  assert.equal(staffNavHrefEnabled("/activity", off), false);
  assert.equal(staffNavHrefEnabled("/activity", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(staffNavHrefEnabled("/", off), true);
});

test("nav hides Requests when asset requests are off", () => {
  const off = flags({ asset_requests_enabled: false });
  assert.equal(staffNavHrefEnabled("/requests", off), false);
  assert.equal(staffNavHrefEnabled("/requests/links", off), false);
  assert.equal(staffNavHrefEnabled("/requests", DEFAULT_FEATURE_FLAGS), true);
  assert.equal(assetRequestsEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(publicRequestLinksEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(accessRequestsEnabled(DEFAULT_FEATURE_FLAGS), true);
  assert.equal(DEFAULT_FEATURE_FLAGS.asana_request_tasks_enabled, false);
  assert.equal(asanaRequestTasksEnabled(DEFAULT_FEATURE_FLAGS), false);
  assert.equal(featureFlagsFromSettings([]).asana_request_tasks_enabled, false);
  assert.equal(DEFAULT_FEATURE_FLAGS.rejected_auto_delete_enabled, false);
  assert.equal(rejectedAutoDeleteEnabled(DEFAULT_FEATURE_FLAGS), false);
  assert.equal(
    featureFlagsFromSettings([{ key: "rejected_auto_delete_enabled", value: true }]).rejected_auto_delete_enabled,
    true,
  );
});

test("each newer flag defaults on and closes its gate when off", () => {
  for (const gate of FEATURE_GATES) {
    assert.equal(DEFAULT_FEATURE_FLAGS[gate.key], true, gate.key);
    assert.equal(gate.allow(DEFAULT_FEATURE_FLAGS), true, gate.key);
    assert.equal(gate.allow(flags({ [gate.key]: false })), false, gate.key);
  }
});

test("boolean settings accept jsonb booleans and jsonb strings", () => {
  assert.equal(readBooleanSetting(true, false), true);
  assert.equal(readBooleanSetting(false, true), false);
  assert.equal(readBooleanSetting("false", true), false);
  assert.equal(readBooleanSetting("true", false), true);
  assert.equal(readBooleanSetting('"false"', true), false);
  assert.equal(readBooleanSetting("approver", true), true);
  assert.equal(readStringSetting("approver"), "approver");
  assert.equal(readStringSetting('"admin"'), "admin");
  assert.equal(readStringSetting(true), null);
  assert.equal(readStringSetting('"approver"'), "approver");
  assert.equal(parseExpiryBypassRole(readStringSetting('"admin"')), "admin");
  assert.equal(parseExpiryBypassRole(readStringSetting("viewer")), "viewer");
  assert.equal(parseExpiryBypassRole(readStringSetting(true)), "approver");
  const parsed = featureFlagsFromSettings([
    { key: "analytics_enabled", value: "false" },
    { key: "embed_links_enabled", value: false },
    // Removed switches (Oct 25, 2026) may still have rows; they are ignored like any unknown key.
    { key: "saved_searches_enabled", value: false },
    { key: "recent_searches_enabled", value: false },
    { key: "asset_expiry_bypass_role", value: '"approver"' },
    { key: "not_a_flag", value: false },
  ]);
  assert.equal(parsed.analytics_enabled, false);
  assert.equal(parsed.embed_links_enabled, false);
  assert.equal("saved_searches_enabled" in parsed, false);
  assert.equal("recent_searches_enabled" in parsed, false);
  assert.equal(parsed.photo_releases_enabled, true);
});

test("a feature-toggle save writes only keys that were on the form", () => {
  const current = flags({
    smart_search_enabled: true,
    ocr_phi_enabled: true,
    similar_assets_enabled: true,
    ai_tagging_enabled: true,
  });
  const { flags: next, keys } = flagsAfterFormSubmit(
    current,
    ["smart_search_enabled", "ocr_phi_enabled", "similar_assets_enabled"],
    new Set(["ocr_phi_enabled"]),
  );
  assert.deepEqual(keys, ["smart_search_enabled", "ocr_phi_enabled", "similar_assets_enabled"]);
  assert.equal(next.smart_search_enabled, false);
  assert.equal(next.ocr_phi_enabled, true);
  assert.equal(next.similar_assets_enabled, false);
  assert.equal(next.ai_tagging_enabled, true);
  assert.equal(smartSearchEnabled(next), false);
  assert.equal(ocrPhiEnabled(next), true);
  assert.equal(similarAssetsEnabled(next), false);
  const untouched = flagsAfterFormSubmit(current, ["not_a_flag"], new Set());
  assert.deepEqual(untouched.keys, []);
  assert.equal(untouched.flags.smart_search_enabled, true);
});

test("master on and sub-toggle on means the checklist is required", () => {
  assert.equal(
    checklistRequiredOnApprove(
      flags({
        photo_releases_enabled: true,
        photo_releases_require_checklist_on_approve: true,
      }),
    ),
    true,
  );
});
