import assert from "node:assert/strict";
import test from "node:test";
import {
  autoCropOffset,
  centreOffset,
  coverOffsets,
  edgeCentroid,
  fitInside,
  planGeometry,
  plannedOutputSize,
  side,
  autoRegion,
  smallestBox,
} from "./image-geometry";
import { parseCloudinaryChain } from "./image-ops";
import { BUILTIN_DOWNLOAD_SIZES, outputSizeLine } from "./download-sizes";

function stepsOf(chain: string) {
  const job = parseCloudinaryChain(chain, { mime: "image/jpeg", extension: "jpg" });
  assert.ok(job, chain);
  return job.steps;
}

const STORY = BUILTIN_DOWNLOAD_SIZES.find((size) => size.slug === "story-reel")!.transform!;

test("rounding: nearest pixel, halves up; the limiting side exact", () => {
  assert.equal(side(1079.68), 1080);
  assert.equal(side(562.5), 563);
  assert.equal(side(334.33), 334);
  assert.equal(side(0.2), 1);
  // Float error does not lose a pixel: 3000 × (1920 / 3000) is 1919.9999999 in doubles.
  assert.equal(side(3000 * (1920 / 3000)), 1920);
  assert.deepEqual(fitInside({ width: 3000, height: 2000 }, 1600).out, { width: 1600, height: 1067 });
  assert.deepEqual(smallestBox({ width: 8000, height: 4500 }, 4 / 5), { width: 8000, height: 10000 });
});

// [source width, source height, ar, width Cloudinary kept, height Cloudinary kept] for
// `c_fill,g_auto,ar_<ar>` (demo cloud, October 2026; the same for every picture tried).
const AUTO_REGIONS: [number, number, string, number, number][] = [
  // Whole arithmetic, and still a pixel short: the cases the old "round down" rule got wrong.
  [1600, 1200, "1200:630", 1600, 839],
  [1200, 1600, "1200:630", 1200, 629],
  [1000, 1000, "1200:630", 1000, 524],
  [640, 480, "9:16", 269, 480],
  [1201, 999, "2:3", 665, 999],
  [800, 600, "16:9", 800, 449],
  [1890, 1000, "4:5", 799, 1000],
  [1890, 1000, "4:3", 1332, 1000],
  [1000, 1890, "5:4", 1000, 799],
  // Rounded up to the whole picture (999.75 rows of 1000).
  [1333, 1000, "4:3", 1333, 1000],
  // The same arithmetic at other sizes keeps every pixel.
  [1000, 1333, "1200:630", 1000, 525],
  [1000, 1890, "1200:630", 1000, 525],
  [1600, 1200, "16:9", 1600, 900],
  [1600, 1200, "4:5", 960, 1200],
  [1600, 1200, "9:16", 675, 1200],
  [1700, 480, "9:16", 270, 480],
  [3000, 4000, "1200:630", 3000, 1575],
  [1000, 1000, "16:9", 1000, 562],
  [1260, 1000, "21:9", 1260, 540],
  [1600, 1200, "21:9", 1600, 685],
  [800, 600, "5:4", 750, 600],
  [1080, 1000, "3:2", 1080, 720],
  [2400, 1000, "2:3", 666, 1000],
  [1201, 999, "9:16", 561, 999],
  [1920, 1200, "1200:630", 1920, 1007],
  [1197, 514, "1200:630", 979, 514],
  [324, 1247, "7:3", 324, 138],
  [1232, 720, "13:7", 1232, 663],
  [1660, 785, "1080:1350", 628, 785],
  [1203, 570, "9:16", 320, 570],
  [672, 1015, "1200:628", 672, 351],
  [948, 382, "1200:630", 727, 382],
  [1337, 325, "9:16", 182, 325],
  [1177, 253, "16:9", 449, 253],
];

