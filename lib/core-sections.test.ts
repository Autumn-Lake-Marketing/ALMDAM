import assert from "node:assert/strict";
import test from "node:test";
import {
  coreKitDisplayName,
  coreKitNameInSection,
  coreSectionHref,
  coreSectionId,
  coreSectionTitle,
  parseCoreSectionParam,
} from "./core-sections";

test("groups Corporate · and Facility · prefixes", () => {
  assert.equal(coreSectionId("Corporate · Stacked"), "corporate");
  assert.equal(coreSectionId("corporate·Horizontal"), "corporate");
  assert.equal(coreSectionId("Facility · Nella's"), "facility");
  assert.equal(coreSectionId("Wordmark"), "other");
});

test("strips section prefix for kit cards", () => {
  assert.equal(coreKitDisplayName("Corporate · Stacked"), "Stacked");
  assert.equal(coreKitDisplayName("Facility · Nella's"), "Nella's");
  assert.equal(coreKitDisplayName("Wordmark"), "Wordmark");
});

test("section param and titles", () => {
  assert.equal(parseCoreSectionParam("corporate"), "corporate");
  assert.equal(parseCoreSectionParam(["facility"]), "facility");
  assert.equal(parseCoreSectionParam("logos"), null);
  assert.equal(coreSectionTitle("corporate"), "Corporate");
  assert.equal(coreSectionHref("corporate"), "/branding?section=corporate");
});

test("filing a kit under a section renames it with the prefix", () => {
  assert.equal(coreKitNameInSection("Stacked", "corporate"), "Corporate · Stacked");
  assert.equal(coreKitNameInSection("Corporate · Stacked", "facility"), "Facility · Stacked");
  assert.equal(coreKitNameInSection("Facility · Bayside", "other"), "Bayside");
  assert.equal(coreKitNameInSection("Bayside", "other"), "Bayside");
});
