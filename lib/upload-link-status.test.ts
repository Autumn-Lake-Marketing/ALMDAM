import assert from "node:assert/strict";
import test from "node:test";
import { uploadLinkRecordStatus } from "./upload-link-status";

test("auto-approve stays in Review while the privacy checklist is required", () => {
  const cases: [{ autoApprove: boolean; checklistRequired: boolean }, "pending" | "approved"][] = [
    [{ autoApprove: true, checklistRequired: true }, "pending"],
    [{ autoApprove: true, checklistRequired: false }, "approved"],
    [{ autoApprove: false, checklistRequired: true }, "pending"],
    [{ autoApprove: false, checklistRequired: false }, "pending"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(uploadLinkRecordStatus(input), expected, JSON.stringify(input));
  }
});
