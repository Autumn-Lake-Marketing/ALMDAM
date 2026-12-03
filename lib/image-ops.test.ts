import assert from "node:assert/strict";
import test from "node:test";
import { NAMED_TRANSFORM_DEFS, WATERMARK_TEXT_SHADES, protectedMarkChain, watermarkOverlayId } from "./cloudinary";
import {
  ENGINE_VERSION,
  attachmentNameOf,
  canonicalJob,
  chainHasMark,
  derivedObjectKey,
  derivedPrefix,
  engineMime,
  ensureDerived,
  isIdentityChain,
  memoryDerivedStore,
  parseCloudinaryChain,
  parseDeliveryParts,
  sourceHash,
} from "./image-ops";
import { auditedTransforms } from "./media-transform-audit";
import { isDerivedKey, isDerivedPrefix, isR2Key, isStoredObjectKey } from "./r2-plan";

test("every transform the app builds parses for the engine", () => {
  const rows = auditedTransforms();
  assert.ok(rows.length >= 80, `audit list has ${rows.length} rows`);
  for (const row of rows) {
    const parts = parseDeliveryParts(row.url);
    assert.ok(parts, row.name);
    if (isIdentityChain(parts.chain)) continue;
    assert.ok(parseCloudinaryChain(parts.chain, { mime: row.mime, extension: parts.extension }), `${row.name}: ${parts.chain}`);
  }
});

test("named transforms here match the ones registered in Cloudinary", () => {
  for (const [name, def] of Object.entries(NAMED_TRANSFORM_DEFS)) {
    const named = parseCloudinaryChain(`t_${name}`, { mime: "image/jpeg", extension: "jpg" });
    const spelled = parseCloudinaryChain(def, { mime: "image/jpeg", extension: "jpg" });
    assert.deepEqual(named, spelled, name);
  }
});

test("the tiled mark is the light tree overlay the app draws", () => {
  const job = parseCloudinaryChain(
    `l_${watermarkOverlayId()},e_colorize:100,co_rgb:ffffff,fl_relative,w_0.12,o_22,a_-30,x_17,y_3,fl_tiled`,
    { mime: "image/jpeg", extension: "jpg" },
  );
  assert.deepEqual(job?.steps, [{ op: "logo-tile", x: 17, y: 3, widthPercent: 12, opacity: 22, angle: -30 }]);
});

test("the stronger protected mark (item 9) parses: a grey tree and three tiled text shades", () => {
  const chain = `c_limit,w_1200,q_auto:low/${protectedMarkChain("asset-a")}`;
  const job = parseCloudinaryChain(chain, { mime: "image/jpeg", extension: "jpg" });
  assert.ok(job, "the engine draws every layer, so R2-only files get the same mark");
  const [, tree, ...texts] = job.steps;
  assert.equal(tree.op, "logo-tile");
  assert.equal(tree.op === "logo-tile" && tree.color, "9ca3af");
  assert.equal(tree.op === "logo-tile" && tree.opacity, 60);
  assert.deepEqual(
    texts.map((step) => (step.op === "text" ? [step.text, step.color, step.tiled, step.angle] : null)),
    WATERMARK_TEXT_SHADES.map((shade) => ["Autumn Lake", shade.color, true, -30]),
  );
  // A partial recolour would blend; the engine leaves that chain to Cloudinary.
  assert.equal(
    parseCloudinaryChain(`l_${watermarkOverlayId()},e_colorize:40,co_rgb:9ca3af,fl_relative,w_0.12,o_60,a_-30,fl_tiled`, { mime: "image/jpeg", extension: "jpg" }),
    null,
  );
});

test("delivery URLs split into cloud, chain, public id, and extension", () => {
  const parts = parseDeliveryParts(
    "https://res.cloudinary.com/democloud/image/upload/s--abcdEFGH--/c_limit,w_1200/fl_attachment:A-file/v17/asset-library/x/abc.jpg",
  );
  assert.deepEqual(parts, {
    cloudName: "democloud",
    resourceType: "image",
    chain: "c_limit,w_1200/fl_attachment:A-file",
    publicId: "asset-library/x/abc",
    extension: "jpg",
  });
  assert.equal(parseDeliveryParts("https://res.cloudinary.com/demo/image/upload/asset-library/x/abc.png")?.chain, "");
  assert.equal(parseDeliveryParts("https://example.com/image.png"), null);
  assert.equal(attachmentNameOf("c_limit,w_10/fl_attachment:A-file"), "A-file");
  assert.equal(attachmentNameOf("c_limit,w_10"), null);
});

