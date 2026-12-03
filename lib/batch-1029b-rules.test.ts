/**
 * Batch 2026-10-29b: Library polish, file page actions, Branding page cleanup. Pure rules, plus a
 * few checks on the source where the change is "this control is gone".
 *
 *   items 7, 8   The card's one 3-dot menu: what it holds for each kind of person and file; no
 *                Other sizes and no full-screen entry on Library cards.
 *   items 11–13  The file page: Approved only for Admins (pill and row), Restricted as a watermark
 *                word instead of a pill, and the preview box's shape.
 *   items 1, 3   One search bar (no separate Search button), no counts on the type pills.
 *   items 14–16, 19, 20  Branding: Preview background dropdown, no Expand, layout thumbnails' shapes,
 *                Add all colors behind a menu, and linked Width / Height boxes.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cardMenuItems } from "./card-menu-rules";
import {
  HERO_ASPECT_MAX,
  HERO_ASPECT_MIN,
  headerStatusPill,
  heroAspect,
  heroWatermark,
  seesApprovedState,
  withoutApproval,
} from "./asset-page-rules";
import { LAYOUT_THUMB_ASPECT_MAX, LAYOUT_THUMB_ASPECT_MIN, LAYOUT_THUMB_HEIGHT, layoutThumbAspect, layoutThumbWidth, linkedCustomSize } from "./brand-studio-rules";
import type { AppRole } from "./auth-rules";

const ROLES: AppRole[] = ["guest", "viewer", "contributor", "approver", "admin"];
const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const staff = { canDownloadFiles: true, allowExpired: false, canCollect: true, accessRequests: true };

test("item 7: an approved file's menu holds Download, Add to collection, Open in new tab, and Copy link, in that order", () => {
  assert.deepEqual(cardMenuItems({ status: "approved" }, staff), ["download", "add_to_collection", "open_new_tab", "copy_link"]);
});

test("item 7: no Download for someone who cannot download, and no Add to collection without a collection to add to", () => {
  assert.deepEqual(
    cardMenuItems({ status: "approved" }, { ...staff, canDownloadFiles: false, canCollect: false }),
    ["open_new_tab", "copy_link"],
  );
});

test("item 7: a Guest's Full-access file downloads from the menu; their other files do not", () => {
  const guest = { canDownloadFiles: false, allowExpired: false, canCollect: false, accessRequests: false };
  assert.deepEqual(cardMenuItems({ status: "approved", guest_download: true }, guest), ["download", "open_new_tab", "copy_link"]);
  assert.deepEqual(cardMenuItems({ status: "approved" }, guest), ["open_new_tab", "copy_link"]);
});

test("item 7: a restricted file offers Request access instead of Download; an expired one only with the bypass", () => {
  assert.deepEqual(cardMenuItems({ status: "restricted", restriction_reason: "manual" }, staff), [
    "add_to_collection",
    "request_access",
    "open_new_tab",
    "copy_link",
  ]);
  const expired = { status: "restricted", restriction_reason: "asset_expired", expired_at: "2026-10-01T00:00:00Z" };
  assert.deepEqual(cardMenuItems(expired, staff), ["request_access", "open_new_tab", "copy_link"]);
  assert.deepEqual(cardMenuItems(expired, { ...staff, allowExpired: true }), ["download", "add_to_collection", "request_access", "open_new_tab", "copy_link"]);
  assert.deepEqual(cardMenuItems(expired, { ...staff, accessRequests: false }), ["open_new_tab", "copy_link"]);
});

test("item 7: archived files never download from a card; Branding kit files download from the kit builder", () => {
  assert.ok(!cardMenuItems({ status: "archived" }, staff).includes("download"));
  assert.deepEqual(cardMenuItems({ status: "approved", core_kit_id: "kit-1" }, staff)[0], "download_kit");
});

test("items 7 and 8: the card menu has no Other sizes and no Open details / full-screen entry", () => {
  const all = new Set(
    [
      cardMenuItems({ status: "approved" }, staff),
      cardMenuItems({ status: "restricted" }, staff),
      cardMenuItems({ status: "approved", core_kit_id: "k" }, staff),
    ].flat(),
  );
  for (const item of all) assert.ok(!/size|detail|full|expand/i.test(item), item);
  const card = source("app/components/library/AssetCard.tsx");
  assert.ok(!card.includes("DownloadPresetPicker"), "Library cards no longer draw the sizes picker");
  assert.ok(!card.includes("Maximize2"), "no full-screen icon on cards");
  assert.ok(!card.includes("Open details"));
  assert.ok(!source("app/components/LibraryHome.tsx").includes("Other sizes"));
});

test("item 6: the select circle and the menu button are sized with the tile, with a minimum, in opposite corners", () => {
  const css = source("app/globals.css");
  assert.match(css, /--tile-control: clamp\(1\.375rem, calc\(var\(--tile-size, 190px\) \* 0\.13\), 2\.25rem\)/);
  assert.match(css, /\.tile-select-slot \{\s*left: var\(--tile-inset\);/);
  assert.match(css, /\.tile-menu \{\s*right: var\(--tile-inset\);/);
  // At the smallest tile (72 px) both controls and their insets still leave a gap between them.
  const rem = 16;
  const tile = 72;
  const control = Math.max(1.375 * rem, Math.min(tile * 0.13, 2.25 * rem));
  const inset = Math.max(0.25 * rem, Math.min(tile * 0.04, 0.5 * rem));
  assert.ok(inset * 2 + control * 2 < tile, `${inset * 2 + control * 2} < ${tile}`);
});

test("item 13: only Admins see that a file is Approved", () => {
  for (const role of ROLES) {
    assert.equal(seesApprovedState(role), role === "admin", role);
    assert.equal(headerStatusPill("approved", role), role === "admin" ? "approved" : null, role);
  }
  // Other statuses keep their pill for everyone who can see them.
  assert.equal(headerStatusPill("pending", "approver"), "pending");
  assert.equal(headerStatusPill("rejected", "viewer"), "rejected");
  assert.equal(headerStatusPill("archived", "approver"), "archived");
});

test("item 13: below Admin, who approved the file and when are blanked; nothing else changes", () => {
  const row = { id: "a", approved_at: "2026-10-01T00:00:00Z", approved_by: "jo@autumnlakemarketing.com", created_at: "2026-09-01" };
  assert.deepEqual(withoutApproval(row), { id: "a", approved_at: null, approved_by: null, created_at: "2026-09-01" });
  // A row without approval fields gains none.
  const version: { id: string; approved_at?: string | null } = { id: "v" };
  assert.deepEqual(withoutApproval(version), { id: "v" });
  const page = source("app/(staff)/assets/[id]/page.tsx");
  assert.match(page, /seesApprovedState\(user\.role\)/);
  assert.match(page, /withoutApproval\(stamped\)/);
});

test("item 12: Restricted is a watermark word on the picture, not a pill", () => {
  for (const role of ROLES) assert.equal(headerStatusPill("restricted", role), null, role);
  assert.equal(heroWatermark("restricted", "manual", true), "Restricted");
  assert.equal(heroWatermark("restricted", "release_expired", true), "Restricted");
  assert.equal(heroWatermark("restricted", "asset_expired", true), "Expired");
  assert.equal(heroWatermark("restricted", "asset_expired", false), "Restricted");
  assert.equal(heroWatermark("approved", null, true), null);
  assert.equal(heroWatermark("pending", null, true), null);
});

test("item 11: the preview box takes the picture's shape, within limits; unknown sizes keep the fixed box", () => {
  assert.equal(heroAspect(1600, 900), 1600 / 900);
  assert.equal(heroAspect(900, 1600), 900 / 1600);
  assert.equal(heroAspect(8000, 100), HERO_ASPECT_MAX);
  assert.equal(heroAspect(100, 8000), HERO_ASPECT_MIN);
  assert.equal(heroAspect(null, 900), null);
  assert.equal(heroAspect(0, 0), null);
});

test("item 9: Share is its own button on the file page, not a More actions item", () => {
  const page = source("app/components/AssetDetailClient.tsx");
  assert.ok(!page.includes('id: "share"'), "Share left the More actions menu");
  assert.match(page, /onClick=\{\(\) => setShareOpen\(true\)\}>\s*<Share2 aria-hidden \/>\s*Share/);
});

test("items 1 and 3: one search bar with its own Search button; type pills without numbers", () => {
  const home = source("app/components/LibraryHome.tsx");
  assert.ok(!/className="btn btn-secondary btn-lg h-12">\s*Search/.test(home), "no separate Search button");
  const bar = source("app/components/library/LibrarySearch.tsx");
  assert.match(bar, /type="submit"\s+aria-label="Search"/);
  assert.match(bar, /SearchSparkIcon/);
  const pills = source("app/components/library/TypeRow.tsx");
  assert.ok(!pills.includes("toLocaleString"), "no counts on the type pills");
});

test("item 16: layout thumbnails keep their real shape", () => {
  assert.equal(layoutThumbAspect({ width: 3000, height: 1000, layout: "Horizontal" }), 3);
  assert.equal(layoutThumbAspect({ measured: 1.25, width: 3000, height: 1000, layout: "Stacked" }), 1.25);
  assert.equal(layoutThumbAspect({ layout: "Secondary Horizontal" }), 3);
  assert.equal(layoutThumbAspect({ layout: "Stacked" }), 1.4);
  assert.equal(layoutThumbAspect({ layout: "Icon" }), 1);
  assert.equal(layoutThumbAspect({ width: 9000, height: 100, layout: "Digital" }), LAYOUT_THUMB_ASPECT_MAX);
  assert.equal(layoutThumbAspect({ width: 100, height: 9000, layout: "Digital" }), LAYOUT_THUMB_ASPECT_MIN);
  assert.equal(layoutThumbWidth(3), LAYOUT_THUMB_HEIGHT * 3);
  assert.equal(layoutThumbWidth(1), LAYOUT_THUMB_HEIGHT);
});

test("item 20: Width and Height boxes are linked by the logo's shape", () => {
  assert.deepEqual(linkedCustomSize("width", "1000", 2, "px"), { width: "1000", height: "500" });
  assert.deepEqual(linkedCustomSize("height", "500", 2, "px"), { width: "1000", height: "500" });
  assert.deepEqual(linkedCustomSize("width", "1001", 3, "px"), { width: "1001", height: "334" });
  assert.deepEqual(linkedCustomSize("width", "3", 1.5, "in"), { width: "3", height: "2" });
  assert.deepEqual(linkedCustomSize("height", "2.5", 1.333, "cm"), { width: "3.33", height: "2.5" });
  // No number yet, or no known shape: the other box stays empty.
  assert.deepEqual(linkedCustomSize("width", "", 2, "px"), { width: "", height: "" });
  assert.deepEqual(linkedCustomSize("width", "800", null, "px"), { width: "800", height: "" });
  assert.deepEqual(linkedCustomSize("height", "abc", 2, "px"), { width: "", height: "abc" });
});

test("items 14, 15, 16, 18, 19: Branding studio controls", () => {
  const studio = source("app/components/CoreBrandStudio.tsx");
  assert.match(studio, />Preview background</);
  assert.match(studio, /<select/);
  assert.ok(!studio.includes("Maximize2"), "no Expand buttons (main preview or layout tiles)");
  assert.ok(!studio.includes("LayoutViewer"));
  assert.ok(!/>\s*Add all colors\s*</.test(studio), "Add all colors is not a visible button");
  // Renamed "Add all colors to download" on Nov 8, 2026 (item 18; lib/batch-1108-branding-rules.test.ts).
  assert.match(studio, /Add all colors to download/);
  assert.ok(!studio.includes("displaySizeLabel(traySizeLabel)"), "the summary line under the preview is gone");
  // The auto contrast stays: a light logo starts on black.
  assert.match(studio, /handStage \?\? \(light \? "black" : "white"\)/);
  // The Kit settings button (item 17) is unchanged.
  assert.match(studio, /aria-label="Kit settings"/);
  const sizes = source("app/components/CoreSizePicker.tsx");
  assert.match(sizes, /side === "width" \? "Width" : "Height"/);
  assert.ok(!sizes.includes('aria-label="Custom edge"'), "no Width / Height switch any more");
});
