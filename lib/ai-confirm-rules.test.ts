import assert from "node:assert/strict";
import test from "node:test";
import { ADMIN_TOOL_NAMES, ADMIN_TOOL_RULES } from "./mcp-tool-rules";
import {
  CONFIRM_RULES,
  CONFIRM_TRIGGERS,
  CONFIRM_TTL_MS,
  canonicalJson,
  checkConfirmToken,
  confirmArgsHash,
  confirmReasons,
  isConfirmTool,
  needsConfirmation,
  type ConfirmFacts,
  type ConfirmRule,
} from "./ai-confirm-rules";

test("canonical JSON sorts keys and ignores undefined", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: null }], e: undefined }), '{"a":[2,{"c":null,"d":1}],"b":1}');
  assert.equal(canonicalJson("x"), '"x"');
  assert.equal(canonicalJson(undefined), "null");
});

test("args hash ignores key order and the confirm token, and depends on the tool", () => {
  const a = confirmArgsHash("delete_assets", { ids: ["1", "2"], reason: "dupe" });
  const b = confirmArgsHash("delete_assets", { reason: "dupe", ids: ["1", "2"], confirm_token: "abc" });
  assert.equal(a, b);
  assert.notEqual(a, confirmArgsHash("archive_assets", { ids: ["1", "2"], reason: "dupe" }));
  assert.notEqual(a, confirmArgsHash("delete_assets", { ids: ["2", "1"], reason: "dupe" }));
});

test("confirm token checks: five minutes, single use, same connection, tool, and arguments", () => {
  const now = Date.UTC(2026, 9, 14, 12, 0, 0);
  const hash = confirmArgsHash("t", { x: 1 });
  const row = {
    connection_id: "c1",
    tool: "t",
    args_hash: hash,
    expires_at: new Date(now + CONFIRM_TTL_MS).toISOString(),
    used_at: null,
  };
  const expected = { connectionId: "c1", tool: "t", argsHash: hash, now };
  const cases: { label: string; row: typeof row | null; expected?: Partial<typeof expected>; want: string }[] = [
    { label: "ok", row, want: "ok" },
    { label: "missing", row: null, want: "missing" },
    { label: "used", row: { ...row, used_at: new Date(now).toISOString() } as never, want: "used" },
    { label: "expired at the edge", row, expected: { now: now + CONFIRM_TTL_MS }, want: "expired" },
    { label: "other connection", row, expected: { connectionId: "c2" }, want: "mismatch" },
    { label: "other tool", row, expected: { tool: "u" }, want: "mismatch" },
    { label: "other args", row, expected: { argsHash: confirmArgsHash("t", { x: 2 }) }, want: "mismatch" },
  ];
  for (const item of cases) {
    assert.equal(checkConfirmToken(item.row, { ...expected, ...item.expected }), item.want, item.label);
  }
});

test("every confirm rule says why or when it asks", () => {
  for (const [tool, rule] of Object.entries(CONFIRM_RULES) as [string, ConfirmRule][]) {
    assert.ok(rule.always || rule.above !== undefined || (rule.when?.length ?? 0) > 0, tool);
    for (const trigger of rule.when ?? []) assert.ok(CONFIRM_TRIGGERS.includes(trigger), `${tool}: ${trigger}`);
  }
  assert.equal(isConfirmTool("search_library"), false);
  assert.deepEqual(confirmReasons("search_library", { count: 500 }), []);
});