test("formats: f_ wins, f_auto is WebP, otherwise the URL extension, and fl_png8 forces PNG", () => {
  const fmt = (chain: string, ext: string | null, mime = "image/jpeg") => parseCloudinaryChain(chain, { mime, extension: ext })?.format;
  assert.equal(fmt("c_limit,w_10,f_jpg/f_png", "jpg"), "png");
  assert.equal(fmt("t_almdam_grid", "png"), "webp");
  assert.equal(fmt("c_limit,w_1200", "png"), "png");
  assert.equal(fmt("c_limit,w_1200", "jpg"), "jpg");
  assert.equal(fmt("c_limit,w_1200", "tif", "image/tiff"), "jpg");
  assert.equal(fmt("c_limit,w_1200", "pdf", "application/pdf"), "png");
  assert.equal(fmt("fl_png8,f_jpg", "jpg"), "png");
  assert.equal(parseCloudinaryChain("fl_png8,f_png", { mime: "image/png", extension: "png" })?.palette, true);
  assert.equal(parseCloudinaryChain("c_limit,w_10,f_png,fl_png32", { mime: "image/png", extension: "png" })?.palette, false);
});

test("quality, density, and page tokens", () => {
  const job = parseCloudinaryChain("pg_2,c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb", { mime: "application/pdf", extension: "pdf" });
  assert.equal(job?.quality, 95);
  assert.equal(job?.dpi, 300);
  assert.equal(job?.page, 2);
  assert.equal(parseCloudinaryChain("c_limit,w_10,q_auto:low", { mime: "image/jpeg", extension: "jpg" })?.quality, 55);
  assert.equal(parseCloudinaryChain("c_limit,w_10,q_auto:good", { mime: "image/jpeg", extension: "jpg" })?.quality, 80);
  assert.equal(parseCloudinaryChain("c_limit,w_10,q_101", { mime: "image/jpeg", extension: "jpg" }), null);
});

test("text marks: each l_text layer is its own step, in Cloudinary's order", () => {
  const job = parseCloudinaryChain(
    "c_limit,w_1600,f_jpg/l_text:Arial_42_bold:Autumn%20Lake,co_rgb:ffffff,e_outline:outer:10:0,o_90,g_south_east,x_24,y_24/l_text:Arial_36_bold:Autumn%20Lake,co_rgb:1c1917,o_90,g_south_east,x_24,y_24",
    { mime: "image/jpeg", extension: "jpg" },
  );
  assert.deepEqual(job?.steps.slice(1), [
    { op: "text", text: "Autumn Lake", size: 42, bold: true, color: "ffffff", outline: 10, opacity: 90, gravity: "se", x: 24, y: 24, angle: 0, tiled: false },
    { op: "text", text: "Autumn Lake", size: 36, bold: true, color: "1c1917", outline: 0, opacity: 90, gravity: "se", x: 24, y: 24, angle: 0, tiled: false },
  ]);
  // Full cover: tilted and tiled; guest preview: centred.
  const cover = parseCloudinaryChain(
    "c_limit,w_1600/l_text:Arial_72_bold:Hi,co_rgb:ffffff,e_outline:outer:10:0,o_55,a_-30,fl_tiled/l_text:Arial_64_bold:Hi,co_rgb:1c1917,o_55,a_-30,fl_tiled",
    { mime: "image/jpeg", extension: "jpg" },
  );
  assert.deepEqual(
    cover?.steps.slice(1).map((step) => step.op === "text" && [step.size, step.angle, step.tiled, step.gravity, step.opacity]),
    [
      [72, -30, true, "center", 55],
      [64, -30, true, "center", 55],
    ],
  );
  const plain = parseCloudinaryChain("c_limit,w_10/l_text:Arial_20:Hello", { mime: "image/jpeg", extension: "jpg" });
  assert.deepEqual(plain?.steps.at(-1), {
    op: "text", text: "Hello", size: 20, bold: false, color: "000000", outline: 0, opacity: 100, gravity: "center", x: 0, y: 0, angle: 0, tiled: false,
  });
  // Anything the engine does not draw keeps the URL on Cloudinary.
  for (const layer of [
    "l_text:Arial_20:Hi,e_outline:inner:5",
    "l_text:Arial_20:Hi,e_outline:outer:5:30",
    "l_text:Arial_20:Hi,b_rgb:ffffff",
    "l_text:Arial_20_bold_italic:Hi",
    "l_text:Arial_20:Hi,g_north",
  ]) {
    assert.equal(parseCloudinaryChain(`c_limit,w_10/${layer}`, { mime: "image/jpeg", extension: "jpg" }), null, layer);
  }
  assert.equal(chainHasMark("c_limit,w_1/l_text:Arial_10:x"), true);
  assert.equal(chainHasMark("c_limit,w_1"), false);
});

