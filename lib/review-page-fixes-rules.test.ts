/**
 * Review page fixes (Oct 26, 2026): the pure rules behind each item. Database and route behaviour
 * is in lib/review-page-fixes-routes.test.ts.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  REVIEW_POLL_MS,
  REVIEW_REFOCUS_MIN_MS,
  decideReviewRefresh,
  reviewChangedNotice,
  reviewRefreshHold,
  reviewRowDirty,
} from "./review-refresh-rules";
import {
  batchCountLine,
  bulkApproveBlocked,
  bulkApproveWarning,
  bulkResultLine,
  planBulkApprove,
  reviewDecisionBody,
  skipReason,
} from "./review-bulk-rules";
import { AI_READING_GRACE_MS, aiReadingStatus, aiTagKey, aiTagsFromKeywords, phiRuleTagNames, planAiTagSync } from "./ai-tag-sync-rules";
import { FILE_NAME_REQUIRED, renameFile, splitFilename } from "./file-rename-rules";
import {
  CREATOR_USER_NOT_ALLOWED,
  CREATORS_REQUIRED,
  creatorDisplayName,
  creatorNameKey,
  parsePublicCreators,
  uploaderCreator,
} from "./creator-rules";
import {
  DISPLAY_NAME_NOT_EMAIL,
  DISPLAY_NAME_REQUIRED,
  isPossibleCreatorMatch,
  needsDisplayName,
  parseDisplayName,
  possibleMatchLine,
} from "./display-name-rules";
import { creatorsForViewer, seesFileProvenance, withoutProvenance } from "./asset-page-rules";

// ---------------------------------------------------------------------------------------------
// Item 1: refresh without Realtime
// ---------------------------------------------------------------------------------------------

test("item 1: a visible Review page refreshes on poll, focus, and coming back into view; a hidden one never polls", () => {
  const now = 1_000_000;
  const visible = { visible: true, hold: false, now, lastAt: now - REVIEW_POLL_MS };
  assert.equal(decideReviewRefresh({ ...visible, trigger: "poll" }), "refresh");
  assert.equal(decideReviewRefresh({ ...visible, trigger: "focus" }), "refresh");
  assert.equal(decideReviewRefresh({ ...visible, trigger: "visible" }), "refresh");
  for (const trigger of ["poll", "focus", "visible"] as const) {
    assert.equal(decideReviewRefresh({ ...visible, visible: false, trigger }), "skip", `hidden: ${trigger}`);
  }
  assert.equal(REVIEW_POLL_MS, 45_000);
});

test("item 1: focus and visibility firing together check once", () => {
  const now = 2_000_000;
  assert.equal(decideReviewRefresh({ trigger: "focus", visible: true, hold: false, now, lastAt: now - 100 }), "skip");
  assert.equal(decideReviewRefresh({ trigger: "visible", visible: true, hold: false, now, lastAt: now - REVIEW_REFOCUS_MIN_MS - 1 }), "refresh");
  // The poll itself is spaced by its timer.
  assert.equal(decideReviewRefresh({ trigger: "poll", visible: true, hold: false, now, lastAt: now - 100 }), "refresh");
});

test("item 1: unsaved edits or a running bulk action only check, and show a notice instead", () => {
  const now = 3_000_000;
  const held = { visible: true, hold: true, now, lastAt: 0 };
  for (const trigger of ["poll", "focus", "visible", "upload"] as const) {
    assert.equal(decideReviewRefresh({ ...held, trigger }), "check", trigger);
  }
  // An upload finishing while the tab is hidden still checks (the notice waits for them).
  assert.equal(decideReviewRefresh({ ...held, visible: false, trigger: "upload" }), "check");
  assert.equal(reviewRefreshHold({ dirtyRows: 0, bulkDraft: false, bulkRunning: false }), false);
  assert.equal(reviewRefreshHold({ dirtyRows: 1, bulkDraft: false, bulkRunning: false }), true);
  assert.equal(reviewRefreshHold({ dirtyRows: 0, bulkDraft: true, bulkRunning: false }), true);
  assert.equal(reviewRefreshHold({ dirtyRows: 0, bulkDraft: false, bulkRunning: true }), true);
  assert.equal(reviewChangedNotice({ renderedLatest: "2026-10-25 10:00", latest: "2026-10-25 11:00" }), "New uploads");
  assert.equal(reviewChangedNotice({ renderedLatest: "2026-10-25 11:00", latest: "2026-10-25 11:00" }), "This list changed");
});

test("item 1: a row is dirty when something typed differs from what the server sent", () => {
  const saved = { facilityIds: ["f1"], tags: ["Garden"], filename: "Spring", creators: ["u:1"] };
  assert.equal(reviewRowDirty(saved, { ...saved }), false);
  assert.equal(reviewRowDirty(saved, { ...saved, tags: ["garden"] }), false, "tag case alone is not a change");
  assert.equal(reviewRowDirty(saved, { ...saved, facilityIds: ["f2"] }), true);
  assert.equal(reviewRowDirty(saved, { ...saved, tagInput: "picnic" }), true);
  assert.equal(reviewRowDirty(saved, { ...saved, filename: "Spring flyer" }), true);
  assert.equal(reviewRowDirty(saved, { ...saved, creators: ["u:1", "n:studio north"] }), true);
  assert.equal(reviewRowDirty(saved, { ...saved, rejectReason: "Blurry" }), true);
  assert.equal(reviewRowDirty(saved, { ...saved, rejectReason: "  " }), false);
});

// ---------------------------------------------------------------------------------------------
// Items 5 and 6: the batch bar and Approve all
// ---------------------------------------------------------------------------------------------

test("item 6: Approve all names the files with unchecked PHI (or an open checklist) and can approve the rest", () => {
  const plan = planBulkApprove([
    { id: "a", filename: "mothers day.png", phiNeedsTick: false, checklistBlocked: false },
    { id: "b", filename: "bingo.jpg", phiNeedsTick: true, checklistBlocked: false },
    { id: "c", filename: "lunch.jpg", phiNeedsTick: true, checklistBlocked: true },
    { id: "d", filename: "garden.jpg", phiNeedsTick: true, checklistBlocked: false },
    { id: "e", filename: "staff.jpg", phiNeedsTick: false, checklistBlocked: true },
  ]);
  assert.deepEqual(plan.ready, ["a"]);
  assert.deepEqual(plan.phiUnchecked.map((item) => item.id), ["b", "c", "d"]);
  assert.deepEqual(plan.checklistBlocked.map((item) => item.id), ["e"]);
  assert.equal(bulkApproveBlocked(plan), 4);
  const warning = bulkApproveWarning(plan) ?? "";
  assert.match(warning, /^3 files have possible PHI that hasn't been checked: tick “I checked the flagged areas” on each, or approve the others\./);
  assert.match(warning, /1 file needs the privacy checklist finished/);
  assert.equal(bulkApproveWarning(planBulkApprove([{ id: "a", filename: "a.png", phiNeedsTick: false, checklistBlocked: false }])), null);
});

test("item 6: each file's PHI tick travels with its decision, on the row and in Approve all", () => {
  const base = { canEditLabels: true, facilityIds: ["f1"], tags: ["garden"] };
  assert.deepEqual(reviewDecisionBody({ ...base, action: "approve", phiChecked: true }), {
    action: "approve",
    facility_ids: ["f1"],
    tags: ["garden"],
    phi_checked: true,
  });
  assert.equal(reviewDecisionBody({ ...base, action: "approve" }).phi_checked, false);
  assert.equal("phi_checked" in reviewDecisionBody({ ...base, action: "restrict", phiChecked: true }), false);
  assert.equal(reviewDecisionBody({ ...base, action: "reject", rejectionReason: "Blurry" }).rejection_reason, "Blurry");
  // Labels and the name only with Edit tags; the name and Creators only when they changed.
  const noTags = reviewDecisionBody({ ...base, canEditLabels: false, action: "approve", filename: "New", creators: [{ name: "Jo" }] });
  assert.equal("facility_ids" in noTags || "tags" in noTags || "filename" in noTags, false);
  assert.deepEqual(noTags.creators, [{ name: "Jo" }]);
  assert.equal(reviewDecisionBody({ ...base, action: "approve", filename: "Spring flyer" }).filename, "Spring flyer");
  assert.equal("creators" in reviewDecisionBody({ ...base, action: "approve", creators: [] }), false);
});

test("item 6: the summary says plainly why a file was skipped", () => {
  assert.match(skipReason(409, { error: "Check the flagged areas before approving.", blockers: ["phi_flags_unreviewed"] }), /Possible PHI not checked yet/);
  assert.equal(skipReason(409, { error: "Privacy checklist incomplete: Release on file." }), "Privacy checklist incomplete: Release on file.");
  assert.equal(skipReason(403, {}), "You do not have access to that.");
  assert.equal(bulkResultLine({ action: "approve", done: 1, skipped: 3 }), "Approved 1 file. 3 files were not approved:");
  assert.equal(bulkResultLine({ action: "approve", done: 4, skipped: 0 }), "Approved 4 files.");
  assert.equal(bulkResultLine({ action: "reject", done: 2, skipped: 1 }), "Sent back 2 files. 1 file was not changed:");
  assert.equal(batchCountLine(2, 6), "2 selected · 6 left");
});

// ---------------------------------------------------------------------------------------------
// Items 3 and 12: AI tags from the image reading
// ---------------------------------------------------------------------------------------------

test("items 3 and 12: a reading's keywords become AI tags, cleaned, once each, minus removed ones", () => {
  assert.deepEqual(aiTagsFromKeywords(["  Garden ", "garden", "flowers", "", 7, "woman", "Sun  Hat"]), ["garden", "flowers", "sun hat"]);
  assert.deepEqual(aiTagsFromKeywords(["garden", "flowers"], new Set(["garden"])), ["flowers"]);
  assert.equal(aiTagsFromKeywords(Array.from({ length: 30 }, (_, i) => `word${i}`)).length, 15);
  assert.deepEqual(aiTagsFromKeywords(["x".repeat(61), "ok"]), ["ok"]);
  assert.equal(aiTagKey("  Sun   Hat "), "sun hat");
});

test("items 3 and 12: re-reading replaces the AI-tag set", () => {
  assert.deepEqual(planAiTagSync(["garden", "Flowers", "bench"], ["flowers", "picnic"]), { remove: ["garden", "bench"], add: ["picnic"] });
  assert.deepEqual(planAiTagSync(["garden"], ["Garden"]), { remove: [], add: [] }, "same tags: nothing to do");
});

test("items 3 and 12: tags from an earlier reading do not feed the PHI rules, so flags do not change", () => {
  assert.deepEqual(phiRuleTagNames(["badge", "monitor", "garden"], ["badge", "garden"]), ["monitor"]);
  assert.deepEqual(phiRuleTagNames(["lanyard"], null), ["lanyard"]);
});

test("item 3: 'AI is still reading' while a reading is queued or a new file has none yet", () => {
  const now = Date.parse("2026-10-26T12:00:00Z");
  const fresh = new Date(now - 60_000).toISOString();
  const old = new Date(now - AI_READING_GRACE_MS - 1).toISOString();
  assert.equal(aiReadingStatus({ readable: true, analysisStatus: null, createdAt: fresh, now }), "reading");
  assert.equal(aiReadingStatus({ readable: true, analysisStatus: "queued", createdAt: old, now }), "reading");
  assert.equal(aiReadingStatus({ readable: true, analysisStatus: "done", createdAt: fresh, now }), "done");
  assert.equal(aiReadingStatus({ readable: true, analysisStatus: null, createdAt: old, now }), "none");
  assert.equal(aiReadingStatus({ readable: true, analysisStatus: "error", createdAt: fresh, now }), "none");
  assert.equal(aiReadingStatus({ readable: false, analysisStatus: null, createdAt: fresh, now }), "none");
});

// ---------------------------------------------------------------------------------------------
// Item 4: rename before approval
// ---------------------------------------------------------------------------------------------

test("item 4: a new name keeps the uploaded extension", () => {
  assert.deepEqual(renameFile("Mother's Day flyer", "IMG_2041.png"), { ok: true, filename: "Mother's Day flyer.png", changed: true });
  assert.deepEqual(renameFile("Spring.PNG", "IMG_2041.png"), { ok: true, filename: "Spring.png", changed: true }, "typed extension dropped");
  assert.deepEqual(renameFile("Spring.jpg", "IMG_2041.png"), { ok: true, filename: "Spring.png", changed: true }, "the type cannot change");
  assert.deepEqual(renameFile("Report v1.2", "notes.pdf"), { ok: true, filename: "Report v1.2.pdf", changed: true });
  assert.deepEqual(renameFile("a/b\\c", "x.jpg"), { ok: true, filename: "a-b-c.jpg", changed: true });
  assert.deepEqual(renameFile("  IMG_2041 ", "IMG_2041.png"), { ok: true, filename: "IMG_2041.png", changed: false });
  assert.deepEqual(renameFile("   ", "IMG_2041.png"), { ok: false, error: FILE_NAME_REQUIRED });
  assert.deepEqual(renameFile(".png", "IMG_2041.png"), { ok: false, error: FILE_NAME_REQUIRED });
  assert.equal(renameFile("x".repeat(300), "a.png").ok, false);
  assert.deepEqual(splitFilename("Spring flyer.final.png"), { base: "Spring flyer.final", ext: ".png" });
  assert.deepEqual(splitFilename("README"), { base: "README", ext: "" });
});

// ---------------------------------------------------------------------------------------------
// Item 9: Creators on every path
// ---------------------------------------------------------------------------------------------

test("item 9: outside upload links need typed Creator names and never take an ALMDAM account", () => {
  assert.deepEqual(parsePublicCreators(undefined), { ok: false, error: CREATORS_REQUIRED });
  assert.deepEqual(parsePublicCreators([]), { ok: false, error: CREATORS_REQUIRED });
  assert.deepEqual(parsePublicCreators([{ user_id: "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c" }]), { ok: false, error: CREATOR_USER_NOT_ALLOWED });
  const ok = parsePublicCreators(["Jane Doe", "Studio North <hi@studio.example>"]);
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok ? ok.creators : [], [
    { userId: null, name: "Jane Doe", email: null },
    { userId: null, name: "Studio North", email: "hi@studio.example" },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Item 11: names, not emails
// ---------------------------------------------------------------------------------------------

test("item 11: a Creator shows the linked person's display name, else the email before the @", () => {
  assert.equal(creatorDisplayName({ name: "jane@autumnhc.net", email: "jane@autumnhc.net", displayName: "Jane Doe" }), "Jane Doe");
  assert.equal(creatorDisplayName({ name: "jane@autumnhc.net", email: "jane@autumnhc.net", displayName: null }), "jane");
  assert.equal(creatorDisplayName({ name: "Cory C", email: "cory@autumnhc.net" }), "Cory C");
  assert.equal(creatorDisplayName({ name: "Studio North", email: null }), "Studio North");
});

test("item 11: the uploader's default Creator is their display name, not their email", () => {
  const me = { id: "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c", email: "Jane@AutumnHC.net" };
  assert.equal(uploaderCreator(me, null, "Jane Doe").name, "Jane Doe");
  assert.equal(uploaderCreator(me, "J. Doe", "Jane Doe").name, "J. Doe", "a name typed at upload still wins");
  assert.equal(uploaderCreator(me, null, null).name, "jane@autumnhc.net");
});

test("item 11: display names are names, set once and asked for until then", () => {
  assert.deepEqual(parseDisplayName("  Jane   Doe "), { ok: true, name: "Jane Doe" });
  assert.deepEqual(parseDisplayName(""), { ok: false, error: DISPLAY_NAME_REQUIRED });
  assert.deepEqual(parseDisplayName("1234"), { ok: false, error: DISPLAY_NAME_REQUIRED });
  assert.deepEqual(parseDisplayName("jane@autumnhc.net"), { ok: false, error: DISPLAY_NAME_NOT_EMAIL });
  assert.equal(parseDisplayName("Jane <Doe>").ok, false);
  assert.equal(parseDisplayName("x".repeat(81)).ok, false);
  assert.equal(parseDisplayName("Zoë Ångström").ok, true);
  assert.equal(needsDisplayName(null, true), true);
  assert.equal(needsDisplayName("  ", true), true);
  assert.equal(needsDisplayName("Jane", true), false);
  assert.equal(needsDisplayName(null, false), false, "before the migration nobody is asked");
});

test("item 11: a possible match ignores case and spaces, and is only ever offered", () => {
  assert.equal(isPossibleCreatorMatch("Jane Doe", "jane  doe"), true);
  assert.equal(isPossibleCreatorMatch("Jane Doe", "Jane Does"), false);
  assert.equal(isPossibleCreatorMatch(null, "Jane Doe"), false);
  assert.equal(creatorNameKey(" Jane\tDOE "), "jane doe");
  assert.equal(possibleMatchLine(3, "Jane Doe"), "Possible match: 3 files credited to “Jane Doe”");
  assert.equal(possibleMatchLine(1, "Jane Doe"), "Possible match: 1 file credited to “Jane Doe”");
});

// ---------------------------------------------------------------------------------------------
// Item 10: what the file page sends below Approver
// ---------------------------------------------------------------------------------------------

test("item 10: who added or approved a file, and when, is blanked below Approver", () => {
  assert.equal(seesFileProvenance("viewer"), false);
  assert.equal(seesFileProvenance("contributor"), false);
  assert.equal(seesFileProvenance("guest"), false);
  assert.equal(seesFileProvenance("approver"), true);
  assert.equal(seesFileProvenance("admin"), true);
  const row = {
    id: "a",
    uploaded_by: "jane@autumnhc.net",
    created_at: "2026-10-20",
    submitted_at: "2026-10-20",
    approved_at: "2026-10-21",
    approved_by: "boss@autumnhc.net",
    rejected_at: null,
    rejected_by: null,
    restricted_at: null,
    updated_at: "2026-10-21",
    filename: "x.jpg",
  };
  const shown = withoutProvenance(row);
  assert.deepEqual(
    [shown.uploaded_by, shown.created_at, shown.submitted_at, shown.approved_at, shown.approved_by, shown.updated_at],
    [null, "", "", null, null, ""],
  );
  assert.equal(shown.filename, "x.jpg");
  assert.equal(JSON.stringify(shown).includes("jane@") || JSON.stringify(shown).includes("boss@"), false);
  const creators = [{ name: "Jane Doe", email: "jane@autumnhc.net", user_id: "u1" }];
  assert.equal(creatorsForViewer(creators, false)[0].email, null);
  assert.equal(creatorsForViewer(creators, true)[0].email, "jane@autumnhc.net");
});

test("item 11: Review upload titles say the uploader's display name when they have one", async () => {
  const { reviewBatchTitle, uploaderEmail } = await import("./review-groups");
  const base = { id: "a", source: "manual", upload_link_id: null, upload_link_name: null, created_at: "2026-10-25T10:00:00Z" };
  assert.equal(reviewBatchTitle({ ...base, uploaded_by: "cory.contributor@autumnlakemarketing.com" }), "cory.contributor");
  assert.equal(reviewBatchTitle({ ...base, uploaded_by: "cory.contributor@autumnlakemarketing.com", uploader_name: "Cory Contributor" }), "Cory Contributor");
  assert.equal(uploaderEmail("Cory C <Cory@AutumnHC.net>"), "cory@autumnhc.net");
  assert.equal(uploaderEmail("Dropbox"), null);
});