test("the g_auto region: the whole side rounded out to the ratio, the cut side scaled back down", () => {
  for (const [w, h, ar, ow, oh] of AUTO_REGIONS) {
    const [a, b] = ar.split(":").map(Number);
    assert.deepEqual(autoRegion({ width: w, height: h }, a / b), { width: ow, height: oh }, `${ar} of ${w} × ${h}`);
    assert.deepEqual(plannedOutputSize(stepsOf(`c_fill,g_auto,ar_${ar}`), { width: w, height: h }), { width: ow, height: oh });
  }
  // Photo 04d24609 (1600 × 1200): Link / LinkedIn is 1200 × 629 on Cloudinary, not 1200 × 630.
  const linkedin = BUILTIN_DOWNLOAD_SIZES.find((size) => size.slug === "link-linkedin")!.transform!;
  assert.deepEqual(plannedOutputSize(stepsOf(linkedin), { width: 1600, height: 1200 }), { width: 1200, height: 629 });
  // The default centre gravity keeps the nearest pixel.
  assert.deepEqual(plannedOutputSize(stepsOf("c_fill,ar_1200:630"), { width: 1600, height: 1200 }), { width: 1600, height: 840 });
  assert.deepEqual(plannedOutputSize(stepsOf("c_fill,ar_9:16"), { width: 640, height: 480 }), { width: 270, height: 480 });
});

test("sizes Cloudinary sent for sources made to land on .5 and either side of it (October 2026)", () => {
  const steps = (chain: string) => stepsOf(chain);
  const cases: [string, number, number, number, number][] = [
    // c_limit, c_fit, c_scale: nearest, halves up.
    ["c_limit,w_1000", 2000, 1125, 1000, 563],
    ["c_limit,w_1000,h_8000", 2000, 1125, 1000, 563],
    ["c_limit,w_1000", 2000, 1501, 1000, 751],
    ["c_limit,w_1000", 2000, 1503, 1000, 752],
    ["c_limit,w_1000", 3000, 1003, 1000, 334],
    ["c_limit,w_1000", 3000, 1004, 1000, 335],
    ["c_limit,w_3000,h_3000", 8000, 4500, 3000, 1688],
    ["c_fit,w_50", 101, 100, 50, 50],
    ["c_fit,w_50", 103, 100, 50, 49],
    ["c_scale,h_208", 1003, 3000, 70, 208],
    ["c_scale,h_208", 1001, 3000, 69, 208],
    ["c_limit,w_1080,h_1920", 1686, 3000, 1079, 1920],
    ["c_limit,w_1080,h_1920", 1687, 3000, 1080, 1920],
    ["c_limit,w_1080,h_1920", 1688, 3000, 1080, 1919],
    // The aspect-ratio region: rounded down with g_auto, nearest with the default centre.
    ["c_fill,g_auto,ar_9:16", 4500, 3000, 1687, 3000],
    ["c_fill,ar_9:16", 4500, 3000, 1688, 3000],
    ["c_fill,g_auto,ar_9:16", 4500, 2999, 1686, 2999],
    ["c_fill,ar_9:16", 4500, 2999, 1687, 2999],
    ["c_fill,g_auto,ar_9:16", 3000, 1000, 562, 1000],
    ["c_fill,ar_9:16", 3000, 1000, 563, 1000],
    ["c_fill,g_auto,ar_2:1", 1001, 3000, 1001, 500],
    ["c_fill,ar_2:1", 1001, 3000, 1001, 501],
    ["c_fill,g_auto,ar_16:9", 3001, 1001, 1779, 1001],
    ["c_fill,ar_1200:630", 3000, 1000, 1905, 1000],
    ["c_fill,ar_2:3,g_center", 100, 103, 69, 103],
    // A requested side with an aspect: nearest.
    ["c_fill,g_auto,w_1000,ar_16:9", 3000, 1000, 1000, 563],
    // c_pad to an aspect: nearest, halves up.
    ["c_pad,ar_16:9,b_white", 1000, 1000, 1778, 1000],
    ["c_pad,ar_16:9,b_white", 1000, 1003, 1783, 1003],
    ["c_pad,ar_3:2,b_white", 100, 101, 152, 101],
    ["c_pad,ar_3:2,b_white", 100, 103, 155, 103],
    // c_lfill never enlarges: a side bigger than the picture becomes the picture's.
    ["c_lfill,w_400,h_300", 300, 200, 300, 200],
    ["c_lfill,w_400,h_300", 500, 200, 400, 200],
  ];
  for (const [chain, w, h, ow, oh] of cases) {
    assert.deepEqual(plannedOutputSize(steps(chain), { width: w, height: h }), { width: ow, height: oh }, `${chain} of ${w} × ${h}`);
  }
});

