import assert from "node:assert/strict";
import test from "node:test";
import {
  auditWriteAllowed,
  buildAuditInsert,
  buildAuditSummary,
  insertAuditRows,
  runAsAiApp,
  scrubAuditJson,
  withAiAttribution,
  type AuditEntry,
} from "./audit";

const CASES: { action: string; actorEmail?: string; detail?: string; count?: number; includes: string[] }[] = [
  { action: "asset.approve", actorEmail: "ada@autumnhc.net", includes: ["Approved by ada@autumnhc.net"] },
  { action: "asset.reject", actorEmail: "ada@autumnhc.net", includes: ["Rejected by ada@autumnhc.net"] },
  { action: "asset.upload", actorEmail: "Dropbox user <ada@autumnhc.net>", includes: ["Uploaded by"] },
  { action: "asset.archive", actorEmail: "ada@autumnhc.net", includes: ["Archived by ada@autumnhc.net"] },
  { action: "asset.restore", actorEmail: "ada@autumnhc.net", includes: ["Restored by ada@autumnhc.net"] },
  { action: "release.auto_restrict", actorEmail: "system:photo-releases", includes: ["expired or was revoked"] },
  { action: "release.link", actorEmail: "ada@autumnhc.net", includes: ["Release linked by ada@autumnhc.net"] },
  { action: "user.role_change", actorEmail: "admin@autumnhc.net", detail: "viewer → approver", includes: ["Role changed", "viewer → approver"] },
  { action: "bulk.add_tags", actorEmail: "ada@autumnhc.net", includes: ["Tags added by ada@autumnhc.net"] },
  { action: "bulk.undo", actorEmail: "ada@autumnhc.net", includes: ["Undid a bulk change by ada@autumnhc.net"] },
  { action: "collection.add_assets", actorEmail: "ada@autumnhc.net", count: 3, includes: ["(3)", "ada@autumnhc.net"] },
  { action: "embed.create", actorEmail: "ada@autumnhc.net", detail: "web-large", includes: ["Embed link created by ada@autumnhc.net", "web-large"] },
  { action: "share_link.password_changed", actorEmail: "ada@autumnhc.net", includes: ["Share link password changed by ada@autumnhc.net"] },
  { action: "embed.blocked_first", actorEmail: "system:embeds", detail: "restricted", includes: ["Embed link blocked", "restricted"] },
];

test("buildAuditSummary phrases", () => {
  for (const row of CASES) {
    const text = buildAuditSummary(row);
    for (const bit of row.includes) {
      assert.ok(text.includes(bit), `${row.action}: ${text}`);
    }
    assert.equal(text.toLowerCase().includes("resident"), false, text);
  }
});

test("release summaries do not pick up a subject name passed as detail", () => {
  const text = buildAuditSummary({
    action: "release.create",
    actorEmail: "ada@autumnhc.net",
    detail: null,
  });
  assert.equal(text, "Release created by ada@autumnhc.net");
});

test("scrubAuditJson drops subject names, filenames, and secrets", () => {
  const cleaned = scrubAuditJson({
    scopes: ["social"],
    full_name: "Hidden Resident",
    subjects: [{ full_name: "Hidden Resident" }],
    filename: "resident-jane.jpg",
    token: "secret",
    alt_text: "Jane in the lobby",
    details: "resident in the photo",
    requester_name: "Pat Visitor",
    decline_reason: "no release",
    internal_notes: "call the facility",
    nested: { guardian_name: "Parent", count: 2 },
  }) as Record<string, unknown>;
  assert.deepEqual(cleaned.scopes, ["social"]);
  assert.equal("full_name" in cleaned, false);
  assert.equal("subjects" in cleaned, false);
  assert.equal("filename" in cleaned, false);
  assert.equal("token" in cleaned, false);
  assert.equal("alt_text" in cleaned, false);
  assert.equal("details" in cleaned, false);
  assert.equal("requester_name" in cleaned, false);
  assert.equal("decline_reason" in cleaned, false);
  assert.equal("internal_notes" in cleaned, false);
  assert.deepEqual(cleaned.nested, { count: 2 });
});

test("activity log off still writes undo batches", () => {
  const off = { activity_log_enabled: false, bulk_undo_enabled: true };
  assert.equal(auditWriteAllowed("asset.approve", null, off), false);
  assert.equal(auditWriteAllowed("bulk.add_tags", null, off), false);
  assert.equal(auditWriteAllowed("bulk.add_tags", "batch", off), true);
  assert.equal(auditWriteAllowed("bulk.archive", "batch", off), true);
  assert.equal(auditWriteAllowed("bulk.undo", "batch", off), true);
  assert.equal(auditWriteAllowed("bulk.approve", "batch", off), false);
  assert.equal(
    auditWriteAllowed("bulk.add_tags", "batch", { activity_log_enabled: false, bulk_undo_enabled: false }),
    false,
  );
  assert.equal(
    auditWriteAllowed("asset.upload", null, { activity_log_enabled: true, bulk_undo_enabled: false }),
    true,
  );
});

