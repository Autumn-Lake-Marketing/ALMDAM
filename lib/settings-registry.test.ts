import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FEATURE_FLAGS, FEATURE_FLAG_KEYS, isFeatureFlagKey } from "./feature-flags";
import {
  SETTINGS,
  SETTINGS_SECTIONS,
  isSectionControl,
  legacySettingsTarget,
  sectionEntries,
  settingHref,
  type SettingEntry,
} from "./settings-registry";

const OLD_ANCHORS = [
  ["#feature-toggles", "/settings/general#all-features"],
  ["#settings-features", "/settings/general#all-features"],
  ["#download-presets", "/settings/library#download-presets"],
  ["#settings-presets", "/settings/library#download-presets"],
  ["#settings-users", "/settings/users#users"],
  ["#settings-domains", "/settings/users#allowed-domains"],
  ["#settings-invites", "/settings/users#invites"],
  ["#ai-search", "/settings/ai#ai-search"],
  ["#settings-ai", "/settings/ai#ai-search"],
] as const;

test("every feature flag has one registry entry and the real default", () => {
  for (const key of FEATURE_FLAG_KEYS) {
    const matches = SETTINGS.filter((entry) => entry.id === key);
    assert.equal(matches.length, 1, key);
    assert.equal(matches[0]?.kind, "flag", key);
    assert.equal(matches[0]?.defaultValue, DEFAULT_FEATURE_FLAGS[key], key);
    assert.equal(matches[0]?.minRole, "admin", key);
  }
  for (const entry of SETTINGS) {
    if (entry.kind !== "flag") continue;
    assert.equal(isFeatureFlagKey(entry.id), true, entry.id);
    assert.equal(entry.defaultValue, DEFAULT_FEATURE_FLAGS[entry.id as keyof typeof DEFAULT_FEATURE_FLAGS]);
  }
});

test("setting ids are unique and parents stay in-section without cycles", () => {
  const ids = SETTINGS.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  const sectionIds = new Set(SETTINGS_SECTIONS.map((section) => section.id));
  for (const entry of SETTINGS) {
    assert.equal(sectionIds.has(entry.section), true, entry.id);
    assert.equal(entry.description.includes("\n"), false, entry.id);
    assert.ok(entry.description.length > 0 && entry.description.length <= 160, `${entry.id} ${entry.description.length}`);
    if (!entry.parent) continue;
    const parent = SETTINGS.find((item) => item.id === entry.parent);
    assert.ok(parent, entry.id);
    assert.equal(parent?.section, entry.section, entry.id);
    const seen = new Set<string>([entry.id]);
    let cursor: SettingEntry | undefined = parent;
    while (cursor?.parent) {
      assert.equal(seen.has(cursor.parent), false, entry.id);
      seen.add(cursor.parent);
      cursor = SETTINGS.find((item) => item.id === cursor?.parent);
    }
  }
});

test("section entries list parents and then their children", () => {
  const library = sectionEntries("library", "admin");
  const bulk = library.findIndex((entry) => entry.id === "bulk_actions_enabled");
  assert.equal(library[bulk + 1]?.id, "bulk_undo_enabled");
  const presets = library.findIndex((entry) => entry.id === "download_presets_admin_enabled");
  assert.equal(library[presets + 1]?.id, "download-presets");
  assert.deepEqual(sectionEntries("library", "viewer"), []);
  assert.equal(isSectionControl(SETTINGS.find((entry) => entry.id === "ai_require_zdr")!), false);
  assert.equal(isSectionControl(SETTINGS.find((entry) => entry.id === "asset_expiry_bypass_role")!), true);
});

test("legacy anchors and setting links", () => {
  for (const [hash, target] of OLD_ANCHORS) {
    assert.equal(legacySettingsTarget(hash), target, hash);
  }
  assert.equal(legacySettingsTarget("#setting-core_assets_enabled"), "/settings/library#setting-core_assets_enabled");
  assert.equal(settingHref("slack_notifications_enabled"), "/settings/notifications#setting-slack_notifications_enabled");
  assert.equal(settingHref("embed_links_enabled"), "/settings/sharing#setting-embed_links_enabled");
  assert.equal(legacySettingsTarget(""), null);
  assert.equal(legacySettingsTarget("#setting-not-a-setting"), null);
  assert.equal(legacySettingsTarget("#nope"), null);
});
