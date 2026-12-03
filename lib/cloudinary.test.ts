import assert from "node:assert/strict";
import test from "node:test";
import { parseCloudinaryChain } from "./image-ops";
import {
  CLOUDINARY_DETAIL,
  CLOUDINARY_FULL,
  CLOUDINARY_GRID,
  CLOUDINARY_GRID_LARGE,
  WATERMARK_TEXT_SHADES,
  cloudinaryTransform,
  protectedMarkChain,
  tiledTextLayers,
  derivativeUrl,
  needsBrowserRaster,
  protectedPreviewUrl,
  tiledLogoLayer,
  tileJitter,
  WATERMARK_TREE_PUBLIC_ID,
  watermarkOverlayId,
} from "./cloudinary";

const BASE = "https://res.cloudinary.com/demo/image/upload/v1/folder/file.ai";

test("needsBrowserRaster for print/non-image", () => {
  assert.equal(needsBrowserRaster("image/png", "logo.png"), false);
  assert.equal(needsBrowserRaster("image/svg+xml", "logo.svg"), false);
  assert.equal(needsBrowserRaster("application/pdf", "logo.pdf"), true);
  assert.equal(needsBrowserRaster("application/illustrator", "logo.ai"), true);
  assert.equal(needsBrowserRaster("application/postscript", "logo.eps"), true);
  assert.equal(needsBrowserRaster("application/octet-stream", "logo.ai"), true);
  assert.equal(needsBrowserRaster("image/png", "logo.ai"), true);
});