test("buildAuditInsert writes one tuple per row with scrubbed json", () => {
  assert.equal(buildAuditInsert([]), null);
  const insert = buildAuditInsert([
    {
      actorUserId: null,
      actorEmail: "  a@x.com ",
      action: "bulk.add_tags",
      entityType: "asset",
      entityId: "e1",
      assetId: "e1",
      batchId: "b1",
      before: { tags: ["x"], filename: "secret.jpg" },
    },
    { action: "bulk.undo", entityType: "asset", summary: "Undid", after: { undoes_batch: "b1" } },
  ]);
  assert.ok(insert);
  assert.equal(insert.values.length, 20);
  assert.match(insert.text, /\(\$1::uuid, \$2, .*\$10::jsonb\), \(\$11::uuid/);
  assert.equal(insert.values[1], "a@x.com");
  assert.equal(insert.values[7], "Tags added by a@x.com");
  assert.equal(insert.values[8], JSON.stringify({ tags: ["x"] }));
  assert.equal(insert.values[9], null);
  assert.equal(insert.values[12], "bulk.undo");
  assert.equal(insert.values[17], "Undid");
  assert.equal(insert.values[19], JSON.stringify({ undoes_batch: "b1" }));
});

test("signed release form views are logged even with the activity log off", () => {
  const off = { activity_log_enabled: false, bulk_undo_enabled: false };
  assert.equal(auditWriteAllowed("release.form_view", null, off), true);
  assert.equal(auditWriteAllowed("asset.rejected_purged", null, off), true);
  assert.equal(auditWriteAllowed("release.update", null, off), false);
});

test("AI rows add actor_kind and ai_connection_id; people-only inserts keep the old columns", () => {
  const people = buildAuditInsert([{ action: "asset.approve", entityType: "asset", actorEmail: "a@x.com" }]);
  assert.ok(people);
  assert.equal(people.text.includes("actor_kind"), false);
  assert.equal(people.values.length, 10);

  const mixed = buildAuditInsert([
    { action: "asset.approve", entityType: "asset", actorEmail: "a@x.com" },
    {
      action: "ai.tool_call",
      entityType: "ai_connection",
      entityId: "c1",
      actorEmail: "a@x.com",
      actorKind: "ai",
      aiConnectionId: "11111111-1111-1111-1111-111111111111",
      summary: "AI app",
      after: { tool: "search_library", args: { query: "garden", token: "secret" } },
    },
  ]);
  assert.ok(mixed);
  assert.match(mixed.text, /summary, before, after, actor_kind, ai_connection_id\)/);
  assert.match(mixed.text, /\$11, \$12::uuid\), \(\$13::uuid/);
  assert.equal(mixed.values.length, 24);
  assert.equal(mixed.values[10], "user");
  assert.equal(mixed.values[11], null);
  assert.equal(mixed.values[22], "ai");
  assert.equal(mixed.values[23], "11111111-1111-1111-1111-111111111111");
  assert.equal(mixed.values[21], JSON.stringify({ tool: "search_library", args: { query: "garden" } }));
});

test("AI actions are always logged, even with the activity log off", () => {
  const off = { activity_log_enabled: false, bulk_undo_enabled: false };
  assert.equal(auditWriteAllowed("ai.tool_call", null, off), true);
  assert.equal(auditWriteAllowed("ai.connect", null, off), true);
  assert.equal(auditWriteAllowed("ai.revoke", null, off), true);
  assert.equal(auditWriteAllowed("setting.ai_limit", null, off), false);
});

test("a person's row that names an AI connection keeps actor_kind user", () => {
  const insert = buildAuditInsert([
    { action: "ai.revoke", entityType: "ai_connection", actorEmail: "a@x.com", aiConnectionId: "c1", summary: "x" },
  ]);
  assert.ok(insert);
  assert.match(insert.text, /actor_kind, ai_connection_id/);
  assert.equal(insert.values[10], "user");
  assert.equal(insert.values[11], "c1");
});

test("rows a person writes during an AI call carry the AI badge; others are left alone", () => {
  const acting = { email: "Ada@autumnhc.net", connectionId: "11111111-1111-4111-8111-111111111111" };
  const rows: AuditEntry[] = [
    { action: "asset.unrestrict", entityType: "asset", actorEmail: "ada@autumnhc.net" },
    { action: "release.auto_restrict", entityType: "asset", actorEmail: "system:photo-releases" },
    { action: "asset.approve", entityType: "asset", actorEmail: "bo@autumnhc.net" },
    { action: "ai.tool_call", entityType: "ai_connection", actorEmail: "ada@autumnhc.net", actorKind: "ai", aiConnectionId: "other" },
    { action: "asset.expiry_set", entityType: "asset", actorEmail: null },
  ];
  const out = withAiAttribution(rows, acting);
  assert.deepEqual(
    out.map((row) => [row.actorKind ?? null, row.aiConnectionId ?? null]),
    [
      ["ai", acting.connectionId],
      [null, null],
      [null, null],
      ["ai", "other"],
      [null, null],
    ],
  );
  assert.deepEqual(withAiAttribution(rows, undefined), rows);
});

test("insertAuditRows inside runAsAiApp writes actor_kind ai", async () => {
  const calls: { text: string; values?: unknown[] }[] = [];
  const client = { query: async (text: string, values?: unknown[]) => void calls.push({ text, values }) };
  const entry: AuditEntry = { action: "share_link.create", entityType: "share_link", actorEmail: "ada@autumnhc.net", summary: "x" };
  await runAsAiApp({ email: "ada@autumnhc.net", connectionId: "22222222-2222-4222-8222-222222222222" }, () => insertAuditRows(client, entry));
  await insertAuditRows(client, entry);
  assert.match(calls[0].text, /actor_kind, ai_connection_id/);
  assert.deepEqual(calls[0].values?.slice(-2), ["ai", "22222222-2222-4222-8222-222222222222"]);
  assert.doesNotMatch(calls[1].text, /actor_kind/);
});