test("anything the engine does not implement stays on Cloudinary", () => {
  const refuse = [
    "so_0,f_jpg",
    "e_blur:300",
    "c_thumb,w_100",
    "w_100",
    "c_limit,w_100,r_max",
    "l_some:other:image,fl_relative,w_0.10",
    "c_limit,w_100/../x",
    "co_rgb:ff0000",
    "c_limit,w_99999",
  ];
  for (const chain of refuse) {
    assert.equal(parseCloudinaryChain(chain, { mime: "image/jpeg", extension: "jpg" }), null, chain);
  }
});

test("engine file types: images and PDFs, not videos, HEIC, or BMP", () => {
  assert.equal(engineMime("image/jpeg"), true);
  assert.equal(engineMime("image/svg+xml"), true);
  assert.equal(engineMime("application/pdf"), true);
  assert.equal(engineMime("image/tiff"), true);
  assert.equal(engineMime("video/mp4"), false);
  assert.equal(engineMime("image/heic"), false);
  assert.equal(engineMime("image/bmp"), false);
  assert.equal(engineMime("application/zip"), false);
});

test("identity chains serve the stored file", () => {
  assert.equal(isIdentityChain(""), true);
  assert.equal(isIdentityChain("fl_attachment:Name-original"), true);
  assert.equal(isIdentityChain("cs_srgb/fl_attachment:Name"), true);
  assert.equal(isIdentityChain("f_png"), false);
});

test("derived keys: one per original and job, opaque, and recognised by the R2 key checks", () => {
  const key = "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const job = parseCloudinaryChain("t_almdam_grid", { mime: "image/jpeg", extension: "jpg" })!;
  const a = derivedObjectKey(sourceHash(key), job);
  assert.equal(a, derivedObjectKey(sourceHash(key), structuredClone(job)));
  assert.ok(a.startsWith(derivedPrefix(key)));
  assert.match(a, /^derived\/[0-9a-f]{40}\/[0-9a-f]{64}\.webp$/);
  assert.equal(a.includes("aaaa"), false);
  assert.notEqual(a, derivedObjectKey(sourceHash(key), { ...job, quality: 81 }));
  assert.notEqual(a, derivedObjectKey(sourceHash(`${key}x`), job));
  assert.equal(isDerivedKey(a), true);
  assert.equal(isStoredObjectKey(a), true);
  assert.equal(isR2Key(a), false);
  assert.equal(isDerivedPrefix(derivedPrefix(key)), true);
  assert.equal(isDerivedKey("derived/../originals/x"), false);
  assert.match(canonicalJob(job), new RegExp(`"e":${ENGINE_VERSION}`));
});

test("cache: the first request makes a derivative, later ones reuse it, and a burst makes it once", async () => {
  const store = memoryDerivedStore();
  let made = 0;
  const produce = async () => {
    made++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { bytes: Buffer.from("pixels"), contentType: "image/webp" };
  };
  const key = `derived/${"a".repeat(40)}/${"b".repeat(64)}.webp`;
  const burst = await Promise.all([ensureDerived(store, key, produce), ensureDerived(store, key, produce), ensureDerived(store, key, produce)]);
  assert.equal(made, 1);
  assert.deepEqual(burst.map((r) => r.cache).sort(), ["miss", "miss", "miss"]);
  const again = await ensureDerived(store, key, produce);
  assert.equal(again.cache, "hit");
  assert.equal(made, 1);
  assert.equal(store.puts, 1);
  assert.deepEqual(store.keys(), [key]);
});

test("cache: a failed make is not stored and the next request tries again", async () => {
  const store = memoryDerivedStore();
  const key = `derived/${"c".repeat(40)}/${"d".repeat(64)}.jpg`;
  await assert.rejects(ensureDerived(store, key, async () => Promise.reject(new Error("decode"))));
  assert.equal(store.puts, 0);
  const ok = await ensureDerived(store, key, async () => ({ bytes: Buffer.from("x"), contentType: "image/jpeg" }));
  assert.equal(ok.cache, "miss");
});
