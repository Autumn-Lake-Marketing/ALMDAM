import assert from "node:assert/strict";
import test from "node:test";
import { mediaAccess, type MediaAssetState } from "./media-access";
import { describeMediaBackend, parseMediaBackend, resolveMediaBackend } from "./media-backend";
import {
  audienceOf,
  linkExpiry,
  makeMediaPayload,
  mediaTokenKey,
  signMediaToken,
  verifyMediaToken,
  viewExpiry,
  VIEW_WINDOW_S,
} from "./media-token";

const KEY = mediaTokenKey("a-long-test-secret-value")!;
const ASSET = "11111111-2222-4333-8444-555555555555";
const URL_GRID = "https://res.cloudinary.com/democloud/image/upload/t_almdam_grid/v1/asset-library/x/abc.jpg";
const NOW = Date.UTC(2026, 9, 15, 13, 0, 0);

test("tokens round-trip and carry who the link is for", () => {
  for (const audience of [{ kind: "role", role: "viewer" }, { kind: "link" }, { kind: "public" }] as const) {
    const payload = makeMediaPayload({ assetId: ASSET, url: URL_GRID, audience, expiresAt: audience.kind === "public" ? null : linkExpiry(NOW) });
    const token = signMediaToken(payload, KEY);
    const back = verifyMediaToken(token, KEY, NOW);
    assert.deepEqual(back, payload);
    assert.deepEqual(audienceOf(back!), audience);
  }
});

test("a token is refused when edited, signed with another key, expired, or malformed", () => {
  const payload = makeMediaPayload({ assetId: ASSET, url: URL_GRID, audience: { kind: "role", role: "viewer" }, expiresAt: linkExpiry(NOW) });
  const token = signMediaToken(payload, KEY);
  const [body, mac] = token.split(".");
  const edited = Buffer.from(JSON.stringify({ ...payload, u: URL_GRID.replace("t_almdam_grid", "c_limit,w_4000") })).toString("base64url");
  assert.equal(verifyMediaToken(`${edited}.${mac}`, KEY, NOW), null, "edited chain");
  const promoted = Buffer.from(JSON.stringify({ ...payload, r: "admin" })).toString("base64url");
  assert.equal(verifyMediaToken(`${promoted}.${mac}`, KEY, NOW), null, "edited role");
  assert.equal(verifyMediaToken(token, mediaTokenKey("another-long-secret-value")!, NOW), null, "other key");
  assert.equal(verifyMediaToken(token, KEY, NOW + 11 * 60 * 1000), null, "expired");
  assert.equal(verifyMediaToken(`${body}`, KEY, NOW), null);
  assert.equal(verifyMediaToken(`${body}.${mac}.x`, KEY, NOW), null);
  assert.equal(verifyMediaToken("", KEY, NOW), null);
  const notOurs = signMediaToken({ ...payload, u: "https://evil.example/x.jpg" }, KEY);
  assert.equal(verifyMediaToken(notOurs, KEY, NOW), null, "only Cloudinary delivery URLs");
  const noExpiry = signMediaToken({ ...payload, x: null }, KEY);
  assert.equal(verifyMediaToken(noExpiry, KEY, NOW), null, "only public links skip the expiry");
});

test("pictures on a page keep one URL per 6-hour window and last 6 to 12 hours", () => {
  const a = viewExpiry(NOW);
  assert.equal(a, viewExpiry(NOW + 60_000));
  assert.ok(a * 1000 - NOW >= VIEW_WINDOW_S * 1000 && a * 1000 - NOW <= 2 * VIEW_WINDOW_S * 1000);
  assert.equal(linkExpiry(NOW), Math.floor(NOW / 1000) + 600);
  assert.equal(mediaTokenKey("short"), null);
  assert.equal(mediaTokenKey(undefined), null);
});

const approved: MediaAssetState = { status: "approved", expiredAt: null, restrictionReason: null, purged: false };
const restricted: MediaAssetState = { status: "restricted", expiredAt: null, restrictionReason: "release_expired", purged: false };
const expired: MediaAssetState = { status: "restricted", expiredAt: "2026-10-01", restrictionReason: "asset_expired", purged: false };
const pending: MediaAssetState = { status: "pending", expiredAt: null, restrictionReason: null, purged: false };
const CLEAN = "t_almdam_grid";
const MARKED = "t_almdam_grid/c_limit,w_1200,q_auto:low/l_asset-library:corporate:x,e_colorize:100,co_rgb:ffffff,fl_relative,w_0.12,o_22,fl_tiled";