test("Story / Reel of a 3000 px tall photo is 1080 × 1920 (Cloudinary's measured size)", () => {
  // 9:16 of a 3000 px tall picture is 1687.5 wide: g_auto keeps 1687, then the cap at 1920 tall
  // makes it 1079.68, so 1080.
  assert.deepEqual(plannedOutputSize(stepsOf(STORY), { width: 8000, height: 3000 }), { width: 1080, height: 1920 });
  assert.deepEqual(plannedOutputSize(stepsOf(STORY), { width: 4000, height: 3000 }), { width: 1080, height: 1920 });
  // The sizes dialog promises the same pixels.
  assert.equal(
    outputSizeLine({ format: "jpg", maxWidth: 1080, maxHeight: 1920, cropAspect: "9:16", sourceWidth: 8000, sourceHeight: 3000 }),
    "1080 × 1920 px",
  );
  assert.equal(
    outputSizeLine({ format: "jpg", maxWidth: 1000, maxHeight: null, cropAspect: null, sourceWidth: 2000, sourceHeight: 1125 }),
    "1000 × 563 px",
  );
});

test("graphics: capped first, then padded, so the size's own box is exact", () => {
  // An 8000 × 4500 logo for Story: cap to 1080 × 607, then pad to 9:16 → 1080 × 1920.
  const steps = stepsOf("c_limit,w_1080,h_1920,f_png,q_auto/c_pad,b_white,ar_9:16/cs_srgb");
  assert.deepEqual(plannedOutputSize(steps, { width: 8000, height: 4500 }), { width: 1080, height: 1920 });
  assert.equal(
    outputSizeLine({ format: "jpg", maxWidth: 1080, maxHeight: 1920, cropAspect: "9:16", sourceWidth: 8000, sourceHeight: 4500, graphic: true }),
    "1080 × 1920 px",
  );
  // A small logo is never enlarged: 500 × 200 padded to 4:5 at its own scale.
  assert.equal(
    outputSizeLine({ format: "png", maxWidth: 1080, maxHeight: 1350, cropAspect: "4:5", sourceWidth: 500, sourceHeight: 200, graphic: true }),
    "Comes out 500 × 625 px — your file is smaller",
  );
});

test("cover plans carry the source region the crop is cut from", () => {
  const plan = planGeometry({ op: "fill", width: 400, height: 300, gravity: "auto", enlarge: true }, { width: 8000, height: 4500 });
  assert.equal(plan.kind, "cover");
  assert.deepEqual(plan.kind === "cover" && plan.region, { width: 6000, height: 4500 });
  const aspect = planGeometry({ op: "fill", aspect: "1:1", gravity: "auto", enlarge: true }, { width: 8000, height: 4500 });
  assert.deepEqual(aspect.kind === "cover" && [aspect.region, aspect.out], [
    { width: 4500, height: 4500 },
    { width: 4500, height: 4500 },
  ]);
});

test("g_auto placement: the crop is centred on the subject, kept inside the picture", () => {
  assert.equal(autoCropOffset(8000, 2531, 2000), Math.round(2000 - 2531 / 2));
  assert.equal(autoCropOffset(8000, 2531, 6000), Math.round(6000 - 2531 / 2));
  // Never outside the picture.
  assert.equal(autoCropOffset(8000, 4500, 300), 0);
  assert.equal(autoCropOffset(8000, 4500, 7900), 3500);
  // No subject, or nothing to cut: centre, rounded down like Cloudinary.
  assert.equal(autoCropOffset(1001, 500, null), centreOffset(1001, 500));
  assert.equal(centreOffset(1001, 500), 250);
  assert.equal(autoCropOffset(500, 500, 100), 0);
  assert.deepEqual(coverOffsets({ width: 1000, height: 800 }, { width: 400, height: 800 }, "center", { x: 100, y: 400 }), { left: 300, top: 0 });
  assert.deepEqual(coverOffsets({ width: 1000, height: 800 }, { width: 400, height: 800 }, "auto", { x: 100, y: 400 }), { left: 0, top: 0 });
});

test("edge centroid: the middle of where the detail is; null on a flat picture", () => {
  const width = 20;
  const height = 10;
  const flat = new Uint8Array(width * height).fill(200);
  assert.equal(edgeCentroid(flat, width, height), null);
  const grey = new Uint8Array(flat);
  // A dark 2 × 2 block at x 14–15, y 4–5.
  for (const [x, y] of [[14, 4], [15, 4], [14, 5], [15, 5]]) grey[y * width + x] = 0;
  const found = edgeCentroid(grey, width, height)!;
  assert.ok(Math.abs(found.x - 15) < 0.6 && Math.abs(found.y - 5) < 0.6, JSON.stringify(found));
});
