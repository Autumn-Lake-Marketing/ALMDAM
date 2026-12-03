import assert from "node:assert/strict";
import test from "node:test";
import { buildDownloadUrl, type DownloadPresetSpec } from "./download-presets";
import {
  filterLibraryShareAssets,
  isLibraryShareAssetEligible,
  isLibraryShareOpen,
  isReleaseEndedRestriction,
  libraryShareStatus,
  parseLibraryShareBody,
  restrictedGrantAllowed,
  shareDownloadActor,
} from "./library-share";
import { buildShareDeliveryUrl } from "./share-delivery";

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

const web = preset({ slug: "web-large", format: "jpg", max_width: 1600, quality: 80 });
const original = preset({ slug: "original", format: "original" });

const mark = (position: "ne" | "nw" | "se" | "sw") => ({
  enabled: true,
  text: "Autumn Lake",
  position,
});

test("full share reuses the clean download URL and ignores watermark and expiry", () => {
  const clean = buildDownloadUrl({ ...base, preset: original });
  const url = buildShareDeliveryUrl({
    ...base,
    preset: original,
    accessMode: "full",
    watermark: mark("se"),
  });
  assert.equal(url, clean);
  assert.equal(url?.includes("l_text"), false);
  assert.equal(url?.includes("expires"), false);
  assert.equal(url?.includes("2026-10-05"), false);
  assert.equal(url?.includes("?"), false);
});

test("watermarked web-large SE corner inserts the text overlay before the attachment", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    preset: web,
    accessMode: "watermarked",
    watermark: mark("se"),
  });
  assert.equal(
    url,
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1600,f_png,q_80/l_text:Arial_42_bold:Autumn%20Lake,co_rgb:ffffff,e_outline:outer:10:0,o_90,g_south_east,x_24,y_24/l_text:Arial_36_bold:Autumn%20Lake,co_rgb:1c1917,o_90,g_south_east,x_24,y_24/fl_attachment:Lobby-Photo-web-large/folder/lobby.png",
  );
  assert.equal(url?.includes("expires"), false);
});

test("watermarked corners map to Cloudinary gravity", () => {
  const corners = [
    ["ne", "g_north_east"],
    ["nw", "g_north_west"],
    ["se", "g_south_east"],
    ["sw", "g_south_west"],
  ] as const;
  for (const [position, gravity] of corners) {
    const url = buildShareDeliveryUrl({
      ...base,
      preset: web,
      accessMode: "watermarked",
      watermark: mark(position),
    });
    assert.match(url ?? "", /l_text:Arial_36_bold:Autumn%20Lake,co_rgb:1c1917,/);
    assert.match(url ?? "", /co_rgb:ffffff,e_outline:outer:10:0/);
    assert.match(url ?? "", new RegExp(`${gravity},x_24,y_24`));
  }
});

test("watermarked original is a jpg derivative, not the stored file", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    preset: original,
    accessMode: "watermarked",
    watermark: mark("se"),
  });
  assert.match(url ?? "", /c_limit,w_1600,f_png,q_80/);
  assert.match(url ?? "", /l_text:/);
  assert.match(url ?? "", /fl_attachment:Lobby-Photo-watermarked\//);
  assert.equal(url?.includes("Lobby-Photo-original"), false);
  assert.equal(url?.endsWith("/folder/lobby.png"), true);
});

test("watermarked mode without a corner mark still refuses the stored original", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    preset: original,
    accessMode: "watermarked",
    watermark: { enabled: false, text: null, position: "se" },
  });
  assert.match(url ?? "", /f_png/);
  assert.match(url ?? "", /l_text:Arial_36_bold:Autumn%20Lake/);
  assert.equal(url?.includes(".jpg"), false);
});

test("watermarked SVG is a jpg rendition with the overlay", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    mime: "image/svg+xml",
    sourceExtension: "svg",
    preset: original,
    accessMode: "watermarked",
    watermark: mark("sw"),
  });
  assert.ok(url);
  assert.match(url, /f_jpg/);
  assert.match(url, /g_south_west/);
  assert.equal(url.includes(".svg"), false);
});

test("watermarked repeated logo uses the same strong mark as restricted previews: tiled tree and words (item 9)", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    preset: web,
    accessMode: "watermarked",
    watermark: { enabled: true, text: "Autumn Lake", position: "se", style: "tiled" },
  });
  assert.match(url ?? "", /l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,e_colorize:100,co_rgb:9ca3af,/);
  assert.match(url ?? "", /fl_tiled/);
  assert.match(url ?? "", /a_-30/);
  assert.equal((url ?? "").match(/l_text:Arial_\d+_bold:Autumn%20Lake,co_rgb:[0-9a-f]{6},o_\d+,a_-30,fl_tiled/g)?.length, 3);
  assert.match(url ?? "", /fl_attachment:Lobby-Photo-web-large/);
});

test("preview drops the attachment and keeps the overlay", () => {
  const url = buildShareDeliveryUrl({
    ...base,
    preset: web,
    accessMode: "watermarked",
    watermark: mark("ne"),
    attachment: false,
  });
  assert.match(url ?? "", /g_north_east/);
  assert.equal(url?.includes("fl_attachment"), false);
  assert.equal(url?.endsWith("/folder/lobby.png"), true);
});

