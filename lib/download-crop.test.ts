import assert from "node:assert/strict";
import test from "node:test";
import { buildDownloadUrl, type DownloadPresetSpec } from "./download-presets";
import {
  cropAdjustableFile,
  cropAtScale,
  deliveryAspect,
  largestCrop,
  nudgeCrop,
  parseCropRectangle,
  placeExplicitCrop,
} from "./download-crop";

const source = { width: 2000, height: 1500 };

test("a shaped crop stays inside the photo and matches the shape", () => {
  const cases: { name: string; input: unknown; aspect: string | null; ok: boolean; crop: { x: number; y: number; w: number; h: number } | null; error?: string }[] = [
    { name: "no crop", input: null, aspect: "4:5", ok: true, crop: null },
    { name: "blank", input: "", aspect: "4:5", ok: true, crop: null },
    { name: "empty object", input: {}, aspect: "4:5", ok: true, crop: null },
    {
      name: "pixels",
      input: { x: 400, y: 0, w: 1200, h: 1500 },
      aspect: "4:5",
      ok: true,
      crop: { x: 400, y: 0, w: 1200, h: 1500 },
    },
    {
      name: "fractions",
      input: { x: 0.2, y: 0, w: 0.6, h: 1 },
      aspect: "4:5",
      ok: true,
      crop: { x: 400, y: 0, w: 1200, h: 1500 },
    },
    {
      name: "fraction string",
      input: "0.200000,0.000000,0.600000,1.000000",
      aspect: "4:5",
      ok: true,
      crop: { x: 400, y: 0, w: 1200, h: 1500 },
    },
    {
      name: "square pixels",
      input: "250,0,1500,1500",
      aspect: "1:1",
      ok: true,
      crop: { x: 250, y: 0, w: 1500, h: 1500 },
    },
    {
      name: "link preview",
      input: { x: 0, y: 212, w: 2000, h: 1050 },
      aspect: "1200:630",
      ok: true,
      crop: { x: 0, y: 212, w: 2000, h: 1050 },
    },
    { name: "outside", input: { x: 1000, y: 0, w: 1200, h: 1500 }, aspect: "4:5", ok: false, crop: null, error: "That crop sits outside the photo." },
    { name: "wrong shape", input: { x: 0, y: 0, w: 1500, h: 1500 }, aspect: "4:5", ok: false, crop: null, error: "That crop does not match this shape." },
    { name: "partial", input: { x: 0, y: 0, w: 1200 }, aspect: "4:5", ok: false, crop: null, error: "Crop needs x, y, width, and height." },
    { name: "transform string", input: "c_crop,x_0,y_0,w_10,h_10", aspect: "4:5", ok: false, crop: null, error: "Send the crop as x, y, width, and height." },
    { name: "transform field", input: { x: 0, y: 0, w: 10, h: 10, transform: "c_scale,w_10" }, aspect: "1:1", ok: false, crop: null },
    { name: "unshaped size", input: { x: 0, y: 0, w: 100, h: 100 }, aspect: null, ok: false, crop: null, error: "This size does not use a crop." },
    { name: "no pixels", input: { x: 0, y: 0, w: 1, h: 1 }, aspect: "1:1", ok: false, crop: null },
  ];
  for (const row of cases) {
    const sourceSize = row.name === "no pixels" ? { width: null, height: null } : source;
    const parsed = parseCropRectangle(row.input, sourceSize, row.aspect);
    assert.equal(parsed.ok, row.ok, row.name);
    if (parsed.ok) assert.deepEqual(parsed.crop, row.crop, row.name);
    else if (row.error) assert.equal(parsed.error, row.error, row.name);
  }
});

test("the largest frame is centered and a tighter zoom keeps that center", () => {
  const full = largestCrop(2000, 1500, "4:5");
  assert.deepEqual(full, { x: 400, y: 0, w: 1200, h: 1500 });
  const tight = cropAtScale(2000, 1500, "4:5", 0.5, 1000, 750);
  assert.ok(tight);
  assert.equal(tight.w, 600);
  assert.equal(tight.h, 750);
  assert.ok(Math.abs(tight.x + tight.w / 2 - 1000) <= 1);
  assert.ok(Math.abs(tight.y + tight.h / 2 - 750) <= 1);
  const nudged = nudgeCrop(full!, 2000, 1500, -50, 20);
  assert.equal(nudged.x, 350);
  assert.equal(nudged.y, 0);
  assert.equal(nudgeCrop(full!, 2000, 1500, -5000, 0).x, 0);
});

test("an explicit crop replaces automatic gravity and keeps the resize cap", () => {
  const chain = placeExplicitCrop(
    "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb".split("/"),
    { x: 400, y: 0, w: 1200, h: 1500 },
  );
  assert.equal(chain?.join("/"), "c_crop,x_400,y_0,w_1200,h_1500/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb");
  const padded = placeExplicitCrop(["c_pad,b_white,ar_1:1", "c_limit,w_1080,h_1080,f_png"], { x: 0, y: 0, w: 800, h: 800 });
  assert.equal(padded?.[0], "c_crop,x_0,y_0,w_800,h_800");
  assert.equal(padded?.[1], "c_limit,w_1080,h_1080,f_png");
  assert.equal(placeExplicitCrop(["c_limit,w_800"], { x: 1.5, y: 0, w: 10, h: 10 }), null);
});

test("the download url uses c_crop first and leaves automatic crops alone", () => {
  const preset: DownloadPresetSpec = {
    name: "Social 4:5",
    slug: "social-4-5",
    format: "jpg",
    max_width: 1080,
    max_height: 1350,
    quality: null,
    crop_aspect: "4:5",
    transform: "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb",
  };
  const input = {
    publicId: "folder/lobby",
    resourceType: "image",
    mime: "image/jpeg",
    title: "Lobby",
    cloudName: "demo",
    sourceExtension: "jpg",
    preset,
  };
  const automatic = buildDownloadUrl(input);
  assert.match(automatic ?? "", /c_fill,g_auto,ar_4:5\/c_limit,w_1080,h_1350/);
  const chosen = buildDownloadUrl({ ...input, crop: { x: 400, y: 10, w: 1200, h: 1500 } });
  assert.match(chosen ?? "", /c_crop,x_400,y_10,w_1200,h_1500\/c_limit,w_1080,h_1350,f_jpg,q_auto\/cs_srgb/);
  assert.equal(chosen?.includes("g_auto"), false);
  assert.equal(chosen?.includes("fl_attachment"), true);
});

test("vector files and fit-the-whole-image sizes do not take a crop", () => {
  assert.equal(cropAdjustableFile("image/jpeg", "lobby.jpg"), true);
  assert.equal(cropAdjustableFile("image/png", "mark.png"), true);
  assert.equal(cropAdjustableFile("application/pdf", "form.pdf"), false);
  assert.equal(cropAdjustableFile("image/svg+xml", "logo.svg"), false);
  assert.equal(cropAdjustableFile("application/postscript", "logo.ai"), false);
  assert.equal(cropAdjustableFile("image/jpeg", "logo.eps"), false);
  assert.equal(deliveryAspect({ format: "jpg", crop_aspect: "9:16", transform: "c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920" }), "9:16");
  assert.equal(deliveryAspect({ format: "jpg", crop_aspect: null, transform: "c_limit,w_1600/f_jpg" }), null);
  assert.equal(deliveryAspect({ format: "original", crop_aspect: "1:1", transform: null }), null);
  assert.equal(
    deliveryAspect({ format: "jpg", crop_aspect: null, transform: "c_fill,g_auto,ar_800:600/c_limit,w_800,h_600/f_jpg" }),
    "800:600",
  );
});