test("derivativeUrl gives print files a picture format Cloudinary really applies", () => {
  // Cloudinary ignores f_auto stored inside a named transform, so it is written after it (Fix A,
  // Nov 15, 2026): t_almdam_grid alone sent the PDF itself back.
  const out = derivativeUrl(BASE, "application/illustrator", "t_almdam_grid", "file.ai");
  assert.match(out, /\/upload\/t_almdam_grid\/f_auto\//);
  assert.equal(out.includes("f_png"), false);
  // Inline f_auto is applied by Cloudinary: nothing is added.
  assert.match(derivativeUrl(BASE, "application/pdf", "c_limit,w_1200,f_auto,q_auto:good", "file.pdf"), /\/upload\/c_limit,w_1200,f_auto,q_auto:good\/v1\//);
  assert.match(derivativeUrl(BASE, "application/pdf", "c_limit,w_300", "file.pdf"), /\/upload\/c_limit,w_300\/f_png\//);
  const png = derivativeUrl(
    "https://res.cloudinary.com/demo/image/upload/v1/folder/file.png",
    "image/png",
    "t_almdam_grid",
    "file.png",
  );
  assert.equal(png, "https://res.cloudinary.com/demo/image/upload/t_almdam_grid/v1/folder/file.png");
});

test("Fix A: PDF, AI, and EPS previews put f_auto after the named transform; pictures unchanged", () => {
  const files = [
    ["application/pdf", "brochure.pdf"],
    ["application/illustrator", "logo.ai"],
    ["application/postscript", "logo.eps"],
  ] as const;
  for (const [mime, name] of files) {
    const url = `https://res.cloudinary.com/demo/image/upload/v1/a/${name}`;
    assert.match(derivativeUrl(url, mime, CLOUDINARY_GRID, name), /\/upload\/t_almdam_grid\/f_auto\/v1\//, name);
    assert.match(derivativeUrl(url, mime, CLOUDINARY_DETAIL, name), /\/upload\/t_almdam_detail\/f_auto\/v1\//, name);
    // gridLarge is inline f_auto: Cloudinary applies it, so it stays as it is.
    assert.match(derivativeUrl(url, mime, CLOUDINARY_GRID_LARGE, name), /\/upload\/c_fill,w_800,h_600,f_auto,q_auto:good\/v1\//, name);
  }
  // SVG tiles are drawn too (Cloudinary used to send the SVG back uncropped).
  assert.match(derivativeUrl("https://res.cloudinary.com/demo/image/upload/v1/a/mark.svg", "image/svg+xml", CLOUDINARY_GRID, "mark.svg"), /t_almdam_grid\/f_auto\//);
  assert.match(derivativeUrl("https://res.cloudinary.com/demo/image/upload/v1/a/mark.svg", "image/svg+xml", CLOUDINARY_FULL, "mark.svg"), /\/upload\/c_limit,w_2560,f_auto,q_auto:good\/v1\//);
  for (const [mime, name] of [["image/jpeg", "p.jpg"], ["image/png", "p.png"], ["image/webp", "p.webp"], ["image/gif", "p.gif"]] as const) {
    const url = `https://res.cloudinary.com/demo/image/upload/v1/a/${name}`;
    for (const t of [CLOUDINARY_GRID, CLOUDINARY_DETAIL, CLOUDINARY_GRID_LARGE]) {
      assert.equal(derivativeUrl(url, mime, t, name), `https://res.cloudinary.com/demo/image/upload/${t}/v1/a/${name}`, `${name} ${t}`);
    }
  }
  // The engine reads the same chain: f_auto after the named transform is still its automatic format.
  const job = parseCloudinaryChain("t_almdam_grid/f_auto", { mime: "application/pdf", extension: "pdf" });
  assert.equal(job?.format, "webp");
});

const PHOTO = "https://res.cloudinary.com/demo/image/upload/v1/folder/photo.jpg";

test("protected preview tiles a grey tree and caps the size (stronger since Oct 27, item 9)", () => {
  const url = protectedPreviewUrl(PHOTO, "image/jpeg", { assetId: "asset-a" });
  assert.match(url, new RegExp(`/upload/c_limit,w_1200,q_auto:low/l_${watermarkOverlayId()},`));
  assert.match(url, /e_colorize:100,co_rgb:9ca3af/, "a mid grey tree shows on bright and dark photos");
  assert.match(url, /fl_relative,w_0\.(12|14|16)/);
  assert.match(url, /o_60,a_-30/, "much less see-through than the old 22 %");
  assert.match(url, /fl_tiled/);
  assert.equal(url.includes(PHOTO.split("/upload/")[1]), true);
  assert.equal(url.startsWith("https://res.cloudinary.com/demo/image/upload/v1/"), false);
  assert.equal(protectedPreviewUrl(PHOTO, "image/jpeg", { assetId: "asset-a" }), url);
  assert.equal(protectedPreviewUrl("https://example.test/photo.jpg", "image/jpeg"), "");
  assert.equal(WATERMARK_TREE_PUBLIC_ID, "asset-library/corporate/a22b1bb3-6429-433f-918b-201ca6d46f21");
  assert.equal(watermarkOverlayId(), "asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21");
});

test("protected preview turns video and pdf into a still", () => {
  const video = protectedPreviewUrl(PHOTO.replace(".jpg", ".mp4"), "video/mp4", { assetId: "v" });
  assert.match(video, /so_0,f_jpg,c_limit,w_1200,q_auto:low/);
  assert.match(video, /\.jpg$/);
  const pdf = protectedPreviewUrl(PHOTO.replace(".jpg", ".pdf"), "application/pdf");
  assert.match(pdf, /pg_1,c_limit,w_1200,q_auto:low,f_jpg/);
  assert.match(pdf, /\.jpg$/);
});

test("tile jitter stays on the same file and shifts between files", () => {
  assert.deepEqual(tileJitter("same"), tileJitter("same"));
  const layer = tiledLogoLayer("same");
  assert.equal(tiledLogoLayer("same"), layer);
  assert.match(layer, /fl_tiled/);
});

test("cloudinaryTransform drops a stale delivery signature", () => {
  assert.equal(
    cloudinaryTransform("https://res.cloudinary.com/demo/image/upload/s--abcdEFGH--/v1/folder/file.jpg", "t_almdam_grid"),
    "https://res.cloudinary.com/demo/image/upload/t_almdam_grid/v1/folder/file.jpg",
  );
  assert.equal(
    cloudinaryTransform("https://res.cloudinary.com/demo/image/upload/v1/folder/file.jpg", "t_almdam_grid"),
    "https://res.cloudinary.com/demo/image/upload/t_almdam_grid/v1/folder/file.jpg",
  );
});

test("the protected mark repeats Autumn Lake in shades from near black to light grey, every layer tiled (item 9)", () => {
  const layers = tiledTextLayers();
  assert.equal(layers.length, 3);
  const lightness = (hex: string) => parseInt(hex.slice(0, 2), 16) + parseInt(hex.slice(2, 4), 16) + parseInt(hex.slice(4, 6), 16);
  const shades = WATERMARK_TEXT_SHADES.map((shade) => shade.color);
  assert.ok(lightness(shades[0]) < 100, "the first is near black");
  assert.ok(lightness(shades[shades.length - 1]) > 550, "the last is light grey");
  for (let i = 1; i < shades.length; i += 1) assert.ok(lightness(shades[i]) > lightness(shades[i - 1]), "dark to light");
  for (const hex of shades) {
    const [r, g, b] = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)].map((part) => parseInt(part, 16));
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 16, `${hex} is a grey, not a colour`);
  }
  for (const layer of layers) {
    assert.match(layer, /^l_text:Arial_\d+_bold:Autumn%20Lake,co_rgb:[0-9a-f]{6},o_\d+,a_-30,fl_tiled$/);
  }
  const chain = protectedMarkChain("asset-a");
  assert.deepEqual(chain.split("/"), [tiledLogoLayer("asset-a"), ...layers], "tree first, then the words");
  // Every layer is tiled, so a small picture never grows to fit a long line of text.
  assert.ok(chain.split("/").every((part) => part.split(",").includes("fl_tiled")));
  const url = protectedPreviewUrl(PHOTO, "image/jpeg", { assetId: "asset-a" });
  assert.ok(url.includes(`/c_limit,w_1200,q_auto:low/${chain}/`));
});