test("confirm thresholds for every review action", () => {
  const widen = ["Anyone with the link could open it, with no password or sign-in."];
  const cut = ["It removes the expiry date (2026-12-01), so the file no longer expires."];
  const cases: { label: string; tool: string; facts?: ConfirmFacts; want: boolean }[] = [
    // Phase 2 thresholds stay the same.
    { label: "add tags to 10", tool: "add_tags", facts: { count: 10 }, want: false },
    { label: "add tags to 11", tool: "add_tags", facts: { count: 11 }, want: true },
    { label: "remove tags from 1", tool: "remove_tags", facts: { count: 1 }, want: false },
    { label: "remove tags from 2", tool: "remove_tags", facts: { count: 2 }, want: true },
    { label: "collection with live links", tool: "add_to_collection", facts: { count: 1, liveLinks: 2 }, want: true },
    { label: "fulfil always", tool: "fulfill_request", want: true },
    // Approve: more than 10 files, or saying a person checked a PHI flag.
    { label: "approve 1", tool: "approve_assets", facts: { count: 1 }, want: false },
    { label: "approve 10", tool: "approve_assets", facts: { count: 10 }, want: false },
    { label: "approve 11", tool: "approve_assets", facts: { count: 11 }, want: true },
    { label: "approve 1 with a PHI check", tool: "approve_assets", facts: { count: 1, phiAttested: true }, want: true },
    // Restrict and lift: more than 1 file.
    { label: "restrict 1", tool: "restrict_assets", facts: { count: 1 }, want: false },
    { label: "restrict 2", tool: "restrict_assets", facts: { count: 2 }, want: true },
    { label: "lift 1", tool: "lift_restriction", facts: { count: 1 }, want: false },
    { label: "lift 2", tool: "lift_restriction", facts: { count: 2 }, want: true },
    // Reject: always, even one file.
    { label: "reject 1", tool: "reject_assets", facts: { count: 1 }, want: true },
    // Keeping a rejected file is safe; stopping asks.
    { label: "keep", tool: "keep_rejected_file", facts: { stopsKeeping: false }, want: false },
    { label: "stop keeping", tool: "keep_rejected_file", facts: { stopsKeeping: true }, want: true },
    // Privacy marks: clearing and ticking ask; answering Yes to people (stricter) does not.
    { label: "answer Yes to people", tool: "set_privacy_check", facts: { clearsMark: false, attests: false }, want: false },
    { label: "tick a privacy item", tool: "set_privacy_check", facts: { attests: true }, want: true },
    { label: "clear a privacy item", tool: "set_privacy_check", facts: { clearsMark: true }, want: true },
    { label: "clear a PHI flag", tool: "clear_phi_flag", want: true },
    // Expiry: removing or shortening asks; a later date does not.
    { label: "set a later expiry", tool: "set_expiry", facts: { count: 1 }, want: false },
    { label: "remove an expiry", tool: "set_expiry", facts: { count: 1, expiryChanges: cut }, want: true },
    { label: "expiry on 11 files", tool: "set_expiry", facts: { count: 11 }, want: true },
    { label: "bring 1 expired file back", tool: "set_expiry", facts: { count: 1, restores: 1 }, want: false },
    { label: "bring 2 expired files back", tool: "set_expiry", facts: { count: 2, restores: 2 }, want: true },
    // Links: creating any outside link, revoking, closing, and widening ask.
    { label: "create upload link", tool: "create_upload_link", want: true },
    { label: "narrow upload link", tool: "update_upload_link", facts: { widens: [] }, want: false },
    { label: "widen upload link", tool: "update_upload_link", facts: { widens: widen }, want: true },
    { label: "create request link", tool: "create_request_link", want: true },
    { label: "close request link", tool: "close_request_link", want: true },
    { label: "create share link", tool: "create_share_link", want: true },
    { label: "narrow share link", tool: "update_share_link", facts: { widens: [] }, want: false },
    { label: "widen share link", tool: "update_share_link", facts: { widens: widen }, want: true },
    { label: "revoke share link", tool: "revoke_share_link", want: true },
    // Photo releases: detaching asks, attaching does not.
    { label: "detach release", tool: "unlink_release", want: true },
    { label: "attach release", tool: "link_release", want: false },
  ];
  for (const c of cases) assert.equal(needsConfirmation(c.tool, c.facts), c.want, c.label);
});

test("confirm reasons are plain sentences the AI can show", () => {
  assert.deepEqual(confirmReasons("approve_assets", { count: 12 }), ["It changes 12 files at once (more than 10)."]);
  assert.match(confirmReasons("approve_assets", { count: 1, phiAttested: true })[0], /private health information/);
  assert.deepEqual(confirmReasons("update_share_link", { widens: ["It turns the link back on."] }), ["It turns the link back on."]);
  assert.match(confirmReasons("reject_assets", { count: 1 })[0], /sends a file back/);
  assert.match(confirmReasons("set_expiry", { count: 3, restores: 3 })[0], /brings 3 expired files back/);
});

test("every admin tool that changes something asks to confirm first, even for one item", () => {
  const writes = ADMIN_TOOL_NAMES.filter((name) => ADMIN_TOOL_RULES[name].write);
  assert.ok(writes.length >= 25);
  for (const tool of writes) {
    assert.ok(isConfirmTool(tool), `${tool} has a confirm rule`);
    const rule: ConfirmRule = CONFIRM_RULES[tool as keyof typeof CONFIRM_RULES];
    assert.ok(rule.always && rule.always.length > 20, `${tool} always asks, with a reason`);
    assert.equal(rule.above, undefined, `${tool} has no count threshold`);
    for (const facts of [{}, { count: 1 }, { count: 0 }] as ConfirmFacts[]) {
      assert.equal(needsConfirmation(tool, facts), true, `${tool} asks with ${JSON.stringify(facts)}`);
    }
  }
  for (const tool of ADMIN_TOOL_NAMES.filter((name) => !ADMIN_TOOL_RULES[name].write)) {
    assert.equal(isConfirmTool(tool), false, `${tool} only reads and never asks`);
  }
});

test("every admin confirm reason says whether it can be undone", () => {
  const writes = ADMIN_TOOL_NAMES.filter((name) => ADMIN_TOOL_RULES[name].write);
  for (const tool of writes) {
    const reason = confirmReasons(tool)[0] ?? "";
    assert.match(reason, /undo|cannot be undone|again|back|removes it|until someone/i, tool);
  }
  assert.match(confirmReasons("delete_assets")[0], /cannot be undone/);
  assert.match(confirmReasons("delete_collection")[0], /cannot be undone/);
});

test("turning AI apps off says it cuts off this connection too", () => {
  const plain = confirmReasons("update_setting", {});
  assert.equal(plain.length, 1);
  const off = confirmReasons("update_setting", { cutsOffAi: true });
  assert.equal(off.length, 2);
  assert.match(off[1], /including this one/);
});
