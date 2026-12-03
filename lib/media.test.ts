import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import path from "node:path";
import { buildMediaUrls, EMPTY_MEDIA, type MediaUrls } from "./media";
import { parseDeliveryUrl } from "./cloudinary-url";

// `tsx --test` does not load scripts/register-server-only.mjs. Stub the marker before
// lib/media-server.ts is imported.
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (request: string, parent: NodeJS.Module | null | undefined, isMain: boolean, options?: object) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

const URL_ORIGINAL = "https://res.cloudinary.com/demo/image/upload/v1700000000/asset-library/unassigned/abc.jpg";
/** Stand-in for the page's link maker (the engine's signed /api/media link in production). */
const LINKED = "#linked";
const sign = (url: string) => `${url}${LINKED}`;
const isLinked = (url: string) => url.endsWith(LINKED);
/** Cloudinary signing is gone (Nov 22, 2026): no URL ever carries an `s--…--` component. */
const hasSignature = (url: string) => /\/s--[A-Za-z0-9_-]{8,32}--\//.test(url);

function cloudinaryUrls(media: MediaUrls): string[] {
  return Object.values(media).filter((url) => url.includes("res.cloudinary.com"));
}

test("buildMediaUrls links every variant; a video plays its preview, else a playable original", () => {
  const media = buildMediaUrls({ url: URL_ORIGINAL, mime: "image/jpeg", filename: "abc.jpg", clean: true }, sign);
  assert.equal(cloudinaryUrls(media).length, 7); // gridLarge too (Nov 12 speed list, item 4)
  for (const url of cloudinaryUrls(media)) assert.equal(isLinked(url), true, url);
  assert.match(media.grid, /\/t_almdam_grid\//);
  assert.match(media.full, /\/c_limit,w_2560,f_auto,q_auto:good\//);
  // A picture's stored original never reaches a page: `original` is the full-size preview.
  assert.equal(media.original, media.full);
  for (const url of cloudinaryUrls(media)) assert.ok(parseDeliveryUrl(url)?.transformation, `${url} carries a transformation`);
  const video = buildMediaUrls({ url: URL_ORIGINAL.replace(".jpg", ".mp4").replace("/image/", "/video/"), mime: "video/mp4", clean: true }, sign);
  // The 720p preview when the link maker makes its link (it does here: every URL is linked).
  assert.match(video.original, /\/vc_h264,ac_aac,sp_almdam_720\/.*\.mp4#linked$/);
  // No preview yet (the engine link answers ""): the original when a browser may play it, else nothing.
  const noPreview = (url: string) => (url.includes("sp_almdam_720") ? "" : sign(url));
  const mp4 = URL_ORIGINAL.replace(".jpg", ".mp4").replace("/image/", "/video/");
  assert.equal(buildMediaUrls({ url: mp4, mime: "video/mp4", clean: true }, noPreview).original, sign(mp4));
  const avi = URL_ORIGINAL.replace(".jpg", ".avi").replace("/image/", "/video/");
  assert.equal(buildMediaUrls({ url: avi, mime: "video/x-msvideo", clean: true }, noPreview).original, "");
  // A marked view never plays.
  assert.equal(buildMediaUrls({ url: mp4, mime: "video/mp4", clean: false }, sign).original, "");
});

test("buildMediaUrls gives no original for a marked view", () => {
  const media = buildMediaUrls({ url: URL_ORIGINAL, mime: "image/jpeg", clean: false }, sign);
  assert.equal(media.original, "");
  assert.equal(isLinked(media.detail), true);
});

test("buildMediaUrls rasterizes print files and passes non-Cloudinary URLs through", () => {
  const pdf = buildMediaUrls(
    { url: URL_ORIGINAL.replace(".jpg", ".pdf"), mime: "application/pdf", filename: "a.pdf", clean: true },
    sign,
  );
  // f_auto is written after the named grid transform, which Cloudinary would otherwise ignore (Fix A).
  assert.match(pdf.grid, /t_almdam_grid\/f_auto\/v1700000000\//);
  assert.match(pdf.detail, /t_almdam_detail\/f_auto\/v1700000000\//);
  assert.equal(pdf.grid.includes("f_png"), false);
  const local = buildMediaUrls({ url: "/brand/logo.png", mime: "image/png", clean: true }, sign);
  assert.equal(local.grid, "/brand/logo.png");
  assert.deepEqual(buildMediaUrls({ url: "", mime: "image/png", clean: true }, sign), EMPTY_MEDIA);
});

test("presentForClient: role decides clean or marked, and no link is Cloudinary-signed", async () => {
  // A secret in the environment no longer signs anything (Cloudinary signing is gone).
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  process.env.CLOUDINARY_CLOUD_NAME = "demo";
  const { presentForClient } = await import("./media-server");
  const base = {
    id: "file-1",
    cloudinary_url: URL_ORIGINAL,
    cloudinary_public_id: "asset-library/unassigned/abc",
    mime_type: "image/jpeg",
    filename: "abc.jpg",
    expired_at: null,
    restriction_reason: null,
  };
  const cases: { role: "guest" | "viewer" | "contributor" | "approver"; status: string; clean: boolean; mark?: RegExp }[] = [
    { role: "viewer", status: "approved", clean: true },
    { role: "guest", status: "approved", clean: false, mark: /fl_tiled/ },
    { role: "viewer", status: "restricted", clean: false, mark: /fl_tiled/ },
    { role: "contributor", status: "pending", clean: false, mark: /fl_tiled/ },
    { role: "viewer", status: "rejected", clean: false, mark: /fl_tiled/ },
    { role: "viewer", status: "archived", clean: false, mark: /fl_tiled/ },
    { role: "approver", status: "restricted", clean: true },
    { role: "approver", status: "pending", clean: true },
  ];
  for (const c of cases) {
    const shown = presentForClient(c.role, { ...base, status: c.status });
    const label = `${c.role} ${c.status}`;
    for (const url of [...cloudinaryUrls(shown.media), shown.cloudinary_url]) {
      assert.equal(hasSignature(url), false, `${label}: ${url}`);
      assert.ok(parseDeliveryUrl(url), `${label}: ${url}`);
    }
    if (c.clean) {
      // No stored original of a picture reaches a page, not even signed.
      assert.equal(shown.media.original, shown.media.full, label);
      assert.equal(shown.cloudinary_url, shown.media.full, label);
      assert.equal(shown.cloudinary_public_id, base.cloudinary_public_id, label);
    } else {
      assert.equal(shown.media.original, "", label);
      assert.equal(shown.cloudinary_public_id, "", label);
      assert.match(shown.media.grid, c.mark!, label);
    }
  }
});
