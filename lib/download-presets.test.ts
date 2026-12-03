import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDownloadUrl,
  buildSizePreviewUrl,
  SIZE_PREVIEW_WIDTH,
  deliveredDownloadFormat,
  isGraphicForCrop,
  presetsForMime,
  sanitizeDownloadName,
  shapeDeliveryChain,
  type DownloadPresetSpec,
} from "./download-presets";

const CLOUD = "demo";
const PUBLIC_ID = "folder/lobby";

function preset(partial: Partial<DownloadPresetSpec> & Pick<DownloadPresetSpec, "slug" | "format">): DownloadPresetSpec {
  return {
    name: partial.name ?? partial.slug,
    slug: partial.slug,
    format: partial.format,
    max_width: partial.max_width ?? null,
    max_height: partial.max_height ?? null,
    quality: partial.quality ?? null,
    crop_aspect: partial.crop_aspect ?? null,
    transform: partial.transform,
  };
}

const base = {
  publicId: PUBLIC_ID,
  resourceType: "image",
  mime: "image/png",
  title: "Lobby Photo",
  cloudName: CLOUD,
  sourceExtension: "png",
};

test("original keeps the source extension and skips transforms", () => {
  const url = buildDownloadUrl({
    ...base,
    preset: preset({ slug: "original", format: "original", max_width: 400, quality: 50, crop_aspect: "1:1" }),
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/fl_attachment:Lobby-Photo-original/folder/lobby.png",
  );
});

test("jpg plus max width uses c_limit and never a crop", () => {
  const url = buildDownloadUrl({
    ...base,
    preset: preset({ slug: "web-large", format: "jpg", max_width: 1600, quality: 80 }),
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1600,f_png,q_80/fl_attachment:Lobby-Photo-web-large/folder/lobby.png",
  );
});

const social = preset({
  slug: "social-square",
  format: "jpg",
  max_width: 1080,
  max_height: 1080,
  quality: 85,
  crop_aspect: "1:1",
});

const story = preset({
  slug: "story",
  format: "jpg",
  max_width: 1080,
  max_height: 1920,
  quality: 85,
  crop_aspect: "9:16",
});

test("social square photo uses content-aware fill before the size limit", () => {
  const url = buildDownloadUrl({
    ...base,
    mime: "image/jpeg",
    sourceExtension: "jpg",
    preset: social,
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_fill,g_auto,ar_1:1/c_limit,w_1080,h_1080,f_jpg,q_85/fl_attachment:Lobby-Photo-social-square/folder/lobby.jpg",
  );
});

test("social square logo PNG pads on white", () => {
  const url = buildDownloadUrl({
    ...base,
    mime: "image/png",
    title: "Autumn Lake Healthcare at Norwalk",
    filename: "autumn-lake-healthcare-at-norwalk.png",
    preset: social,
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1080,h_1080,f_png,q_85/c_pad,b_white,ar_1:1/fl_attachment:Autumn-Lake-Healthcare-at-Norwalk-social-square/folder/lobby.png",
  );
  assert.equal(url?.includes("c_fill"), false);
});

test("social square SVG pads the full mark", () => {
  const url = buildDownloadUrl({
    ...base,
    mime: "image/svg+xml",
    sourceExtension: "svg",
    title: "Norwalk Wordmark",
    filename: "norwalk.svg",
    preset: social,
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1080,h_1080,f_png,q_85/c_pad,b_white,ar_1:1/fl_attachment:Norwalk-Wordmark-social-square/folder/lobby.png",
  );
});

test("a 9:16 frame fills photos and pads graphics", () => {
  const photo = buildDownloadUrl({
    ...base,
    mime: "image/jpeg",
    sourceExtension: "jpg",
    preset: story,
  });
  assert.match(photo ?? "", /c_fill,g_auto,ar_9:16\/c_limit,w_1080,h_1920,f_jpg,q_85\//);
  const logo = buildDownloadUrl({
    ...base,
    mime: "image/png",
    preset: story,
  });
  assert.match(logo ?? "", /c_limit,w_1080,h_1920,f_png,q_85\/c_pad,b_white,ar_9:16\//);
});

test("logo tag, transparency, and extreme aspect pad a JPEG", () => {
  assert.equal(isGraphicForCrop({ mime: "image/jpeg", title: "Lobby Photo" }), false);
  assert.equal(isGraphicForCrop({ mime: "image/jpeg", tags: ["Logo"] }), true);
  assert.equal(isGraphicForCrop({ mime: "image/jpeg", transparent: true }), true);
  assert.equal(isGraphicForCrop({ mime: "image/jpeg", width: 2400, height: 600 }), true);
  assert.equal(isGraphicForCrop({ mime: "image/jpeg", width: 1600, height: 1200 }), false);
  const url = buildDownloadUrl({
    ...base,
    mime: "image/jpeg",
    sourceExtension: "jpg",
    title: "Facility mark",
    tags: ["logo"],
    preset: social,
  });
  assert.match(url ?? "", /c_pad,b_white,ar_1:1\//);
});

test("webp plus quality with no size", () => {
  const url = buildDownloadUrl({
    ...base,
    preset: preset({ slug: "webp", format: "webp", quality: 70 }),
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/f_webp,q_70/fl_attachment:Lobby-Photo-webp/folder/lobby.webp",
  );
});

test("SVG and PDF reject a non-original preset and allow Original", () => {
  const web = preset({ slug: "web-large", format: "jpg", max_width: 1600, quality: 80 });
  assert.equal(buildDownloadUrl({ ...base, mime: "image/svg+xml", preset: web }), null);
  assert.equal(buildDownloadUrl({ ...base, mime: "application/pdf", sourceExtension: "pdf", preset: web }), null);
  const svg = buildDownloadUrl({
    ...base,
    mime: "image/svg+xml",
    sourceExtension: "svg",
    title: "Wordmark",
    preset: preset({ slug: "original", format: "original" }),
  });
  assert.equal(
    svg,
    "https://res.cloudinary.com/demo/image/upload/fl_attachment:Wordmark-original/folder/lobby.svg",
  );
  assert.deepEqual(
    presetsForMime(
      [preset({ slug: "original", format: "original" }), web],
      "application/pdf",
    ).map((item) => item.slug),
    ["original"],
  );
});

test("fl_attachment omits the extension on a path public id", () => {
  const id = "asset-library/unassigned/e32dc9e1-2155-4992-8ff8-087adddca6a7";
  const web = preset({ slug: "web-large", format: "jpg", max_width: 1600, quality: 80 });
  const url = buildDownloadUrl({
    publicId: `${id}.jpg`,
    resourceType: "image",
    mime: "image/jpeg",
    title: "Norwalk 4x 8",
    cloudName: "democloud",
    preset: web,
  });
  assert.equal(
    url,
    `https://res.cloudinary.com/democloud/image/upload/c_limit,w_1600,f_jpg,q_80/fl_attachment:Norwalk-4x-8-web-large/${id}.jpg`,
  );
  const attachment = url?.match(/fl_attachment:([^/]+)/)?.[1] ?? "";
  assert.equal(attachment.includes("."), false);

  const original = buildDownloadUrl({
    publicId: id,
    resourceType: "image",
    mime: "image/jpeg",
    title: "Norwalk 4x 8",
    cloudName: "democloud",
    sourceExtension: "jpg",
    preset: preset({ slug: "original", format: "original" }),
  });
  assert.equal(
    original,
    `https://res.cloudinary.com/democloud/image/upload/fl_attachment:Norwalk-4x-8-original/${id}.jpg`,
  );

  const social = buildDownloadUrl({
    publicId: id,
    resourceType: "image",
    mime: "image/jpeg",
    title: "Norwalk 4x 8",
    cloudName: "democloud",
    preset: preset({
      slug: "social-square",
      format: "jpg",
      max_width: 1080,
      max_height: 1080,
      quality: 85,
      crop_aspect: "1:1",
    }),
  });
  assert.match(social ?? "", /c_fill,g_auto,ar_1:1\/c_limit,w_1080,h_1080,f_jpg,q_85\/fl_attachment:Norwalk-4x-8-social-square\//);

  const email = buildDownloadUrl({
    publicId: id,
    resourceType: "image",
    mime: "image/jpeg",
    title: "Norwalk 4x 8",
    cloudName: "democloud",
    preset: preset({ slug: "email-small", format: "jpg", max_width: 800, quality: 75 }),
  });
  assert.equal(
    email,
    `https://res.cloudinary.com/democloud/image/upload/c_limit,w_800,f_jpg,q_75/fl_attachment:Norwalk-4x-8-email-small/${id}.jpg`,
  );
});

test("inline delivery omits fl_attachment", () => {
  const url = buildDownloadUrl({
    ...base,
    attachment: false,
    preset: preset({ slug: "web-large", format: "jpg", max_width: 1600, quality: 80 }),
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1600,f_png,q_80/folder/lobby.png",
  );
  assert.equal(url?.includes("fl_attachment"), false);
  const original = buildDownloadUrl({
    ...base,
    attachment: false,
    preset: preset({ slug: "original", format: "original" }),
  });
  assert.equal(original, "https://res.cloudinary.com/demo/image/upload/folder/lobby.png");
});

test("shaped sizes crop first and do not enlarge a small file", () => {
  const cases: { slug: string; aspect: string; w: number; h: number; chain: string }[] = [
    { slug: "social-4-5", aspect: "4:5", w: 1080, h: 1350, chain: "c_lfill,g_auto,w_1080,h_1350/f_jpg,q_auto/cs_srgb" },
    { slug: "story", aspect: "9:16", w: 1080, h: 1920, chain: "c_lfill,g_auto,w_1080,h_1920/f_jpg,q_auto/cs_srgb" },
    { slug: "link", aspect: "1200:630", w: 1200, h: 630, chain: "c_lfill,g_auto,w_1200,h_630/f_jpg,q_auto/cs_srgb" },
  ];
  for (const row of cases) {
    const url = buildDownloadUrl({
      ...base,
      mime: "image/jpeg",
      sourceExtension: "jpg",
      width: 523,
      height: 337,
      preset: preset({
        slug: row.slug,
        format: "jpg",
        max_width: row.w,
        max_height: row.h,
        crop_aspect: row.aspect,
        transform: row.chain,
      }),
    });
    assert.match(url ?? "", new RegExp(`c_fill,g_auto,ar_${row.aspect}/c_limit,w_${row.w},h_${row.h},f_jpg`));
    assert.equal(url?.includes("c_lfill"), false);
    assert.equal(url?.includes("c_scale"), false);
  }
  assert.equal(
    shapeDeliveryChain("c_lfill,g_auto,w_1080,h_1350/f_jpg,q_auto/cs_srgb", "4:5", false),
    "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb",
  );
});

test("transparent sources stay PNG and opaque photos stay JPG", () => {
  const rows: { mime: string; transparent?: boolean; format: "jpg" | "png"; expect: "jpg" | "png" }[] = [
    { mime: "image/jpeg", format: "jpg", expect: "jpg" },
    { mime: "image/jpeg", transparent: true, format: "jpg", expect: "png" },
    { mime: "image/png", format: "jpg", expect: "png" },
    { mime: "image/png", transparent: false, format: "jpg", expect: "jpg" },
    { mime: "image/svg+xml", format: "jpg", expect: "png" },
    { mime: "image/jpeg", format: "png", expect: "png" },
  ];
  for (const row of rows) {
    assert.equal(
      deliveredDownloadFormat(row.format, row.mime, row.transparent).format,
      row.expect,
      `${row.mime} ${row.transparent}`,
    );
  }
  const limited = buildDownloadUrl({
    ...base,
    mime: "image/png",
    transparent: true,
    preset: preset({
      slug: "small-preview",
      format: "jpg",
      max_width: 640,
      max_height: 640,
      transform: "c_limit,w_640,h_640/f_jpg,q_auto/cs_srgb",
    }),
  });
  assert.match(limited ?? "", /c_limit,w_640,h_640\/f_png,q_auto\/cs_srgb\//);
  assert.match(limited ?? "", /\.png$/);
  assert.equal(limited?.includes("c_scale"), false);
});

test("a size preview uses the download chain plus a display cap", () => {
  const jpeg = { ...base, mime: "image/jpeg", sourceExtension: "jpg" };
  const preset = {
    name: "Social 4:5",
    slug: "social-4-5",
    format: "jpg" as const,
    max_width: 1080,
    max_height: 1350,
    quality: null,
    crop_aspect: "4:5",
    transform: "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb",
  };
  const download = buildDownloadUrl({ ...jpeg, preset });
  const preview = buildSizePreviewUrl({ ...jpeg, preset }, SIZE_PREVIEW_WIDTH);
  assert.ok(download);
  assert.equal(preview?.includes("fl_attachment"), false);
  const chain = "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb";
  assert.ok(download?.includes(`${chain}/fl_attachment:`));
  assert.ok(preview?.includes(`${chain}/c_limit,w_240/`));
  const png = buildSizePreviewUrl({ ...base, preset }, 240);
  // PNG is a graphic: capped first, then padded (lib/download-presets.ts orderAspectAndCap).
  assert.match(png ?? "", /c_limit,w_1080,h_1350,f_png,q_auto\/c_pad,b_white,ar_4:5\/cs_srgb\/c_limit,w_240\//);
});

test("filename sanitization collapses spaces and caps length", () => {
  assert.equal(sanitizeDownloadName("Hello   World!!!", "original"), "Hello-World-original");
  assert.equal(sanitizeDownloadName("  café  photo ", "email-small"), "cafe-photo-email-small");
  assert.equal(sanitizeDownloadName("a_b  c", "web-large"), "a_b-c-web-large");
  const long = sanitizeDownloadName("A".repeat(200), "social-square");
  assert.ok(long.length <= 80);
  assert.ok(long.endsWith("-social-square"));
  assert.match(long, /^[A-Za-z0-9_-]+$/);
});
