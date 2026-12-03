/**
 * PDF embeds at a size (Nov 22, 2026): a sized embed preset (jpg, png, webp) on a PDF serves the
 * PDF's first page at that size, made by the image engine like the PDF previews. Embeds only:
 * downloads, bulk ZIPs, and shares keep PDFs Original only, and SVG embeds are unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { partitionZipDownload, ZIP_ORIGINAL_ONLY_REASON } from "./bulk";
import { buildDownloadUrl, isOriginalOnlyMime, presetsForMime, type DownloadPresetSpec } from "./download-presets";
import { builtinBySlug } from "./download-sizes";
import { embedDecision, embedDeliveryExtension, embedPresetAllowed, embedPresetChoices, embedRendersPdfPage } from "./embed-rules";
import { parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { buildShareDeliveryUrl } from "./share-delivery";
import { multiPagePdf } from "./test-support/pdf-fixture";

// `tsx --test` does not load scripts/register-server-only.mjs: stub the marker for the engine.
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (request: string, parent: NodeJS.Module | null | undefined, isMain: boolean, options?: object) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

const PDF = "application/pdf";
const SVG = "image/svg+xml";
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function preset(slug: string): DownloadPresetSpec {
  const size = builtinBySlug(slug);
  assert.ok(size, slug);
  return size as unknown as DownloadPresetSpec;
}

/** What /e/<token> builds for a PDF (app/e/[token]/route.ts). */
function embedUrl(spec: DownloadPresetSpec, pdfFirstPage: boolean | undefined = embedRendersPdfPage(PDF, spec.format)) {
  return buildDownloadUrl({
    publicId: `r2/${ID}`,
    resourceType: "image",
    mime: PDF,
    title: "Flyer",
    filename: "Flyer.pdf",
    tags: [],
    preset: spec,
    cloudName: "almdam",
    sourceExtension: "pdf",
    attachment: false,
    pdfFirstPage,
  });
}

test("embed rule: a PDF may use a sized preset or Original; SVG and photos are unchanged", () => {
  for (const format of ["jpg", "png", "webp"]) {
    assert.deepEqual(embedPresetAllowed(PDF, { format, active: true }), { ok: true }, format);
    assert.equal(embedRendersPdfPage(PDF, format), true, format);
    assert.equal(embedRendersPdfPage(`${PDF}; charset=binary`, format), true, format);
  }
  assert.deepEqual(embedPresetAllowed(PDF, { format: "original", active: true }), { ok: true });
  assert.equal(embedRendersPdfPage(PDF, "original"), false);
  assert.equal(embedPresetAllowed(PDF, { format: "jpg", active: false }).ok, false);
  // SVG: Original only, as before.
  assert.deepEqual(embedPresetAllowed(SVG, { format: "original", active: true }), { ok: true });
  for (const format of ["jpg", "png", "webp"]) {
    assert.equal(embedPresetAllowed(SVG, { format, active: true }).ok, false, format);
    assert.equal(embedRendersPdfPage(SVG, format), false, format);
  }
  // Photos: sized only, as before.
  assert.equal(embedPresetAllowed("image/jpeg", { format: "original", active: true }).ok, false);
  assert.equal(embedRendersPdfPage("image/jpeg", "jpg"), false);
  // The create form offers the sized presets for a PDF too; an SVG still gets Original only.
  const presets = [
    { slug: "original", format: "original" },
    { slug: "web-large", format: "jpg" },
    { slug: "logo-png", format: "png" },
  ];
  assert.deepEqual(embedPresetChoices(presets, PDF).map((p) => p.slug), ["original", "web-large", "logo-png"]);
  assert.deepEqual(embedPresetChoices(presets, SVG).map((p) => p.slug), ["original"]);
  assert.equal(embedDeliveryExtension("jpg", PDF), "jpg");
});

test("downloads, bulk ZIPs, and shares keep PDFs Original only", () => {
  assert.equal(isOriginalOnlyMime(PDF), true);
  assert.equal(isOriginalOnlyMime(SVG), true);
  const sizes = [preset("web-large"), { ...preset("web-large"), slug: "original", format: "original" } as DownloadPresetSpec];
  assert.deepEqual(presetsForMime(sizes, PDF).map((p) => p.format), ["original"]);
  // Without the embed flag the builder still refuses a sized PDF (the download routes never pass it).
  for (const slug of ["web-large", "social-square", "logo-png"]) {
    assert.equal(
      buildDownloadUrl({ publicId: `r2/${ID}`, resourceType: "image", mime: PDF, title: "Flyer", filename: "Flyer.pdf", preset: preset(slug), cloudName: "almdam" }),
      null,
      slug,
    );
    assert.equal(embedUrl(preset(slug), false), null, slug);
  }
  // The flag changes nothing for an SVG (same answer with and without it, for every built-in size).
  for (const slug of ["web-large", "social-square", "logo-png", "small-preview", "hd-16-9"]) {
    const svg = (pdfFirstPage?: boolean) =>
      buildDownloadUrl({ publicId: `r2/${ID}`, resourceType: "image", mime: SVG, title: "Mark", preset: preset(slug), cloudName: "almdam", attachment: false, pdfFirstPage });
    assert.equal(svg(true), svg(undefined), slug);
  }
  const zip = partitionZipDownload({
    requestedIds: ["pdf"],
    assets: [{ id: "pdf", status: "approved", mime: PDF, bytes: 100 }],
    presetFormat: "jpg",
    allowPending: false,
  });
  assert.equal(zip.failed[0]?.reason, ZIP_ORIGINAL_ONLY_REASON);
  // A full share link still has no sized PDF; the share download route refuses it by isOriginalOnlyMime.
  assert.equal(
    buildShareDeliveryUrl({ publicId: `r2/${ID}`, resourceType: "image", mime: PDF, title: "Flyer", preset: preset("web-large"), cloudName: "almdam", accessMode: "full" }),
    null,
  );
  assert.match(readFileSync(path.join(process.cwd(), "app/api/share/[token]/download/route.ts"), "utf8"), /isOriginalOnlyMime\(asset\.mime_type\) && preset\.format !== "original"/);
  // Only the embed route and the warm-up (which plans what that route reads) pass the flag.
  for (const file of ["app/e/[token]/route.ts", "lib/media-warm-plan.ts"]) {
    assert.match(readFileSync(path.join(process.cwd(), file), "utf8"), /pdfFirstPage: embedRendersPdfPage\(asset\.mime_type, preset\.format\)/, file);
  }
});

