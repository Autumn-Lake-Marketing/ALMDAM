import assert from "node:assert/strict";
import test from "node:test";
import { buildDownloadUrl, type DownloadPresetSpec } from "./download-presets";
import {
  BUILTIN_DOWNLOAD_SIZES,
  menuSections,
  outputSizeLine,
  parseOneOffDownload,
  parsePersonalSize,
  sizeLargerThanSource,
} from "./download-sizes";

const CLOUD = "demo";

function spec(slug: string): DownloadPresetSpec {
  const size = BUILTIN_DOWNLOAD_SIZES.find((item) => item.slug === slug);
  if (!size) throw new Error(slug);
  return size;
}

test("built-in sizes use the research transforms", () => {
  const jpeg = {
    publicId: "folder/lobby",
    resourceType: "image",
    mime: "image/jpeg",
    title: "Lobby",
    cloudName: CLOUD,
    sourceExtension: "jpg",
  };
  const cases: [string, string][] = [
    ["small-preview", "c_limit,w_640,h_640/f_jpg,q_auto/cs_srgb"],
    ["web-large", "c_limit,w_2560,h_2560/f_jpg,q_auto:good/cs_srgb"],
    ["hd-16-9", "c_fill,g_auto,ar_16:9/c_limit,w_1920,h_1080,f_jpg,q_auto:good/cs_srgb"],
    ["link-linkedin", "c_fill,g_auto,ar_1200:630/c_limit,w_1200,h_630,f_jpg,q_auto/cs_srgb"],
    ["social-4-5", "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb"],
    ["social-square", "c_fill,g_auto,ar_1:1/c_limit,w_1080,h_1080,f_jpg,q_auto/cs_srgb"],
    ["story-reel", "c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920,f_jpg,q_auto/cs_srgb"],
    ["x-post", "c_fill,g_auto,ar_16:9/c_limit,w_1200,h_675,f_jpg,q_auto/cs_srgb"],
    ["email-header", "c_limit,w_1200/f_jpg,q_auto/cs_srgb"],
    ["print-300", "c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb"],
    ["logo-png", "c_limit,w_1000,h_1000/f_png/cs_srgb"],
    ["meta-ad-4-5", "c_fill,g_auto,ar_4:5/c_limit,w_1440,h_1800,f_jpg,q_auto"],
  ];
  for (const [slug, chain] of cases) {
    const url = buildDownloadUrl({ ...jpeg, preset: spec(slug) });
    assert.ok(url?.includes(`${chain}/fl_attachment:`), slug);
    assert.equal(url?.includes("q_auto") && slug === "print-300", false);
  }
  const original = buildDownloadUrl({ ...jpeg, preset: spec("original") });
  assert.match(original ?? "", /\/upload\/fl_attachment:Lobby-original\/folder\/lobby\.jpg$/);
  assert.equal(BUILTIN_DOWNLOAD_SIZES.find((item) => item.slug === "meta-ad-4-5")?.active, false);
  assert.equal(BUILTIN_DOWNLOAD_SIZES.filter((item) => item.active).length, 12);
});

