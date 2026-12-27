import assert from "node:assert/strict";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import { parseDeliveryUrl } from "./cloudinary-url";
import { audienceOf, mediaTokenKey, verifyMediaToken } from "./media-token";

// `tsx --test` does not load scripts/register-server-only.mjs. Stub the marker before the
// server modules are imported (inside the tests, since tsx compiles to CommonJS).
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (request: string, parent: NodeJS.Module | null | undefined, isMain: boolean, options?: object) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

process.env.CLOUDINARY_API_SECRET = "test-secret";
process.env.CLOUDINARY_CLOUD_NAME = "democloud";

const KEY = mediaTokenKey("a-long-test-secret-value")!;
const IN_R2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLOUD_ONLY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UNKNOWN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const STORAGE_ONLY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const R2_KEY = "originals/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/ffffffff-ffff-4fff-8fff-ffffffffffff";

const url = (id: string, ext = "jpg") => `https://res.cloudinary.com/democloud/image/upload/v1700000000/asset-library/x/${id}.${ext}`;

const ROWS = [
  { id: IN_R2, cloudinary_public_id: `asset-library/x/${IN_R2}`, original_storage: "r2", original_storage_path: R2_KEY, original_bytes: "41000000" },
  { id: CLOUD_ONLY, cloudinary_public_id: `asset-library/x/${CLOUD_ONLY}`, original_storage: null, original_storage_path: null },
  { id: STORAGE_ONLY, cloudinary_public_id: `storage-only/${STORAGE_ONLY}`, original_storage: "r2", original_storage_path: R2_KEY, original_bytes: "30000000" },
];

async function load() {
  const delivery = await import("./media-delivery");
  const server = await import("./media-server");
  return { ...delivery, ...server };
}

function item(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    cloudinary_url: url(id),
    cloudinary_public_id: `asset-library/x/${id}`,
    mime_type: "image/jpeg",
    filename: `${id}.jpg`,
    status: "approved",
    ...extra,
  };
}

function token(link: string) {
  assert.ok(link.startsWith("/api/media/"), link);
  const payload = verifyMediaToken(link.slice("/api/media/".length), KEY);
  assert.ok(payload, link);
  return payload;
}

test("not-configured backend (no R2: dev and tests): links keep the old string format; nothing fetches them", async () => {
  const { presentForClient, CLOUDINARY_MEDIA, mediaDeliveryFor } = await load();
  const before = presentForClient("viewer", item(IN_R2));
  const after = presentForClient("viewer", item(IN_R2), mediaDeliveryFor({ backend: "cloudinary", rows: ROWS, key: KEY }));
  assert.deepEqual(after, before);
  assert.equal(mediaDeliveryFor({ backend: "cloudinary", key: KEY }), CLOUDINARY_MEDIA);
  // Unsigned: Cloudinary signing is gone (Nov 22, 2026), even with CLOUDINARY_API_SECRET set.
  for (const link of Object.values(after.media)) {
    assert.ok(parseDeliveryUrl(link), link);
    assert.doesNotMatch(link, /\/s--[A-Za-z0-9_-]{8,32}--\//, link);
  }
  assert.equal(after.media.grid, url(IN_R2).replace("/upload/", "/upload/t_almdam_grid/"));
});

test("R2 backend: files with an R2 original get signed engine links for the role; the chain is unchanged", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY });
  const shown = presentForClient("viewer", item(IN_R2), media);
  const cloudinary = presentForClient("viewer", item(IN_R2));
  for (const variant of ["grid", "detail", "full", "core", "review", "original"] as const) {
    const payload = token(shown.media[variant]);
    assert.equal(payload.a, IN_R2);
    assert.deepEqual(audienceOf(payload), { kind: "role", role: "viewer" });
    // Same transform as the Cloudinary link, signature aside.
    assert.equal(payload.u, cloudinary.media[variant].replace(/\/s--[A-Za-z0-9_-]+--/, ""), variant);
  }
  assert.equal(JSON.stringify(shown).includes(R2_KEY), false, "the storage key never leaves the server");
});

test("R2 backend: files without an R2 original, videos, and huge originals get no picture (file-type card), never a Cloudinary link", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({
    backend: "r2",
    rows: [...ROWS, { id: UNKNOWN, cloudinary_public_id: `asset-library/x/${UNKNOWN}`, original_storage: "r2", original_storage_path: R2_KEY, original_bytes: String(400 * 1024 * 1024) }],
    key: KEY,
  });
  for (const shown of [
    presentForClient("viewer", item(CLOUD_ONLY), media),
    presentForClient("viewer", item(IN_R2, { mime_type: "video/mp4", cloudinary_url: url(IN_R2, "mp4") }), media),
    presentForClient("viewer", item(UNKNOWN), media),
  ]) {
    for (const [name, link] of Object.entries(shown.media)) assert.equal(link, "", `${name}: ${link}`);
    assert.doesNotMatch(JSON.stringify(shown.media), /cloudinary\.com/);
  }
});

