import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from "./feature-flags";
import { pickSubmittedFlags } from "./settings-save";
import { SETTINGS, type SettingsSectionId } from "./settings-registry";

function flags(partial: Partial<FeatureFlags> = {}): FeatureFlags {
  return { ...DEFAULT_FEATURE_FLAGS, ...partial };
}

function sectionFlagIds(section: SettingsSectionId): string[] {
  return SETTINGS.filter((entry) => entry.section === section && entry.kind === "flag").map((entry) => entry.id);
}

test("pickSubmittedFlags changes only listed keys and refuses a missing list", () => {
  const before = flags({
    bulk_actions_enabled: true,
    bulk_undo_enabled: true,
    share_links_enabled: true,
    photo_releases_enabled: true,
    ai_tagging_enabled: true,
    asset_requests_enabled: true,
    smart_search_enabled: true,
    ocr_phi_enabled: true,
  });
  const cases: {
    name: string;
    form: { section: string | null; keys: readonly string[] | null; values: Record<string, string> };
    expectOk: boolean;
    changed?: string[];
    stayed?: string[];
  }[] = [
    {
      name: "missing keys",
      form: { section: "library", keys: null, values: {} },
      expectOk: false,
    },
    {
      name: "empty keys",
      form: { section: "library", keys: [], values: {} },
      expectOk: false,
    },
    {
      name: "unknown keys only",
      form: { section: "library", keys: ["not_a_flag", "share_links_enabled"], values: { share_links_enabled: "" } },
      expectOk: false,
    },
    {
      name: "unknown key ignored",
      form: {
        section: "library",
        keys: ["bulk_actions_enabled", "not_a_flag"],
        values: { bulk_actions_enabled: "" },
      },
      expectOk: true,
      changed: ["bulk_actions_enabled"],
      stayed: ["bulk_undo_enabled", "share_links_enabled"],
    },
    {
      name: "disabled child keeps its posted value",
      form: {
        section: "library",
        keys: ["bulk_actions_enabled", "bulk_undo_enabled"],
        values: { bulk_actions_enabled: "", bulk_undo_enabled: "on" },
      },
      expectOk: true,
      changed: ["bulk_actions_enabled"],
      stayed: ["bulk_undo_enabled"],
    },
  ];

  for (const item of cases) {
    const result = pickSubmittedFlags(item.form, before);
    assert.equal(result.ok, item.expectOk, item.name);
    if (!result.ok || !item.expectOk) continue;
    assert.deepEqual(result.changed, item.changed, item.name);
    for (const key of item.stayed ?? []) {
      assert.equal(result.next[key as keyof FeatureFlags], before[key as keyof FeatureFlags], `${item.name} ${key}`);
    }
  }
});

test("saving the library section leaves sharing, compliance, ai, and requests flags unchanged", () => {
  const before = flags();
  const keys = sectionFlagIds("library");
  const values = Object.fromEntries(keys.map((key) => [key, before[key as keyof FeatureFlags] ? "on" : ""]));
  values.bulk_actions_enabled = "";
  const result = pickSubmittedFlags({ section: "library", keys, values }, before);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.next.bulk_actions_enabled, false);
  assert.deepEqual(result.changed, ["bulk_actions_enabled"]);
  for (const section of ["sharing", "compliance", "ai", "requests"] as const) {
    for (const key of sectionFlagIds(section)) {
      assert.equal(result.next[key as keyof FeatureFlags], before[key as keyof FeatureFlags], key);
    }
  }
  for (const key of Object.keys(before) as (keyof FeatureFlags)[]) {
    if (key === "bulk_actions_enabled") continue;
    assert.equal(result.next[key], before[key], key);
  }
});