test("a PDF embed is served only when an image embed would be: restricted, expired, unapproved never", () => {
  const flags = { embed_links_enabled: true, photo_releases_enabled: true };
  const link = { revoked_at: null };
  const ok = { status: "approved", expired_at: null, restriction_reason: null, blocked_release: false };
  assert.equal(embedDecision(ok, link, flags).serve, true);
  for (const asset of [
    { ...ok, status: "restricted", restriction_reason: "manual" },
    { ...ok, expired_at: "2026-11-01T00:00:00Z" },
    { ...ok, status: "pending" },
    { ...ok, status: "archived" },
    { ...ok, blocked_release: true },
  ]) {
    assert.equal(embedDecision(asset, link, flags).serve, false, JSON.stringify(asset));
  }
  // The route checks the asset before it looks at the preset, the same for every type.
  const route = readFileSync(path.join(process.cwd(), "app/e/[token]/route.ts"), "utf8");
  assert.ok(route.indexOf("embedDecision(asset") < route.indexOf("embedPresetAllowed(asset.mime_type"));
});

test("the engine draws a sized PDF embed as the PDF's first page at the preset's size", async () => {
  const { runImageJob } = await import("./image-engine");
  const pdf = multiPagePdf([["Spring open house", "Page one"], ["Directions", "Page two, quite different", "More lines", "And more"]]);
  for (const [slug, format, size] of [
    ["social-square", "jpg", { width: 1080, height: 1080 }],
    ["web-large", "jpg", null],
  ] as const) {
    const url = embedUrl(preset(slug));
    assert.ok(url, slug);
    assert.doesNotMatch(url, /fl_attachment/, slug);
    const parts = parseDeliveryParts(url)!;
    assert.equal(parts.extension, format, slug);
    const job = parseCloudinaryChain(parts.chain, { mime: PDF, extension: parts.extension });
    assert.ok(job, `${slug}: the engine runs ${parts.chain}`);
    const out = await runImageJob(pdf, PDF, job);
    assert.equal(out.contentType, "image/jpeg", slug);
    if (size) assert.deepEqual({ width: out.width, height: out.height }, size, slug);
    else assert.ok(out.width <= 1600 && out.width > 0, `${slug}: ${out.width}`);
    // Page 1, exactly as an explicit pg_1 draws it, and not page 2.
    const pageJob = (n: number) => parseCloudinaryChain(`pg_${n},${parts.chain}`, { mime: PDF, extension: parts.extension })!;
    const first = await runImageJob(pdf, PDF, pageJob(1));
    const second = await runImageJob(pdf, PDF, pageJob(2));
    assert.equal(Buffer.compare(Buffer.from(out.bytes), Buffer.from(first.bytes)), 0, `${slug}: page 1`);
    assert.notEqual(Buffer.compare(Buffer.from(out.bytes), Buffer.from(second.bytes)), 0, `${slug}: not page 2`);
    const meta = await sharp(Buffer.from(out.bytes)).metadata();
    assert.equal(meta.format, "jpeg");
  }
});

test("the warm-up plans the same first-page size /e/<token> serves for a PDF embed", async () => {
  const { planWarmItems } = await import("./media-warm-plan");
  const items = planWarmItems(
    {
      id: ID,
      cloudinary_public_id: `r2/${ID}`,
      cloudinary_url: `https://res.cloudinary.com/almdam/image/upload/r2/${ID}.pdf`,
      filename: "Flyer.pdf",
      mime_type: PDF,
      width: 1275,
      height: 1650,
      has_alpha: false,
      tags: [],
      ai_tag_names: [],
    } as unknown as Parameters<typeof planWarmItems>[0],
    { presets: [], shares: [], embedPresets: [preset("web-large")], pdfPages: 1, brandingKit: false, cloudFallback: "almdam" },
  );
  const embed = items.find((item) => item.name === "embed web-large");
  assert.ok(embed, "planned");
  assert.equal(embed.url, embedUrl(preset("web-large")));
});