test("opening a clean picture re-checks the file for the role it was made for", () => {
  const viewer = { kind: "role", role: "viewer" } as const;
  const approver = { kind: "role", role: "approver" } as const;
  assert.deepEqual(mediaAccess(viewer, approved, CLEAN), { ok: true });
  // Restricted after the page was drawn (photo release ended), expired, or sent back to pending.
  for (const state of [restricted, expired, pending]) {
    assert.deepEqual(mediaAccess(viewer, state, CLEAN), { ok: false, status: 403 }, state.status);
    assert.deepEqual(mediaAccess(approver, state, CLEAN), { ok: true }, `approver ${state.status}`);
    // The marked picture is what a viewer is shown for those files anyway.
    assert.deepEqual(mediaAccess(viewer, state, MARKED), { ok: true });
  }
  // Guests never get a clean picture, even of an approved file.
  assert.deepEqual(mediaAccess({ kind: "role", role: "guest" }, approved, CLEAN), { ok: false, status: 403 });
  assert.deepEqual(mediaAccess({ kind: "role", role: "guest" }, approved, "t_almdam_grid/l_text:Arial_80_bold:Preview,g_center"), { ok: true });
});

test("deleted files are gone for every link; public links need an approved, live file", () => {
  const gone = { ...approved, purged: true };
  for (const audience of [{ kind: "role", role: "admin" }, { kind: "link" }, { kind: "public" }] as const) {
    assert.deepEqual(mediaAccess(audience, gone, CLEAN), { ok: false, status: 410 });
  }
  assert.deepEqual(mediaAccess({ kind: "link" }, restricted, CLEAN), { ok: true }, "the route that made it already decided");
  assert.deepEqual(mediaAccess({ kind: "public" }, approved, CLEAN), { ok: true });
  for (const state of [restricted, expired, pending, { ...approved, status: "archived" }]) {
    assert.deepEqual(mediaAccess({ kind: "public" }, state, CLEAN), { ok: false, status: 410 });
  }
});

test("backend: the image engine always runs once R2 and a secret are ready; the switch and MEDIA_BACKEND=cloudinary are ignored", () => {
  const base = { env: undefined, settingOn: false, r2Ready: true, signingReady: true };
  assert.equal(resolveMediaBackend(base).backend, "r2", "switch off no longer sends pictures to Cloudinary");
  assert.equal(resolveMediaBackend({ ...base, settingOn: true }).backend, "r2");
  assert.equal(resolveMediaBackend({ ...base, env: "cloudinary", settingOn: true }).backend, "r2", "MEDIA_BACKEND=cloudinary is ignored");
  assert.deepEqual(resolveMediaBackend({ ...base, env: "cloudinary", settingOn: true }).ignored, { env: true, settingOff: false });
  assert.equal(resolveMediaBackend({ ...base, env: " R2 " }).backend, "r2");
  assert.equal(resolveMediaBackend({ ...base, settingOn: true, r2Ready: false }).blocked, "r2_not_configured");
  assert.equal(resolveMediaBackend({ ...base, settingOn: true, r2Ready: false }).backend, "cloudinary", "not configured");
  assert.equal(resolveMediaBackend({ ...base, settingOn: true, signingReady: false }).blocked, "no_signing_secret");
  assert.equal(parseMediaBackend("cloudinary"), "cloudinary");
  assert.equal(parseMediaBackend(""), null);
  const words = describeMediaBackend(resolveMediaBackend({ ...base, env: "cloudinary" }));
  assert.match(words.headline, /own image engine/);
  assert.match(words.detail, /no longer used/);
  assert.match(words.detail, /MEDIA_BACKEND=cloudinary is set in Vercel but is ignored/);
  assert.match(words.detail, /no longer changes anything/);
  assert.equal(describeMediaBackend(resolveMediaBackend({ ...base, r2Ready: false })).headline, "Pictures are not available");
});
