import assert from "node:assert/strict";
import test from "node:test";
import { parseRejectionReason, REJECTION_REASON_MAX } from "./rejection-reason";

test("parseRejectionReason requires a trimmed reason", () => {
  assert.deepEqual(parseRejectionReason(""), { ok: false, error: "A reason is required." });
  assert.deepEqual(parseRejectionReason("   "), { ok: false, error: "A reason is required." });
  assert.deepEqual(parseRejectionReason(null), { ok: false, error: "A reason is required." });
  assert.deepEqual(parseRejectionReason("  crop tighter  "), { ok: true, reason: "crop tighter" });
});

test("parseRejectionReason caps length", () => {
  const tooLong = "x".repeat(REJECTION_REASON_MAX + 1);
  const result = parseRejectionReason(tooLong);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /2000/);
});
