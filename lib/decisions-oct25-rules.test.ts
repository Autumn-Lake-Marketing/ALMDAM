/**
 * Decisions batch of Oct 25, 2026: the pure rules (no database). The database and route tests are
 * lib/decisions-oct25-search-routes.test.ts, lib/decisions-oct25-access-routes.test.ts, and
 * lib/decisions-oct25-migrations.test.ts.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { alphaBounds, mayHaveClearMargins, scaleBox, trimsSomething } from "./alpha-trim";
import { CAPABILITIES, effectiveCapabilities, planAccessChange, roleOnlyRightsChange, type Access } from "./access-grant-rules";
import { MAIN_BRANDING_LAYOUTS, fullColorCoverScore, pickBrandingCards, pickFullColorCover, type BrandingMatchRow } from "./branding-card-rules";
import { BULK_ACTIONS, BULK_ACTION_NEED, bulkActionAllowed } from "./bulk-action-rules";
import { fileActions, type FileActionInput } from "./file-action-rules";
import { FEATURE_FLAG_KEYS } from "./feature-flags";
import { SETTINGS } from "./settings-registry";
import {
  canAskForReview,
  canBeAskedToReview,
  parseReviewText,
  requestActionAllowed,
  reviewRequestTargetOk,
} from "./review-request-rules";
import { FACILITY_AFFINITY_TOP, KEYWORD_TIER_RELEVANCE, PROFILE_OTHERS_WEIGHT, withProfileFacility } from "./search-ranking-rules";
import { FILLER_WORDS, fileTypeWord, matchStem, searchWords, wantsWordMatch } from "./search-words";
import { fileNameSuggestion, rankSuggestions, SUGGESTION_KIND_LABEL } from "./search-suggest-rules";

const access = (role: Access["role"], grants: { capability: string; effect: string }[] = [], reviewFiles: string[] = []): Access => ({
  role,
  capabilities: effectiveCapabilities(role, grants),
  reviewFiles,
});

// ---------------------------------------------------------------------------------------------
// Item 2: saved and recent searches are gone; suggestions are one labelled mix
// ---------------------------------------------------------------------------------------------

test("item 2: the Saved searches and Recent searches switches are gone from flags and Settings", () => {
  for (const key of ["saved_searches_enabled", "recent_searches_enabled"]) {
    assert.equal((FEATURE_FLAG_KEYS as readonly string[]).includes(key), false, key);
    assert.equal(
      SETTINGS.some((entry) => entry.id === key),
      false,
      `${key} is not in Settings`,
    );
  }
});

test("item 2: suggestions say which part of the mix they come from", () => {
  const ranked = rankSuggestions("gar", [
    { text: "garden party", source: "own", own: 2 },
    { text: "garage sale", source: "shared", popularity: 4 },
    { text: "Garden_Bench_2024", source: "vocab", kind: "name", popularity: 1 },
    { text: "gardening", source: "vocab", kind: "tag", popularity: 9 },
    // A tag someone also searched is labelled as their own search.
    { text: "garden party", source: "vocab", kind: "tag", popularity: 3 },
  ]);
  const kinds = Object.fromEntries(ranked.map((row) => [row.text.toLowerCase(), row.kind]));
  assert.equal(kinds["garden party"], "recent");
  assert.equal(kinds["garage sale"], "popular");
  assert.equal(kinds["garden_bench_2024"], "name");
  assert.equal(kinds["gardening"], "tag");
  assert.equal(ranked.find((row) => row.text === "garage sale")?.needsCheck, true, "popular words are still checked on the server");
  for (const kind of ["recent", "popular", "name", "tag", "facility", "branding", "collection"] as const) {
    assert.ok(SUGGESTION_KIND_LABEL[kind].length > 0);
  }
});

test("item 2: file names become suggestions without their extension", () => {
  assert.equal(fileNameSuggestion("west_hartford-lobby.JPG"), "west hartford lobby");
  assert.equal(fileNameSuggestion("Spring Flyer.pdf"), "Spring Flyer");
  assert.equal(fileNameSuggestion("IMG_0042.jpg"), "IMG 0042");
  assert.equal(fileNameSuggestion("0042.jpg"), null, "no letters");
  assert.equal(fileNameSuggestion(".png"), null);
});

// ---------------------------------------------------------------------------------------------
// Item 3: profile facility first
// ---------------------------------------------------------------------------------------------

test("item 3: a profile facility leads at full weight; most-used facilities follow at half", () => {
  const used = [
    { facilityId: "a", weight: 1 },
    { facilityId: "b", weight: 0.5 },
    { facilityId: "p", weight: 0.2 },
  ];
  assert.deepEqual(withProfileFacility(null, used), used, "blank profile: most-used decides, as before");
  assert.deepEqual(withProfileFacility("P", used), [
    { facilityId: "p", weight: 1 },
    { facilityId: "a", weight: PROFILE_OTHERS_WEIGHT },
    { facilityId: "b", weight: 0.25 },
  ]);
  assert.equal(withProfileFacility("p", used).length <= FACILITY_AFFINITY_TOP, true);
  assert.deepEqual(withProfileFacility("x", []), [{ facilityId: "x", weight: 1 }], "someone new with a profile facility");
});

// ---------------------------------------------------------------------------------------------
// Item 4: Branding cards
// ---------------------------------------------------------------------------------------------

test("item 4: Branding cards are one facility's main layouts, in order, at most five", () => {
  const row = (kit: string, layout: string, extra: Partial<BrandingMatchRow> = {}): BrandingMatchRow => ({
    id: `${kit}:${layout}`,
    kit_id: kit,
    kit_name: `Facility · ${kit}`,
    layout,
    kit_phrase: false,
    kit_downloads: 0,
    ...extra,
  });
  const rows = [
    row("west", "Digital"),
    row("west", "Icon"),
    row("west", "Horizontal"),
    row("west", "Stacked"),
    row("west", "Secondary Horizontal"),
    row("west", "Secondary Stacked"),
    row("west", "Tagline"),
    row("alice", "Stacked", { kit_downloads: 50 }),
  ];
  // The kit whose name holds the whole search wins over a more downloaded one.
  const picked = pickBrandingCards(rows.map((r) => (r.kit_id === "west" ? { ...r, kit_phrase: true } : r)));
  assert.deepEqual(
    picked.map((r) => r.layout),
    [...MAIN_BRANDING_LAYOUTS],
  );
  assert.ok(picked.every((r) => r.kit_id === "west"));
  // Otherwise the most downloaded kit, and only layouts that exist.
  assert.deepEqual(pickBrandingCards(rows).map((r) => r.id), ["alice:Stacked"]);
  // A kit with only other layouts makes no card.
  assert.deepEqual(pickBrandingCards([row("x", "Icon"), row("x", "Tagline")]), []);
});

test("item 4: a card shows the full-color logo, never a print file", () => {
  const v = (filename: string, mime: string, label = "") => ({ id: filename, filename, mime_type: mime, label });
  const versions = [
    v("WH_Stacked_Black.png", "image/png", "Stacked · Black"),
    v("WH_Stacked_Two_Color.pdf", "application/pdf", "Stacked · Full color"),
    v("WH_Stacked_Two_Color.png", "image/png", "Stacked · Two Color"),
    v("WH_Stacked_Orange.svg", "image/svg+xml", "Stacked · Orange"),
  ];
  assert.equal(pickFullColorCover(versions)?.id, "WH_Stacked_Two_Color.png");
  assert.equal(pickFullColorCover([...versions, v("WH_Stacked_Two_Color.svg", "image/svg+xml", "Two Color")])?.id, "WH_Stacked_Two_Color.svg");
  assert.equal(fullColorCoverScore(v("Logo.ai", "application/postscript")), Number.POSITIVE_INFINITY);
  assert.equal(pickFullColorCover([v("Logo.pdf", "application/pdf")]), null);
});

// ---------------------------------------------------------------------------------------------
// Item 5: Creator words
// ---------------------------------------------------------------------------------------------

test("item 5: search words drop little joining words and name file types", () => {
  assert.deepEqual(searchWords("flyer Joe made"), ["flyer", "joe"]);
  assert.deepEqual(searchWords("Joe flyer"), ["joe", "flyer"]);
  assert.deepEqual(searchWords("photos by Ann Lee"), ["photos", "ann", "lee"]);
  assert.ok(FILLER_WORDS.has("made") && FILLER_WORDS.has("by"));
  assert.equal(fileTypeWord("photos"), "image");
  assert.equal(fileTypeWord("PDF"), "pdf");
  assert.equal(fileTypeWord("flyer"), null);
  assert.equal(wantsWordMatch("joe", ["joe"]), false, "one plain word: the phrase match is enough");
  assert.equal(wantsWordMatch("made by joe", ["joe"]), true);
  assert.equal(wantsWordMatch("joe flyer", ["joe", "flyer"]), true);
  assert.equal(wantsWordMatch("flyers", ["flyers"]), true, "a plural also finds the singular");
  assert.equal(matchStem("flyers"), "flyer");
  assert.equal(matchStem("glass"), "glass");
  assert.equal(matchStem("bus"), "bus");
});

test("item 5: Creator plus type is the top keyword tier, above name or tag matches alone", () => {
  // Tier 1 (exact name or tag, or Creator plus type) beats tag-contains and name-contains.
  assert.equal(KEYWORD_TIER_RELEVANCE[0], 1);
  assert.ok(KEYWORD_TIER_RELEVANCE[0] > KEYWORD_TIER_RELEVANCE[1] && KEYWORD_TIER_RELEVANCE[1] > KEYWORD_TIER_RELEVANCE[2]);
});

// ---------------------------------------------------------------------------------------------
// Item 6: the role-change confirmation
// ---------------------------------------------------------------------------------------------

test("item 6: changing a role lists what the person loses and gains, all ticked", () => {
  const plan = planAccessChange({ fromRole: "approver", fromRows: [], toRole: "contributor" });
  assert.deepEqual(plan.lose.map((c) => c.capability), ["collections", "review_queue", "approve_uploads", "requests", "edit_tags", "ai_description"]);
  assert.deepEqual(plan.gain, []);
  assert.deepEqual(plan.final, ["upload"]);
  // Review queue and Approve uploads cannot be kept below Approver: locked with a reason.
  assert.match(plan.lose.find((c) => c.capability === "review_queue")?.locked ?? "", /Approvers and Admins only/);
  assert.equal(plan.lose.find((c) => c.capability === "collections")?.locked, null);
});

test("item 6: unticking a loss keeps it, unticking a gain does not give it, and the states match", () => {
  const plan = planAccessChange({
    fromRole: "approver",
    fromRows: [],
    toRole: "contributor",
    keep: ["collections", "review_queue"],
  });
  assert.deepEqual(plan.final, ["upload", "collections"].sort((a, b) => CAPABILITIES.indexOf(a as never) - CAPABILITIES.indexOf(b as never)));
  assert.equal(plan.states.collections, "add");
  assert.equal(plan.states.review_queue, "default", "a locked keep is ignored");
  assert.deepEqual(effectiveCapabilities("contributor", Object.entries(plan.states).map(([capability, effect]) => ({ capability, effect }))), plan.final);

  const up = planAccessChange({ fromRole: "viewer", fromRows: [], toRole: "approver", decline: ["requests", "edit_tags"] });
  assert.deepEqual(up.gain.map((c) => c.capability), ["upload", "collections", "review_queue", "approve_uploads", "requests", "edit_tags", "ai_description"]);
  assert.equal(up.final.includes("requests") || up.final.includes("edit_tags"), false);
  assert.equal(up.states.requests, "remove");
  assert.deepEqual(effectiveCapabilities("approver", Object.entries(up.states).map(([capability, effect]) => ({ capability, effect }))), up.final);
});

test("item 6: lists from the browser that are not on the plan are ignored; guests get nothing", () => {
  const plan = planAccessChange({ fromRole: "viewer", fromRows: [], toRole: "viewer", ticked: [], keep: ["ai_description"], decline: ["upload"] });
  assert.deepEqual(plan.final, []);
  const guest = planAccessChange({ fromRole: "contributor", fromRows: [], toRole: "guest", keep: ["upload"] });
  assert.deepEqual(guest.final, []);
  assert.match(guest.lose[0]?.locked ?? "", /Guests/);
  const changes = roleOnlyRightsChange("approver", "viewer");
  assert.ok(changes.lose.length > 0 && changes.gain.length === 0);
});

// ---------------------------------------------------------------------------------------------
// Item 7: file page and bulk bar follow real access
// ---------------------------------------------------------------------------------------------

const FLAGS_ON: FileActionInput["flags"] = { aiTagging: true, expiry: true, photoReleases: true, embeds: true, bulk: true, branding: true };

function actionsFor(who: Access, status = "pending", assetId = "file-a") {
  return fileActions({ access: who, assetId, status, purged: false, brandingFile: false, aiTaggable: true, flags: FLAGS_ON });
}

test("item 7: an Approver with Approve uploads taken away sees no Approve; a Contributor given Edit tags sees Edit labels", () => {
  const approverNoApprove = access("approver", [{ capability: "approve_uploads", effect: "remove" }]);
  assert.equal(actionsFor(approverNoApprove).approve, false);
  assert.equal(actionsFor(approverNoApprove).reject, true, "still sends back with the Review queue");
  assert.equal(actionsFor(approverNoApprove, "restricted").lift, false);
  const contributorTags = access("contributor", [{ capability: "edit_tags", effect: "add" }]);
  assert.equal(actionsFor(contributorTags, "approved").editLabels, true);
  assert.equal(actionsFor(contributorTags, "approved").removeAiTag, true);
  assert.equal(actionsFor(access("contributor"), "approved").editLabels, false);
  assert.equal(actionsFor(access("approver", [{ capability: "edit_tags", effect: "remove" }]), "approved").editLabels, false);
});

test("item 7: role-only actions follow the role; a reviewer of one file gets approve and send back on that file only", () => {
  const viewer = access("viewer", [], ["file-a"]);
  const a = actionsFor(viewer, "pending", "file-a");
  assert.equal(a.approve && a.reject && a.viaReviewRequest && a.privacyChecklist, true);
  const b = actionsFor(viewer, "pending", "file-b");
  assert.equal(b.approve || b.reject || b.viaReviewRequest, false);
  assert.equal(actionsFor(viewer, "approved", "file-a").approve, false, "only while the file waits for review");
  for (const key of ["setExpiry", "archive", "linkRelease", "embed", "rerunAiTags", "askForReview"] as const) {
    assert.equal(a[key], false, key);
  }
  // Review page fixes, item 9: the person reviewing the file may change its Creators, on that file only.
  assert.equal(a.editCreators, true, "Creators: the person reviewing this file");
  assert.equal(b.editCreators, false, "Creators: not on other files");
  const approver = actionsFor(access("approver"));
  assert.equal(approver.setExpiry && approver.archive && approver.linkRelease && approver.askForReview, true);
  assert.equal(approver.editCreators, true, "Creators: Approvers and Admins");
  assert.equal(actionsFor(access("admin")).editCreators, true);
  assert.equal(actionsFor(access("contributor")).editCreators, false, "Creators: not Contributors");
  assert.deepEqual(Object.values(actionsFor(access("guest"))).filter(Boolean), [], "guests: nothing");
});

test("item 7: the bulk bar uses the route's own rule for every action", () => {
  for (const action of BULK_ACTIONS) assert.ok(BULK_ACTION_NEED[action], action);
  assert.equal(bulkActionAllowed(access("approver", [{ capability: "review_queue", effect: "remove" }]), "approve"), false);
  assert.equal(bulkActionAllowed(access("approver", [{ capability: "approve_uploads", effect: "remove" }]), "approve"), false);
  assert.equal(bulkActionAllowed(access("approver"), "approve"), true);
  assert.equal(bulkActionAllowed(access("contributor", [{ capability: "edit_tags", effect: "add" }]), "add_tags"), true);
  assert.equal(bulkActionAllowed(access("contributor"), "add_tags"), false);
  assert.equal(bulkActionAllowed(access("contributor"), "archive"), false);
  assert.equal(bulkActionAllowed(access("viewer", [{ capability: "review_queue", effect: "add" }, { capability: "approve_uploads", effect: "add" }]), "approve"), false);
});

// ---------------------------------------------------------------------------------------------
// Item 8: trimming clear margins (display only)
// ---------------------------------------------------------------------------------------------

function canvas(width: number, height: number, ink: [number, number][]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of ink) data[(y * width + x) * 4 + 3] = 1; // alpha 1 of 255: barely visible still counts
  return data;
}

test("item 8: the trim box holds every pixel that is not fully clear, and nothing else", () => {
  assert.deepEqual(alphaBounds(canvas(10, 8, [[3, 2], [6, 5]]), 10, 8), { x: 3, y: 2, width: 4, height: 4 });
  assert.deepEqual(alphaBounds(canvas(4, 4, [[0, 0], [3, 3]]), 4, 4), { x: 0, y: 0, width: 4, height: 4 });
  assert.equal(alphaBounds(canvas(5, 5, []), 5, 5), null, "all clear");
  assert.equal(trimsSomething({ x: 0, y: 0, width: 4, height: 4 }, 4, 4), false);
  assert.equal(trimsSomething({ x: 1, y: 0, width: 3, height: 4 }, 4, 4), true);
  // A box from a smaller copy grows by a pixel each side when scaled, so rounding never cuts ink.
  assert.deepEqual(scaleBox({ x: 10, y: 10, width: 5, height: 5 }, 4, 1000, 1000), { x: 36, y: 36, width: 28, height: 28 });
  assert.equal(mayHaveClearMargins("image/png"), true);
  assert.equal(mayHaveClearMargins("image/jpeg", "photo.jpg"), false);
  assert.equal(mayHaveClearMargins("", "logo.PNG"), true);
});

// ---------------------------------------------------------------------------------------------
// Item 9: per-file review requests
// ---------------------------------------------------------------------------------------------

test("item 9: only Approvers and Admins with the Review queue ask; anyone active but a Guest can be asked", () => {
  assert.equal(canAskForReview(access("approver")), true);
  assert.equal(canAskForReview(access("admin")), true);
  assert.equal(canAskForReview(access("approver", [{ capability: "review_queue", effect: "remove" }])), false);
  assert.equal(canAskForReview(access("contributor", [{ capability: "review_queue", effect: "add" }])), false);
  assert.equal(canBeAskedToReview({ role: "viewer", active: true }), true);
  assert.equal(canBeAskedToReview({ role: "guest", active: true }), false);
  assert.equal(canBeAskedToReview({ role: "contributor", active: false }), false);
  assert.equal(reviewRequestTargetOk({ status: "pending", purged: false }), true);
  assert.equal(reviewRequestTargetOk({ status: "rejected", purged: true }), false);
  assert.equal(reviewRequestTargetOk({ status: "approved", purged: false }), false);
});

test("item 9: who may do what on a request", () => {
  const viewer = access("viewer");
  const approver = access("approver");
  const open = { status: "open" as const };
  assert.equal(requestActionAllowed({ ...open, action: "approve", isReviewer: true, isAsker: false, access: viewer }), true);
  assert.equal(requestActionAllowed({ ...open, action: "approve", isReviewer: false, isAsker: true, access: approver }), false, "the asker decides in Review");
  assert.equal(requestActionAllowed({ ...open, action: "withdraw", isReviewer: true, isAsker: false, access: viewer }), false);
  assert.equal(requestActionAllowed({ ...open, action: "withdraw", isReviewer: false, isAsker: false, access: approver }), true);
  assert.equal(requestActionAllowed({ ...open, action: "comment", isReviewer: true, isAsker: false, access: viewer }), true);
  assert.equal(requestActionAllowed({ status: "done", action: "comment", isReviewer: true, isAsker: false, access: viewer }), false);
  assert.equal(parseReviewText("  hello  ", 10), "hello");
  assert.equal(parseReviewText("x".repeat(11), 10), null);
  assert.equal(parseReviewText("   ", 10), null);
});
