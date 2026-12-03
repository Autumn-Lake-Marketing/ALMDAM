import assert from "node:assert/strict";
import test from "node:test";
import {
  cloudinaryLogoFailure,
  LOGO_LOAD_PROBLEM,
  logoPngUrl,
  logoRasterChain,
} from "./brand-template-logo-url";
const SVG =
  "https://res.cloudinary.com/democloud/image/upload/v1729000000/asset-library/the-willows/11111111-2222-3333-4444-555555555555.svg";
const PNG = SVG.replace(/\.svg$/, ".png");
const CHAIN = "c_limit,w_800,h_800,f_png,fl_png32/e_trim";

// The engine's transform key: chain, version, public id, and the .png the chain asks for.
const READY =
  "https://res.cloudinary.com/democloud/image/upload/c_limit,w_800,h_800,f_png,fl_png32/e_trim/v1729000000/asset-library/the-willows/11111111-2222-3333-4444-555555555555.png";

test("logo raster chain resizes and forces 8-bit PNG before trim", () => {
  assert.equal(logoRasterChain({ edge: 800, tint: null, scaleHeight: null, trim: true }), CHAIN);
  assert.equal(
    logoRasterChain({ edge: 2000, tint: "f36329", scaleHeight: null, trim: true }),
    "c_limit,w_2000,h_2000,f_png,fl_png32/e_trim/e_colorize:100,co_rgb:f36329/f_png,fl_png32",
  );
  assert.equal(
    logoRasterChain({
      edge: 800,
      tint: null,
      scaleHeight: 184,
      trim: false,
      crop: { x: 12, y: 0, width: 400, height: 320 },
    }),
    "c_limit,w_800,h_800,f_png,fl_png32/c_crop,x_12,y_0,w_400,h_320/c_scale,h_184/f_png,fl_png32",
  );
  const chain = logoRasterChain({ edge: 800, tint: null, scaleHeight: null, trim: true });
  assert.ok(chain.indexOf("c_limit") < chain.indexOf("e_trim"));
  assert.match(chain, /fl_png32/);
});

test("email chain can crop the trimmed probe to its ink before scaling", () => {
  assert.equal(
    logoRasterChain({ edge: 800, tint: null, scaleHeight: 208, trim: true, crop: { x: 3, y: 0, width: 300, height: 280 } }),
    "c_limit,w_800,h_800,f_png,fl_png32/e_trim/c_crop,x_3,y_0,w_300,h_280/c_scale,h_208/f_png,fl_png32",
  );
});

test("every chain resizes under Cloudinary's 25 MP effect limit before e_trim", () => {
  // Core print PNGs are 8000 x 4500 (36 MP). e_trim on that is a 400.
  for (const edge of [800, 1600, 3000, 4096]) {
    const chain = logoRasterChain({ edge, tint: "f36329", scaleHeight: null, trim: true });
    const [first] = chain.split("/");
    assert.equal(first, `c_limit,w_${edge},h_${edge},f_png,fl_png32`);
    assert.ok(edge * edge <= 25_000_000);
  }
  assert.throws(() => logoRasterChain({ edge: 8000, tint: null, scaleHeight: null, trim: true }), /Invalid logo size/);
  assert.throws(() => logoRasterChain({ edge: 800, tint: "orange", scaleHeight: null, trim: true }), /Invalid logo tint/);
});

test("the chain goes before the version and the extension is .png, whatever the source type", () => {
  assert.equal(logoPngUrl(SVG, CHAIN), READY);
  assert.equal(logoPngUrl(PNG, CHAIN), READY);
});

test("an existing signature is dropped and the version stays", () => {
  const signedOriginal = SVG.replace("/upload/", "/upload/s--abcdefgh--/");
  const ready = logoPngUrl(signedOriginal, CHAIN);
  assert.equal(ready?.includes("/s--"), false);
  assert.match(ready ?? "", /\/v1729000000\//);
  const withQuery = logoPngUrl(`${SVG}?_a=keep`, CHAIN);
  assert.equal(withQuery?.endsWith(".png?_a=keep"), true);
  assert.equal(withQuery, `${READY}?_a=keep`);
});

test("logo load problem stays plain and the failure log drops signatures and urls", () => {
  assert.equal(LOGO_LOAD_PROBLEM.includes("Cloudinary"), false);
  assert.match(LOGO_LOAD_PROBLEM, /could not be loaded/);
  const failure = cloudinaryLogoFailure(
    400,
    "Maximum image size is 25 Megapixels s--YXSCKfOx-- https://res.cloudinary.com/democloud/image/upload/e_trim/a.png",
  );
  assert.deepEqual(failure, {
    status: 400,
    cldError: "Maximum image size is 25 Megapixels",
  });
  assert.equal(cloudinaryLogoFailure(401, "   ").cldError, null);
});
