import assert from "node:assert/strict";
import test from "node:test";
import { formatFromFile, normalizeEmbedded, prefillTags } from "./embedded-metadata";

test("normalizeEmbedded drops empty objects", () => {
  assert.equal(normalizeEmbedded(null), null);
  assert.equal(normalizeEmbedded({}), null);
  assert.equal(normalizeEmbedded({ keywords: [] }), null);
});

test("normalizeEmbedded keeps useful fields and caps keywords", () => {
  const meta = normalizeEmbedded({
    captured_at: " 2024-06-01T12:00:00.000Z ",
    camera: "Canon EOS R5",
    title: "Dock",
    description: "Evening light",
    keywords: ["Lake", "lake", "dock", "a".repeat(80), "", "  "],
  });
  assert.ok(meta);
  assert.equal(meta.captured_at, "2024-06-01T12:00:00.000Z");
  assert.equal(meta.camera, "Canon EOS R5");
  assert.equal(meta.title, "Dock");
  assert.equal(meta.description, "Evening light");
  assert.deepEqual(meta.keywords, ["Lake", "dock"]);
});

test("prefillTags uses keywords only when empty", () => {
  const meta = normalizeEmbedded({ keywords: ["lake", "dock"] });
  assert.deepEqual(prefillTags([], meta), ["lake", "dock"]);
  assert.deepEqual(prefillTags(["  ", "Staff"], meta), ["Staff"]);
  assert.deepEqual(prefillTags(["Staff", "staff"], null), ["Staff"]);
});

test("formatFromFile is a compact readout", () => {
  assert.equal(formatFromFile(null), null);
  assert.equal(
    formatFromFile(
      normalizeEmbedded({
        captured_at: "2024-06-01T12:00:00.000Z",
        camera: "Canon EOS R5",
        title: "Dock",
        keywords: ["lake"],
      }),
    ),
    "2024-06-01 · Canon EOS R5 · Dock · lake",
  );
});
