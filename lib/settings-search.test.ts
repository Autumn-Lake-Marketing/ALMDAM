import assert from "node:assert/strict";
import test from "node:test";
import { searchSettings, settingsSearchRank } from "./settings-search";
import { SETTINGS, type SettingEntry } from "./settings-registry";

function entry(partial: Pick<SettingEntry, "id" | "label"> & Partial<SettingEntry>): SettingEntry {
  return {
    kind: "flag",
    section: "general",
    description: "no",
    minRole: "admin",
    ...partial,
  };
}

const RANKED: SettingEntry[] = [
  entry({ id: "zebra_token", label: "Unrelated", description: "no" }),
  entry({ id: "desc-hit", label: "Plain", description: "mentions zebra once" }),
  entry({ id: "keyword-hit", label: "Other", description: "no", keywords: ["zebra"] }),
  entry({ id: "contains", label: "Has zebra inside", description: "no" }),
  entry({ id: "starts", label: "Zebra tools", description: "no" }),
];

test("search ranking, multi-word, synonyms, blank query, and role", () => {
  assert.deepEqual(searchSettings("", SETTINGS, "admin"), []);
  assert.deepEqual(searchSettings("   ", SETTINGS, "admin"), []);

  const ranked = searchSettings("zebra", RANKED, "admin").map((item) => item.id);
  assert.deepEqual(ranked, ["starts", "contains", "keyword-hit", "desc-hit", "zebra_token"]);
  assert.equal(settingsSearchRank(RANKED[4]!, "zebra"), 0);
  assert.equal(settingsSearchRank(RANKED[3]!, "zebra"), 1);

  assert.deepEqual(searchSettings("zebra missingword", RANKED, "admin"), []);
  const both = searchSettings("zebra inside", RANKED, "admin");
  assert.equal(both[0]?.id, "contains");

  const slack = searchSettings("slack", SETTINGS, "admin");
  assert.equal(slack[0]?.id, "slack-status");
  assert.ok(slack.some((item) => item.id === "slack_notifications_enabled"));
  assert.equal(
    slack.filter((item) => item.id === "slack_notifications_enabled" || item.id === "slack-status").length,
    2,
  );
  const synonym = searchSettings("sso", SETTINGS, "admin");
  assert.ok(synonym.some((item) => item.id === "allowed-domains"));
  const phi = searchSettings("hipaa", SETTINGS, "admin");
  assert.ok(phi.some((item) => item.id === "ocr_phi_enabled"));

  assert.deepEqual(searchSettings("slack", SETTINGS, "viewer"), []);
  assert.deepEqual(searchSettings("slack", SETTINGS, "approver"), []);
  const viewerOnly = entry({ id: "domains", label: "Domains", minRole: "viewer", keywords: ["sso"] });
  const adminOnly = entry({ id: "secret", label: "Slack admin", minRole: "admin" });
  assert.deepEqual(
    searchSettings("slack", [viewerOnly, adminOnly], "viewer").map((item) => item.id),
    [],
  );
  assert.deepEqual(
    searchSettings("domains", [viewerOnly, adminOnly], "viewer").map((item) => item.id),
    ["domains"],
  );
});
