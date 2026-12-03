import assert from "node:assert/strict";
import test from "node:test";
import { AI_TOOL_WORDS, aiToolSummary, trimToolArgs } from "./ai-audit";
import { ADMIN_TOOL_NAMES, CONTRIBUTE_TOOL_NAMES, REVIEW_TOOL_NAMES } from "./mcp-tool-rules";

test("AI activity summaries are plain and name the app, the person, and any refusal", () => {
  const cases: { input: Parameters<typeof aiToolSummary>[0]; want: string }[] = [
    {
      input: { appName: "Claude", tool: "search_library", email: "ada@autumnhc.net", outcome: "ok" },
      want: "AI app “Claude” searched the library for ada@autumnhc.net",
    },
    {
      input: { appName: "Claude", tool: "get_download_link", email: "ada@autumnhc.net", outcome: "refused", reason: "Downloads are off for restricted assets." },
      want: "AI app “Claude” was refused (get_download_link) for ada@autumnhc.net: Downloads are off for restricted assets.",
    },
    {
      input: { appName: "Script", tool: "new_tool", email: "b@x.com", outcome: "error" },
      want: "AI app “Script” hit an error (new_tool) for b@x.com",
    },
    {
      input: { appName: "Script", tool: "new_tool", email: "b@x.com", outcome: "ok" },
      want: "AI app “Script” used new_tool for b@x.com",
    },
  ];
  for (const row of cases) assert.equal(aiToolSummary(row.input), row.want);
});

test("tool arguments are trimmed for the log and never keep a confirm token", () => {
  const got = trimToolArgs({
    query: "x".repeat(250),
    ids: Array.from({ length: 30 }, (_, i) => String(i)),
    confirm_token: "secret",
    nested: { deeper: { deepest: 1 } },
    flag: true,
  }) as Record<string, unknown>;
  assert.equal((got.query as string).length, 201);
  assert.equal((got.ids as string[]).length, 20);
  assert.equal("confirm_token" in got, false);
  assert.deepEqual(got.nested, { deeper: "[object]" });
  assert.equal(got.flag, true);
});

test("every Contribute, Review, and Admin tool has plain Activity words", () => {
  for (const name of [...CONTRIBUTE_TOOL_NAMES, ...REVIEW_TOOL_NAMES, ...ADMIN_TOOL_NAMES]) {
    assert.ok(AI_TOOL_WORDS[name], name);
    assert.match(aiToolSummary({ appName: "Claude", tool: name, email: "ada@autumnhc.net", outcome: "ok" }), /^AI app “Claude” [a-z]/);
  }
});

test("tool arguments drop confirmation codes, passwords, request titles, and reject reasons", () => {
  assert.deepEqual(
    trimToolArgs({ request_id: "r1", confirm_token: "almdam_code_x", password: "hunter22", title: "Photos of a resident", who_can_open: "password" }),
    { request_id: "r1", who_can_open: "password" },
  );
  assert.deepEqual(trimToolArgs({ asset_ids: ["a"], reason: "Mrs. Smith's chart is visible" }), { asset_ids: ["a"] });
});

test("a setting value is logged only for a real setting, never for a secret-looking key", () => {
  assert.deepEqual(trimToolArgs({ key: "share_links_enabled", value: false }), { key: "share_links_enabled", value: false });
  assert.deepEqual(trimToolArgs({ key: "ai_vision_model", value: "anthropic/claude-haiku-5.5" }), {
    key: "ai_vision_model",
    value: "anthropic/claude-haiku-5.5",
  });
  const leaked = "https://hooks.slack.example/T000/B000/secretvalue";
  const logged = JSON.stringify(trimToolArgs({ key: "SLACK_WEBHOOK_URL", value: leaked, confirm_token: "almdam_code_x" }));
  assert.ok(!logged.includes(leaked));
  assert.ok(!logged.includes("almdam_code_x"));
  assert.match(logged, /not logged/);
  assert.deepEqual(trimToolArgs({ key: "cron_secret", value: "abc" }), { key: "cron_secret", value: "[not logged]" });
});

test("a preview that asks to confirm says nothing changed", () => {
  const text = aiToolSummary({ appName: "Claude", tool: "reject_assets", email: "ada@autumnhc.net", outcome: "confirm" });
  assert.match(text, /asked ada@autumnhc.net to confirm first \(reject_assets\)\. Nothing changed yet/);
});
