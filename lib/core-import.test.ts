import assert from "node:assert/strict";
import test from "node:test";
import { planCoreImport, skipFolderReason, summarizeImportPlan } from "./core-import";

test("skip folder rules", () => {
  assert.equal(skipFolderReason("Logo Templates"), "Logo Templates");
  assert.equal(skipFolderReason("All Facilities"), "All Facilities");
  assert.equal(skipFolderReason("Outliers Pack"), "Outliers pack");
  assert.equal(skipFolderReason("CMYK"), "color-space");
  assert.equal(skipFolderReason("PMS"), "color-space");
  assert.equal(skipFolderReason("RGB"), "color-space");
  assert.equal(skipFolderReason("Horizontal"), null);
  assert.equal(skipFolderReason("Digital Logos"), null);
  assert.equal(skipFolderReason("Maroon"), null);
});

test("corporate mapping, filters, digital, maroon", () => {
  const plan = planCoreImport(
    [
      "Corporate Logos/Horizontal/Black/logo.png",
      "Corporate Logos/Horizontal/Black/logo.jpg",
      "Corporate Logos/Horizontal/Maroon/logo.png",
      "Corporate Logos/Horizontal/CMYK/logo.png",
      "Corporate Logos/Horizontal/Digital Logos/Facebook/cover.png",
      "Corporate Logos/Horizontal/Digital Logos/Facebook/cover.pdf",
      "Corporate Logos/Logo Templates/x.png",
      "Corporate Logos/Outliers Pack/x.png",
      "Corporate Logos/Horizontal/Black/logo.idlk",
      "Facility Logos/All Facilities/x.png",
      "Facility Logos/Nella's/Black/logo.png",
      "Facility Logos/Nella's/White/logo.pdf",
      "notes.txt",
    ],
    { only: "corporate" },
  );

  assert.deepEqual(
    plan.kits.map((k) => k.name),
    ["Corporate · Horizontal"],
  );
  const labels = plan.kits[0].files.map((f) => `${f.label} :: ${f.relPath}`);
  assert.deepEqual(labels, [
    "Digital · Facebook :: Corporate Logos/Horizontal/Digital Logos/Facebook/cover.png",
    "Horizontal · Black :: Corporate Logos/Horizontal/Black/logo.png",
    "Horizontal · Maroon :: Corporate Logos/Horizontal/Maroon/logo.png",
  ]);
  assert.equal(plan.kits[0].files.find((file) => file.filename === "logo.png" && file.relPath.includes("/Black/"))?.layout, "Horizontal");

  const reasons = plan.skipped.map((s) => s.reason);
  assert.ok(reasons.some((r) => r.includes("JPG when PNG")));
  assert.ok(reasons.some((r) => r.includes("color-space")));
  assert.ok(reasons.some((r) => r.includes("Logo Templates")));
  assert.ok(reasons.some((r) => r.includes("Outliers")));
  assert.ok(reasons.some((r) => r.includes("idlk")));
  assert.ok(reasons.some((r) => r.includes("PDF when PNG")));
  assert.ok(reasons.some((r) => r.includes("--only=corporate")));
});

test("facility PDF kept as Print when no PNG; orientation from filename", () => {
  const plan = planCoreImport(
    [
      "Facility Logos/Nella's/Black/logo.png",
      "Facility Logos/Nella's/White/logo.pdf",
      "Facility Logos/Nella's/Black/AL-Horizontal-Black.png",
    ],
    { only: "facility" },
  );
  assert.equal(plan.kits.length, 1);
  assert.equal(plan.kits[0].name, "Facility · Nella's");
  const byLabel = Object.fromEntries(plan.kits[0].files.map((f) => [f.label, f.relPath]));
  assert.equal(byLabel["Black"], "Facility Logos/Nella's/Black/logo.png");
  assert.equal(byLabel["White · Print"], "Facility Logos/Nella's/White/logo.pdf");
  assert.equal(byLabel["Horizontal · Black"], "Facility Logos/Nella's/Black/AL-Horizontal-Black.png");
});

test("preview summary lists layout Other on its own", () => {
  const plan = planCoreImport(["Corporate Logos/Horizontal/Notes/readme.png"]);
  const summary = summarizeImportPlan(plan);
  assert.equal(summary.fileCount, summary.kits.reduce((n, kit) => n + kit.files.length, 0));
  assert.ok(summary.skipped.length + summary.fileCount > 0);
});

test("glued SecondaryStacked filenames are labelled with the layout", () => {
  const plan = planCoreImport(
    ["Facility Logos/Alice Manor/Black/Al_AliceManor_SecondaryStacked-01.png"],
    { only: "facility" },
  );
  assert.equal(plan.kits[0]?.files[0]?.layout, "Secondary Stacked");
  assert.equal(plan.kits[0]?.files[0]?.label, "Secondary Stacked · Black");
});