test("R2 backend: an older version, or a file the page knows nothing about, still gets an engine link (the route re-checks the version)", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY });
  const version = presentForClient(
    "approver",
    { ...item("99999999-9999-4999-8999-999999999999"), asset_id: IN_R2, cloudinary_url: url("older-version"), cloudinary_public_id: "asset-library/x/older-version" },
    media,
  );
  assert.equal(token(version.media.detail).a, IN_R2, "versions are looked up under their asset");
  const unknown = presentForClient("viewer", item(UNKNOWN), mediaDeliveryFor({ backend: "r2", rows: [], key: KEY }));
  assert.equal(token(unknown.media.grid).a, UNKNOWN);
});

test("R2 backend: restricted and guest views carry the marked chain to the engine", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY });
  const restricted = presentForClient("viewer", item(IN_R2, { status: "restricted", restriction_reason: "release_expired" }), media);
  assert.match(token(restricted.media.detail).u, /fl_tiled/);
  assert.equal(restricted.media.original, "");
  // Guests get the same mark as restricted files (item 8), drawn by the engine: since Oct 27, 2026
  // (item 9) the tiled tree plus "Autumn Lake" tiled, never the old centred text line.
  const guest = presentForClient("guest", item(IN_R2), media);
  assert.match(token(guest.media.grid).u, /fl_tiled/);
  assert.match(token(guest.media.grid).u, /l_text:Arial_\d+_bold:Autumn%20Lake,[^/]*fl_tiled/);
  assert.doesNotMatch(token(guest.media.grid).u, /Preview%20only|g_center/);
  assert.equal(guest.media.original, "");
  const approver = presentForClient("approver", item(IN_R2, { status: "restricted", restriction_reason: "manual" }), media);
  assert.doesNotMatch(token(approver.media.detail).u, /l_/);
});

test("R2 backend: a file kept only in storage gets real previews; without the engine it stays empty", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const stored = { ...item(STORAGE_ONLY), cloudinary_url: "", cloudinary_public_id: `storage-only/${STORAGE_ONLY}`, mime_type: "application/pdf", filename: "big.pdf" };
  const on = presentForClient("viewer", stored, mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY }));
  assert.equal(on.cloudinary_url, "");
  assert.match(token(on.media.grid).u, /storage-only\//);
  assert.match(token(on.media.grid).u, /t_almdam_grid/, "PDFs are drawn as pictures (f_auto in the grid size)");
  const off = presentForClient("viewer", stored);
  assert.equal(off.media.grid, "");
  const unknownStore = presentForClient("viewer", stored, mediaDeliveryFor({ backend: "r2", rows: [], key: KEY }));
  assert.equal(unknownStore.media.grid, "", "no engine and no Cloudinary copy: still nothing");
});

test("links for redirects are short-lived, AI apps get absolute links, and email logos never expire", async () => {
  const { mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY });
  const ref = { assetId: IN_R2, mime: "image/jpeg" };
  const download = url(IN_R2).replace("/upload/", "/upload/c_limit,w_1200/f_jpg,q_auto/fl_attachment:File-email-header/");
  const now = Math.floor(Date.now() / 1000);
  const link = token(media.url(download, ref, { audience: { kind: "link" } }));
  assert.ok(link.x! - now <= 600 && link.x! - now > 590);
  const hours = token(media.url(download, ref, { audience: { kind: "link" }, lifetime: "view" }));
  assert.ok(hours.x! - now >= 6 * 3600);
  const ai = media.withOrigin("https://assets.autumnlakemarketing.com/").url(download, ref, { audience: { kind: "role", role: "viewer" } });
  assert.match(ai, /^https:\/\/assets\.autumnlakemarketing\.com\/api\/media\//);
  const publicLink = media.url(download, ref, { audience: { kind: "public" }, absolute: true });
  const payload = verifyMediaToken(publicLink.slice(publicLink.indexOf("/api/media/") + "/api/media/".length), KEY);
  assert.equal(payload?.x, null);
  assert.equal(media.url("", ref, { audience: { kind: "link" } }), "");
  assert.equal(media.url("/brand/logo-stacked.png", ref, { audience: { kind: "link" } }), "/brand/logo-stacked.png", "local files pass through");
});

test("a chain the engine does not know gets no link at all (no Cloudinary fallback)", async () => {
  const { mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY });
  const blurred = url(IN_R2).replace("/upload/", "/upload/e_blur:300/");
  assert.equal(media.usesEngine(blurred, { assetId: IN_R2, mime: "image/jpeg" }), false);
  assert.equal(media.url(blurred, { assetId: IN_R2, mime: "image/jpeg" }, { audience: { kind: "link" } }), "");
  assert.equal(mediaDeliveryFor({ backend: "r2", rows: ROWS, key: null }).usesEngine(url(IN_R2), { assetId: IN_R2, mime: "image/jpeg" }), false, "no secret, no engine");
});

