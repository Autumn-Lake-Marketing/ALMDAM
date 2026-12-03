/**
 * The warm-up plan (lib/media-warm-plan.ts): every chain is one the live routes build for the same
 * file, and the image engine can run every one of them. Pure.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { BUILTIN_DOWNLOAD_SIZES } from "./download-sizes";
import { parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { planWarmItems, type WarmAsset, type WarmContext } from "./media-warm-plan";
import { laneIsSurplus, warmEta } from "./media-warm-rules";
import { mediaTokenKey, verifyMediaToken } from "./media-token";

const moduleWithResolve = Module as unknown as {
  _resolveFilename: (request: string, parent: NodeJS.Module | null | undefined, isMain: boolean, options?: object) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEY = mediaTokenKey("a-long-test-secret-value")!;

function asset(patch: Partial<WarmAsset> = {}): WarmAsset {
  return {
    id: ID,
    cloudinary_public_id: `r2/${ID}`,
    cloudinary_url: `https://res.cloudinary.com/almdam/image/upload/r2/${ID}.jpg`,
    filename: "porch.jpg",
    mime_type: "image/jpeg",
    width: 4000,
    height: 3000,
    has_alpha: false,
    tags: ["porch"],
    ai_tag_names: ["house"],
    ...patch,
  } as WarmAsset;
}

const ctx: WarmContext = {
  presets: BUILTIN_DOWNLOAD_SIZES.map((size) => ({ ...size })) as unknown as WarmContext["presets"],
  shares: [],
  embedPresets: [],
  pdfPages: null,
  brandingKit: false,
  cloudFallback: "almdam",
};

function engineRuns(items: { name: string; url: string }[], mime: string): void {
  for (const item of items) {
    const parts = parseDeliveryParts(item.url);
    assert.ok(parts, item.name);
    assert.ok(parseCloudinaryChain(parts.chain, { mime, extension: parts.extension }), `${item.name}: ${parts.chain}`);
  }
}

test("a photo: clean and marked display sizes, every download size and its previews, all runnable by the engine", () => {
  const items = planWarmItems(asset(), ctx);
  const names = items.map((item) => item.name);
  for (const variant of ["grid", "gridLarge", "detail", "full", "core", "review"]) {
    assert.ok(names.includes(`display ${variant}`), variant);
    assert.ok(names.includes(`marked ${variant}`), `marked ${variant}`);
  }
  for (const preset of BUILTIN_DOWNLOAD_SIZES.filter((p) => p.format !== "original")) {
    assert.ok(names.includes(`size ${preset.slug}`), preset.slug);
    assert.ok(names.includes(`size ${preset.slug} preview 240`), preset.slug);
  }
  assert.ok(items.filter((item) => item.name.startsWith("marked")).every((item) => /fl_tiled/.test(item.url)), "marked sizes carry the protected mark");
  assert.equal(new Set(items.map((item) => item.url)).size, items.length, "no duplicates");
  engineRuns(items, "image/jpeg");
});

test("the planned display chains are exactly the ones the pages hand out (clean for staff, marked for guests)", async () => {
  const { mediaDeliveryFor } = await import("./media-delivery");
  const { presentForClient } = await import("./media-server");
  const item = { ...asset(), status: "approved" };
  const media = mediaDeliveryFor({ backend: "r2", rows: [], key: KEY });
  const planned = new Set(planWarmItems(asset(), ctx).map((entry) => entry.url));
  for (const role of ["approver", "guest"] as const) {
    const shown = presentForClient(role, item, media);
    for (const variant of ["grid", "gridLarge", "detail", "full", "core", "review"] as const) {
      const payload = verifyMediaToken(shown.media[variant].slice("/api/media/".length), KEY);
      assert.ok(payload && planned.has(payload.u), `${role} ${variant}`);
    }
  }
});

test("videos have nothing to warm; PDFs get pages 1 to the viewer window; Branding PNGs get the template loader's chains", async () => {
  assert.deepEqual(planWarmItems(asset({ mime_type: "video/mp4", filename: "tour.mp4", cloudinary_url: `https://res.cloudinary.com/almdam/video/upload/r2/${ID}.mp4` }), ctx), []);
  const pdf = planWarmItems(asset({ mime_type: "application/pdf", filename: "brochure.pdf", cloudinary_url: `https://res.cloudinary.com/almdam/image/upload/r2/${ID}.pdf` }), { ...ctx, pdfPages: 3 });
  const pdfNames = pdf.map((item) => item.name);
  for (const name of ["pdf page 1 detail", "pdf page 1 full", "pdf page 2 marked", "pdf page 2 detail", "pdf page 3 detail"]) assert.ok(pdfNames.includes(name), name);
  assert.equal(pdfNames.includes("pdf page 4 detail"), false);
  engineRuns(pdf, "application/pdf");
  const { brandTemplateWarmChains } = await import("./brand-template-logos");
  const chains = brandTemplateWarmChains("image/png", "logo.png");
  assert.equal(chains.length, 6, "untinted, three template tints, the orange envelope's sand, and the email probe");
  const { envelopeLogoTint } = await import("./brand-template-html");
  const sand = envelopeLogoTint("orange")!.replace("#", "").toLowerCase();
  assert.ok(chains.some((chain) => chain.includes(sand)), "the sand envelope logo is warmed");
  const svgChains = brandTemplateWarmChains("image/svg+xml", "logo.svg");
  assert.equal(svgChains.length, 2, "an SVG needs its measuring copy and the signature's email probe");
  assert.ok(svgChains.includes(chains[chains.length - 1]), "the SVG's email probe is the same chain the signature reads");
  const logo = planWarmItems(asset({ mime_type: "image/png", filename: "logo.png", has_alpha: true, cloudinary_url: `https://res.cloudinary.com/almdam/image/upload/r2/${ID}.png` }), { ...ctx, brandingKit: true, brandingChains: chains });
  const logoNames = logo.map((item) => item.name);
  for (const name of ["brand template 1", "brand template 6", "branding palette"]) assert.ok(logoNames.includes(name), name);
  engineRuns(logo, "image/png");
});

test("share links: a preview per distinct setting, every size for Full links; embeds their size", () => {
  const items = planWarmItems(asset(), {
    ...ctx,
    shares: [
      { accessMode: "watermarked", watermark: { enabled: true, text: "Autumn Lake", position: "se", style: "tiled" } },
      { accessMode: "full", watermark: null },
    ],
    embedPresets: [ctx.presets.find((preset) => preset.slug === "web-large")!].filter(Boolean),
  });
  const names = items.map((item) => item.name);
  assert.ok(names.some((name) => name.startsWith("share watermarked") && name.endsWith("preview")));
  assert.ok(names.includes("share full preview"));
  engineRuns(items, "image/jpeg");
});

test("staff downloads build their URL with the warm-up's builder, so warmed sizes are the ones downloaded", () => {
  const source = readFileSync(path.join(__dirname, "staff-download.ts"), "utf8");
  assert.match(source, /const url = staffDeliveryUrl\(asset, preset, \{/);
  assert.doesNotMatch(source, /buildDownloadUrl\(/);
  const share = readFileSync(path.join(__dirname, "..", "app/s/[token]/page.tsx"), "utf8");
  assert.match(share, /const PREVIEW = SHARE_PREVIEW_PRESET;/);
});

test("run rules: ETA and surplus lanes", () => {
  assert.equal(warmEta({ total: 100, finished: 0, elapsedMs: 60_000, status: "running" }), null);
  assert.equal(warmEta({ total: 100, finished: 50, elapsedMs: 600_000, status: "running" }), 10);
  assert.equal(warmEta({ total: 100, finished: 100, elapsedMs: 600_000, status: "running" }), 0);
  assert.equal(warmEta({ total: 100, finished: 10, elapsedMs: 1, status: "done" }), null);
  assert.equal(laneIsSurplus({ lanes: 2, liveOtherLanes: 2 }), true);
  assert.equal(laneIsSurplus({ lanes: 2, liveOtherLanes: 1 }), false);
});

test("the bare protected mark is warmed, and an Original-only file gets no download or share sizes", () => {
  const names = planWarmItems(asset(), ctx).map((item) => item.name);
  assert.ok(names.includes("marked"));
  const only = planWarmItems(asset(), { ...ctx, originalOnly: true, shares: [{ accessMode: "full", watermark: null }] }).map((item) => item.name);
  assert.equal(only.some((name) => name.startsWith("size ") || (name.startsWith("share full ") && name !== "share full preview")), false);
  assert.ok(only.includes("display grid"));
});