test("inactive and expired links are closed", () => {
  const now = Date.parse("2026-10-05T12:00:00.000Z");
  assert.equal(isLibraryShareOpen({ active: true, expires_at: null }, now), true);
  assert.equal(libraryShareStatus({ active: false, expires_at: null }, now), "revoked");
  assert.equal(isLibraryShareOpen({ active: false, expires_at: null }, now), false);
  assert.equal(libraryShareStatus({ active: true, expires_at: "2026-10-05T12:00:00.000Z" }, now), "expired");
  assert.equal(isLibraryShareOpen({ active: true, expires_at: "2026-10-04T00:00:00.000Z" }, now), false);
  assert.equal(libraryShareStatus({ active: true, expires_at: "2026-10-05T12:00:01.000Z" }, now), "active");
  assert.equal(libraryShareStatus({ active: false, expires_at: "2026-10-04T00:00:00.000Z" }, now), "revoked");
});

test("share eligibility keeps approved assets and drops restricted ones", () => {
  const assets = [
    { id: "ok", status: "approved" },
    { id: "restricted", status: "restricted" },
    { id: "archived", status: "archived" },
    { id: "pending", status: "pending" },
    { id: "rejected", status: "rejected" },
  ];
  assert.deepEqual(
    filterLibraryShareAssets(assets).map((asset) => asset.id),
    ["ok"],
  );
  assert.deepEqual(
    filterLibraryShareAssets(assets, "restricted").map((asset) => asset.id),
    ["ok", "restricted"],
  );
  assert.deepEqual(
    filterLibraryShareAssets(assets, "archived").map((asset) => asset.id),
    ["ok"],
  );
  assert.equal(isLibraryShareAssetEligible({ status: "restricted" }, "restricted"), false);
});

test("a granted restricted file is dropped when its photo release ended", () => {
  const cases: { reason: string | null; grant: string | null; eligible: boolean }[] = [
    { reason: "manual", grant: "a", eligible: true },
    { reason: "asset_expired", grant: "a", eligible: true },
    { reason: null, grant: "a", eligible: true },
    { reason: "release_revoked", grant: "a", eligible: false },
    { reason: "release_expired", grant: "a", eligible: false },
    { reason: "manual", grant: null, eligible: false },
    { reason: "manual", grant: "b", eligible: false },
  ];
  for (const c of cases) {
    assert.equal(
      isLibraryShareAssetEligible({ id: "a", status: "restricted", restriction_reason: c.reason }, c.grant),
      c.eligible,
      `${c.reason}/${c.grant}`,
    );
  }
  assert.equal(
    isLibraryShareAssetEligible({ id: "a", status: "approved", restriction_reason: null }, null),
    true,
  );
});

test("restrictedGrantAllowed refuses an ended photo release", () => {
  const cases: { reason: string | null; blocked: boolean; allowed: boolean }[] = [
    { reason: "manual", blocked: false, allowed: true },
    { reason: "asset_expired", blocked: false, allowed: true },
    { reason: null, blocked: false, allowed: true },
    { reason: "manual", blocked: true, allowed: false },
    { reason: null, blocked: true, allowed: false },
    { reason: "release_revoked", blocked: false, allowed: false },
    { reason: "release_expired", blocked: false, allowed: false },
  ];
  for (const c of cases) {
    assert.equal(
      restrictedGrantAllowed({ restrictionReason: c.reason, releaseBlocked: c.blocked }),
      c.allowed,
      `${c.reason}/${c.blocked}`,
    );
  }
  assert.equal(isReleaseEndedRestriction("release_revoked"), true);
  assert.equal(isReleaseEndedRestriction("manual"), false);
  assert.equal(isReleaseEndedRestriction(undefined), false);
});

test("download actor keeps a token prefix only", () => {
  const token = "abcdefghijklmnopqr";
  const actor = shareDownloadActor(token);
  assert.equal(actor, "share:abcdefgh");
  assert.equal(actor.includes("ijklmnopqr"), false);
});

test("parse share body forces a clean full link and requires watermark text", () => {
  const full = parseLibraryShareBody({
    access_mode: "full",
    watermark_enabled: true,
    watermark_text: "Secret",
    expires_at: "2026-12-01T00:00:00.000Z",
  });
  assert.deepEqual(full, {
    input: {
      access_mode: "full",
      watermark_enabled: false,
      watermark_text: null,
      watermark_position: "se",
      watermark_style: "corner",
      expires_at: "2026-12-01T00:00:00.000Z",
    },
  });
  const blank = parseLibraryShareBody({ access_mode: "watermarked", watermark_enabled: false, watermark_text: "  " });
  assert.equal("input" in blank && blank.input.watermark_enabled, true);
  assert.equal("input" in blank && blank.input.watermark_text, "Autumn Lake");
  assert.equal("input" in blank && blank.input.watermark_style, "corner");
  const cover = parseLibraryShareBody({ access_mode: "watermarked", watermark_style: "cover", watermark_text: "Autumn Lake" });
  assert.equal("input" in cover && cover.input.watermark_style, "cover");
  const tiled = parseLibraryShareBody({ access_mode: "watermarked", watermark_style: "tiled" });
  assert.equal("input" in tiled && tiled.input.watermark_style, "tiled");
  assert.equal("input" in tiled && tiled.input.watermark_text, "Autumn Lake");
});