const ENGINE_ONLY = "abababab-abab-4bab-8bab-abababababab";
const ENGINE_ONLY_KEY = "originals/abababab-abab-4bab-8bab-abababababab/12121212-1212-4212-8212-121212121212";

function engineOnlyItem() {
  return {
    id: ENGINE_ONLY,
    cloudinary_url: `https://res.cloudinary.com/democloud/image/upload/r2/${ENGINE_ONLY}.png`,
    cloudinary_public_id: `r2/${ENGINE_ONLY}`,
    mime_type: "image/png",
    filename: "logo.png",
    status: "approved",
  };
}

const ENGINE_ONLY_ROW = {
  id: ENGINE_ONLY,
  cloudinary_public_id: `r2/${ENGINE_ONLY}`,
  original_storage: "r2",
  original_storage_path: ENGINE_ONLY_KEY,
  original_bytes: "400000",
};

test("a file kept only in R2 (r2/<slot>): every picture is an engine link, sizes are offered", async () => {
  const { presentForClient, mediaDeliveryFor } = await load();
  const media = mediaDeliveryFor({ backend: "r2", rows: [ENGINE_ONLY_ROW], key: KEY });
  const shown = presentForClient("viewer", engineOnlyItem(), media);
  for (const name of ["grid", "detail", "full", "review"] as const) {
    const payload = token(shown.media[name]);
    assert.match(payload.u, new RegExp(`/image/upload/.+/r2/${ENGINE_ONLY}\\.png$`), name);
  }
  assert.equal(media.originalOnly(engineOnlyItem()), false, "download sizes come from the engine");
  // A guest's marked preview is drawn by the engine too.
  const guest = presentForClient("guest", engineOnlyItem(), media);
  assert.match(token(guest.media.grid).u, /fl_tiled/);
});

test("engine switched back off: an r2/ file has no Cloudinary picture to fall back to (no URL, Original only)", async () => {
  const { presentForClient, CLOUDINARY_MEDIA } = await load();
  const shown = presentForClient("viewer", engineOnlyItem(), CLOUDINARY_MEDIA);
  assert.equal(shown.cloudinary_url, "");
  assert.equal(shown.media.grid, "");
  assert.equal(shown.media.detail, "");
  assert.equal(CLOUDINARY_MEDIA.originalOnly(engineOnlyItem()), true);
  // Ordinary Cloudinary files are untouched.
  assert.equal(CLOUDINARY_MEDIA.originalOnly(item(CLOUD_ONLY)), false);
  assert.equal(CLOUDINARY_MEDIA.originalOnly({ cloudinary_public_id: `storage-only/${STORAGE_ONLY}`, cloudinary_url: "" }), true);
  assert.equal(presentForClient("viewer", item(CLOUD_ONLY), CLOUDINARY_MEDIA).media.grid, url(CLOUD_ONLY).replace("/upload/", "/upload/t_almdam_grid/"));
});

test("server reads of an r2/ file with the engine off are a plain 404, never a Cloudinary fetch", async () => {
  const { CLOUDINARY_MEDIA } = await load();
  const { fetchMedia } = await import("./media-fetch");
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched++;
    return new Response("unexpected", { status: 200 });
  }) as typeof fetch;
  try {
    const res = await fetchMedia(CLOUDINARY_MEDIA, engineOnlyItem().cloudinary_url.replace("/upload/", "/upload/c_limit,w_400/"), {
      assetId: ENGINE_ONLY,
      mime: "image/png",
    });
    assert.equal(res.status, 404);
    assert.equal(fetched, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a Vercel deployment missing R2 or the signing secret gets no picture, never a Cloudinary link", async () => {
  const { presentForClient, CLOUDINARY_MEDIA } = await load();
  const before = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    const shown = presentForClient("viewer", item(IN_R2), CLOUDINARY_MEDIA);
    for (const [name, link] of Object.entries(shown.media)) assert.equal(link, "", name);
    assert.doesNotMatch(JSON.stringify(shown), /res\.cloudinary\.com\/[^"]*s--/);
  } finally {
    if (before === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = before;
  }
});

test("a Cloudinary URL the delivery parser does not know is never handed out", async () => {
  const { mediaDeliveryFor, CLOUDINARY_MEDIA } = await load();
  const odd = "https://res.cloudinary.com/democloud/image/private/s--abcdefgh--/v1/x";
  for (const media of [mediaDeliveryFor({ backend: "r2", rows: ROWS, key: KEY }), CLOUDINARY_MEDIA]) {
    assert.equal(media.url(odd, { assetId: IN_R2, mime: "image/jpeg" }, { audience: { kind: "link" } }), "");
  }
  assert.equal(CLOUDINARY_MEDIA.url("/brand/logo.png", { assetId: null, mime: "image/png" }, { audience: { kind: "link" } }), "/brand/logo.png");
});