test("a transparent PNG crop stays PNG and a logo SVG can use Logo PNG", () => {
  const png = buildDownloadUrl({
    publicId: "folder/mark",
    resourceType: "image",
    mime: "image/png",
    title: "Mark",
    cloudName: CLOUD,
    sourceExtension: "png",
    preset: spec("social-square"),
  });
  assert.match(png ?? "", /c_limit,w_1080,h_1080,f_png,q_auto\/c_pad,b_white,ar_1:1\/cs_srgb\/fl_attachment:/);
  assert.match(png ?? "", /folder\/mark\.png$/);
  assert.equal(png?.includes("f_jpg"), false);
  const svg = buildDownloadUrl({
    publicId: "folder/mark",
    resourceType: "image",
    mime: "image/svg+xml",
    title: "Mark",
    cloudName: CLOUD,
    sourceExtension: "svg",
    preset: spec("logo-png"),
  });
  assert.match(svg ?? "", /c_limit,w_1000,h_1000\/f_png\/cs_srgb\//);
  assert.match(svg ?? "", /\.png$/);
});

test("sizes larger than the file are greyed, and logos see Logo PNG first", () => {
  const presets = BUILTIN_DOWNLOAD_SIZES.filter((item) => item.active).map((item) => ({
    slug: item.slug,
    name: item.name,
    format: item.format,
    use: item.use,
    group: item.group,
    sort: item.sort,
    max_width: item.max_width,
    max_height: item.max_height,
    crop_aspect: item.crop_aspect,
  }));
  assert.equal(sizeLargerThanSource(spec("web-large"), 800, 600), true);
  assert.equal(sizeLargerThanSource(spec("small-preview"), 800, 600), false);
  assert.equal(sizeLargerThanSource(spec("email-header"), 800, 2000), true);
  assert.equal(sizeLargerThanSource(spec("social-square"), 2000, 2000), false);
  assert.equal(sizeLargerThanSource(spec("social-square"), 2000, 800), true);
  assert.equal(sizeLargerThanSource(spec("original"), 10, 10), false);
  assert.equal(sizeLargerThanSource(spec("web-large"), null, null), false);

  const photo = menuSections(presets, { mime: "image/jpeg", width: 4000, height: 3000 });
  assert.deepEqual(
    photo.map((section) => section.label),
    ["Original", "Social", "Web & email", "Print", "Logo"],
  );
  assert.deepEqual(
    photo.find((section) => section.id === "social")?.items.map((item) => item.slug),
    ["social-4-5", "social-square", "story-reel", "x-post", "link-linkedin"],
  );
  const small = menuSections(presets, { mime: "image/jpeg", width: 800, height: 600 });
  const slugs = small.flatMap((section) => section.items.map((item) => item.slug));
  const web = small.flatMap((section) => section.items).find((item) => item.slug === "web-large");
  assert.equal(web?.oversized, true);
  assert.equal(slugs.includes("web-large"), true);
  assert.equal(slugs.includes("original"), true);
  assert.equal(slugs.includes("small-preview"), true);
  assert.equal(small.flatMap((section) => section.items).find((item) => item.slug === "original")?.oversized, false);

  const logo = menuSections(presets, { mime: "image/png", title: "Norwalk logo", width: 2000, height: 800 });
  assert.equal(logo[0]?.id, "logo");
  assert.equal(logo[1]?.id, "original");
});

test("a personal size is a shape or a custom box", () => {
  const shape = parsePersonalSize({ name: "Feed", shape: "4:5", width: "", height: "", format: "jpg" });
  assert.equal(shape.ok, true);
  if (shape.ok) {
    assert.equal(shape.value.transform, "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350/f_jpg/cs_srgb");
    assert.equal(shape.value.crop_aspect, "4:5");
  }
  const custom = parsePersonalSize({ name: "Banner", shape: "custom", width: "1600", height: "400", format: "png" });
  assert.equal(custom.ok, true);
  if (custom.ok) assert.match(custom.value.transform, /^c_limit,w_1600,h_400\/f_png/);
  assert.equal(parsePersonalSize({ name: "", shape: "1:1", width: "", height: "", format: "jpg" }).ok, false);
  assert.equal(parsePersonalSize({ name: "X", shape: "custom", width: "", height: "10", format: "jpg" }).ok, false);
  const fitted = parsePersonalSize({ name: "Wide", shape: "16:9", fit: "limit", format: "jpg" });
  assert.equal(fitted.ok, true);
  if (fitted.ok) {
    assert.equal(fitted.value.fit, "limit");
    assert.match(fitted.value.transform, /^c_limit,w_1920,h_1080\/f_jpg/);
  }
});

test("one-off downloads stay inside the allowed sizes and formats", () => {
  const cases: { input: { w?: string; h?: string; fit?: string; fmt?: string }; ok: boolean; transform?: string; note?: string }[] = [
    { input: { w: "1080", h: "1350", fit: "fill", fmt: "jpg" }, ok: true, transform: "c_fill,g_auto,ar_1080:1350/c_limit,w_1080,h_1350/f_jpg/cs_srgb", note: "custom 1080x1350" },
    { input: { w: "1600", h: "400", fit: "fit", fmt: "png" }, ok: true, transform: "c_limit,w_1600,h_400/f_png/cs_srgb", note: "custom 1600x400" },
    { input: { w: "800", fmt: "webp" }, ok: true, transform: "c_limit,w_800/f_webp/cs_srgb", note: "custom 800 wide" },
    { input: { w: "0", h: "10", fit: "fill", fmt: "jpg" }, ok: false },
    { input: { w: "8001", h: "10", fit: "fit", fmt: "jpg" }, ok: false },
    { input: { w: "100", h: "100", fit: "crop", fmt: "jpg" }, ok: false },
    { input: { w: "100", h: "100", fit: "fill", fmt: "gif" }, ok: false },
    { input: { w: "100", fit: "fill", fmt: "jpg" }, ok: false },
    { input: { w: "abc", fmt: "jpg" }, ok: false },
  ];
  for (const row of cases) {
    const parsed = parseOneOffDownload(row.input);
    assert.equal(parsed.ok, row.ok, JSON.stringify(row.input));
    if (parsed.ok && row.ok) {
      assert.equal(parsed.value.transform, row.transform);
      assert.equal(parsed.value.note, row.note);
      assert.equal("transform" in row.input, false);
    }
  }
});

test("output size line matches the crop then the limit, and names a smaller file", () => {
  const cases: { label: string; line: string; input: Parameters<typeof outputSizeLine>[0] }[] = [
    {
      label: "unknown pixels show the box",
      line: "1080 × 1350 px",
      input: { format: "jpg", maxWidth: 1080, maxHeight: 1350, cropAspect: "4:5" },
    },
    {
      label: "a large photo fills Social 4:5",
      line: "1080 × 1350 px",
      input: { format: "jpg", maxWidth: 1080, maxHeight: 1350, cropAspect: "4:5", sourceWidth: 4000, sourceHeight: 3000 },
    },
    {
      label: "a small photo keeps its cropped pixels",
      line: "Comes out 240 × 300 px — your file is smaller",
      input: { format: "jpg", maxWidth: 1080, maxHeight: 1350, cropAspect: "4:5", sourceWidth: 400, sourceHeight: 300 },
    },
    {
      label: "web large scales a big photo down without calling it small",
      line: "2560 × 1920 px",
      input: { format: "jpg", maxWidth: 2560, maxHeight: 2560, cropAspect: null, sourceWidth: 4000, sourceHeight: 3000 },
    },
    {
      label: "web large leaves a small photo alone",
      line: "Comes out 800 × 600 px — your file is smaller",
      input: { format: "jpg", maxWidth: 2560, maxHeight: 2560, cropAspect: null, sourceWidth: 800, sourceHeight: 600 },
    },
    {
      label: "width-only email header",
      line: "1200 × 600 px",
      input: { format: "jpg", maxWidth: 1200, maxHeight: null, cropAspect: null, sourceWidth: 2000, sourceHeight: 1000 },
    },
    {
      label: "a logo pads into the square instead of cropping",
      line: "Comes out 200 × 200 px — your file is smaller",
      input: { format: "png", maxWidth: 1080, maxHeight: 1080, cropAspect: "1:1", sourceWidth: 200, sourceHeight: 80, graphic: true },
    },
    {
      label: "original with pixels",
      line: "800 × 600 px",
      input: { format: "original", maxWidth: null, maxHeight: null, cropAspect: null, sourceWidth: 800, sourceHeight: 600 },
    },
    {
      label: "original without pixels",
      line: "Original file",
      input: { format: "original", maxWidth: null, maxHeight: null, cropAspect: null },
    },
    {
      label: "unknown width-only size",
      line: "1200 px wide",
      input: { format: "jpg", maxWidth: 1200, maxHeight: null, cropAspect: null },
    },
  ];
  for (const row of cases) {
    assert.equal(outputSizeLine(row.input), row.line, row.label);
  }
});
