import assert from "node:assert/strict";
import test from "node:test";
import {
  analysisFingerprint,
  computeRulePhiFlags,
  mergePhiFlags,
  phiSeverity,
  sanitizePhiReason,
  screenDocumentIsIllegible,
  visionNeedsStrongerModel,
} from "./ai-analysis-rules";

test("rule flags catch each category and skip Room for everyone", () => {
  assert.deepEqual(computeRulePhiFlags("Room for everyone", []).categories, []);
  assert.ok(computeRulePhiFlags("Room 12", []).categories.includes("room_or_bed_number"));
  assert.ok(computeRulePhiFlags("Bed 4A", []).categories.includes("room_or_bed_number"));
  assert.ok(computeRulePhiFlags("DOB 01/02/1940", []).categories.includes("date_of_birth"));
  assert.ok(computeRulePhiFlags("born March 3, 1940", []).categories.includes("date_of_birth"));
  assert.ok(computeRulePhiFlags("MRN 123456", []).categories.includes("medical_record_number"));
  assert.ok(computeRulePhiFlags("patient id: 99", []).categories.includes("medical_record_number"));
  assert.ok(computeRulePhiFlags("Call 410-555-1212", []).categories.includes("contact_info"));
  assert.ok(computeRulePhiFlags("Name: Ada", []).categories.includes("person_name"));
  assert.ok(computeRulePhiFlags("happy birthday Ada", []).categories.includes("person_name"));
  assert.ok(computeRulePhiFlags("Rx lisinopril", []).categories.includes("medical_info"));
  assert.ok(computeRulePhiFlags("", ["name badge"]).categories.includes("wristband_or_badge"));
  assert.ok(computeRulePhiFlags("notes", ["whiteboard"]).categories.includes("screen_or_document"));
  assert.deepEqual(computeRulePhiFlags("", ["whiteboard"]).categories, []);
});

test("severity is info only for an identifiable face by itself", () => {
  assert.equal(phiSeverity([]), "none");
  assert.equal(phiSeverity(["identifiable_face"]), "info");
  assert.equal(phiSeverity(["person_name"]), "review");
  assert.equal(phiSeverity(["identifiable_face", "person_name"]), "review");
});

test("an unreadable screen or document does not block review", () => {
  const cases: {
    categories: ("screen_or_document" | "identifiable_face" | "person_name")[];
    reasons: string[];
    visibleText?: string;
    illegible: boolean;
    severity: "none" | "info" | "review";
  }[] = [
    {
      categories: ["screen_or_document"],
      reasons: ["Posted papers on wall beside elevator (center). Text not legible"],
      visibleText: "",
      illegible: true,
      severity: "info",
    },
    {
      categories: ["screen_or_document"],
      reasons: ["Posted papers on wall beside elevator (center)"],
      visibleText: "",
      illegible: true,
      severity: "info",
    },
    {
      categories: ["screen_or_document", "identifiable_face"],
      reasons: ["A screen is visible but the text can't be read"],
      illegible: true,
      severity: "info",
    },
    {
      categories: ["screen_or_document"],
      reasons: ["Whiteboard with a name"],
      visibleText: "Ada",
      illegible: false,
      severity: "review",
    },
    {
      categories: ["screen_or_document", "person_name"],
      reasons: ["Text not legible"],
      visibleText: "",
      illegible: false,
      severity: "review",
    },
  ];
  for (const row of cases) {
    const illegible = screenDocumentIsIllegible(row);
    assert.equal(illegible, row.illegible, row.reasons.join(" "));
    assert.equal(phiSeverity(row.categories, { illegibleScreen: illegible }), row.severity, row.reasons.join(" "));
  }
  const merged = mergePhiFlags(
    { categories: ["screen_or_document"], reasons: ["Papers on the wall, text not readable"] },
    { categories: [], reasons: [] },
    "",
  );
  assert.equal(merged.severity, "info");
});

test("merge unions categories and derives severity", () => {
  const merged = mergePhiFlags(
    { categories: ["identifiable_face", "not-a-category"], reasons: ["  face  "] },
    { categories: ["person_name"], reasons: ["Name label"] },
  );
  assert.deepEqual(merged.categories, ["identifiable_face", "person_name"]);
  assert.equal(merged.severity, "review");
  assert.ok(merged.reasons.includes("face"));
});

test("sanitizePhiReason masks digits and dates and caps length", () => {
  assert.equal(sanitizePhiReason("  room   123  "), "room ###");
  assert.equal(sanitizePhiReason("March 3, 1940"), "###");
  assert.equal(sanitizePhiReason("01/02/1940"), "###");
  assert.equal(sanitizePhiReason("a".repeat(200)).length, 120);
});

test("a low or invalid image reading is tried again", () => {
  const cases = [
    { valid: true, confidence: "high", retry: false },
    { valid: true, confidence: "medium", retry: false },
    { valid: true, confidence: "low", retry: true },
    { valid: true, confidence: null, retry: true },
    { valid: true, confidence: "sure", retry: true },
    { valid: false, confidence: "high", retry: true },
  ];
  for (const item of cases) {
    assert.equal(visionNeedsStrongerModel(item), item.retry, `${item.valid} ${item.confidence}`);
  }
});

test("analysis fingerprint includes version, model, and content", () => {
  assert.equal(
    analysisFingerprint({ currentVersionId: "v1", contentSha256: "abc", model: "openai/gpt-5.4-mini" }),
    "v1|abc|openai/gpt-5.4-mini|1",
  );
  assert.equal(
    analysisFingerprint({ currentVersionId: null, contentSha256: null, model: "m" }),
    "||m|1",
  );
});
