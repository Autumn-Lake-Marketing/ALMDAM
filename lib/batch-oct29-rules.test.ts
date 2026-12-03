/**
 * Batch of Oct 29, 2026: the pure rules (no database).
 *
 *   item 1  Watermarked means view only: the download rule is the picture rule (seesFileClean), share
 *           links download only when Full, expired files download only for Approvers and up, and the
 *           file page's Download follows the same rule.
 *   item 3  PDFs: a one-page PDF asks for page 1 only, and a page that fails to render never stops the
 *           reading. Real PDFium shows the root cause: page 2 of a one-page PDF cannot be drawn.
 *   item 4  The tag list shows every person's tag and the first 4 AI tags, then "+N".
 *   item 5  Access that ends: the choices, parsing, merging an approval with an existing share, and
 *           expired shares no longer counting.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { accessFor } from "./access-grant-rules";
import {
  ACCESS_EXPIRY_CHOICES,
  accessExpiresAt,
  accessExpiryDateValue,
  accessExpiryLabel,
  accessLive,
  mergeGuestGrant,
  parseAccessExpiry,
} from "./access-expiry-rules";
import { requiredRenditions, usableRenditions, visionRenditionTransforms, visionRenditionUrls } from "./ai-analysis-rules";
import { staffDownloadAllowed } from "./asset-expiry-rules";
import { fileActions } from "./file-action-rules";
import { FILE_LINK_MODE_HINT } from "./file-share-rules";
import { parseGuestDecisionBody } from "./guest-access-request-rules";
import { guestFileExpiresAt, guestFileStamp, guestShareWords, mergeGuestFiles } from "./guest-share-rules";
import { seesCleanPicture } from "./mcp-vision-rules";
import { AI_TAGS_SHOWN, mergeTagLists, moreAiTagsLabel, visibleTagItems } from "./tag-list-rules";
import { seesFileClean, shareLinkDownloads, viewOnlyForPerson } from "./view-only-rules";
import { multiPagePdf } from "./test-support/pdf-fixture";

const NOW = Date.parse("2026-10-29T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const FILE = "11111111-1111-4111-8111-111111111111";

// ---------------------------------------------------------------------------------------------
// Item 1: watermarked means view only
// ---------------------------------------------------------------------------------------------

test("item 1: the download rule is the picture rule, for every role and kind of file", () => {
  const approved = { status: "approved" };
  const restricted = { status: "restricted", restriction_reason: "manual" };
  const expired = { status: "restricted", restriction_reason: "asset_expired", expired_at: "2026-10-01T00:00:00Z" };
  const pending = { status: "pending" };
  for (const role of ["viewer", "contributor"] as const) {
    assert.equal(seesFileClean(approved, accessFor(role), FILE), true, role);
    for (const file of [restricted, expired, pending]) assert.equal(viewOnlyForPerson(file, accessFor(role), FILE), true, `${role} ${file.status}`);
  }
  for (const role of ["approver", "admin"] as const) {
    for (const file of [approved, restricted, expired, pending]) assert.equal(seesFileClean(file, accessFor(role), FILE), true, `${role} ${file.status}`);
  }
  // Guests: everything is watermarked, except files shared with them (and not restricted or expired).
  const guest = accessFor("guest");
  assert.equal(viewOnlyForPerson(approved, guest, FILE), true);
  const shared = { ...guest, guestFiles: [{ assetId: FILE, level: "full" as const }] };
  assert.equal(seesFileClean(approved, shared, FILE), true);
  assert.equal(viewOnlyForPerson(restricted, shared, FILE), true, "a shared restricted file stays watermarked, so view only");
  // The AI picture rule is the same function.
  for (const access of [guest, shared, accessFor("viewer"), accessFor("approver")]) {
    for (const file of [approved, restricted, expired, pending]) assert.equal(seesCleanPicture(file, access, FILE), seesFileClean(file, access, FILE));
  }
});

test("item 1: share links download only when Full; the Share dialog says Watermarked is view only", () => {
  assert.equal(shareLinkDownloads("full"), true);
  assert.equal(shareLinkDownloads("watermarked"), false);
  assert.equal(shareLinkDownloads(null), false);
  assert.match(FILE_LINK_MODE_HINT.watermarked, /View only: no downloads/);
});

test("item 1: expired files download only at Approver and up, whatever the bypass role says", () => {
  const expired = { status: "restricted", restrictionReason: "asset_expired", expiryEnabled: true };
  assert.equal(staffDownloadAllowed({ ...expired, role: "viewer", bypassRole: "viewer" }), false, "a viewer sees it watermarked");
  assert.equal(staffDownloadAllowed({ ...expired, role: "contributor", bypassRole: "viewer" }), false);
  assert.equal(staffDownloadAllowed({ ...expired, role: "approver", bypassRole: "approver" }), true);
  assert.equal(staffDownloadAllowed({ ...expired, role: "approver", bypassRole: "admin" }), false, "the bypass role still applies above Approver");
  assert.equal(staffDownloadAllowed({ ...expired, role: "admin", bypassRole: "admin" }), true);
});

test("item 1: the file page's Download follows the same rule", () => {
  const base = {
    assetId: FILE,
    purged: false,
    brandingFile: false,
    aiTaggable: true,
    flags: { aiTagging: true, expiry: true, photoReleases: true, embeds: true, bulk: true, branding: true },
  };
  assert.equal(fileActions({ ...base, access: accessFor("viewer"), status: "approved" }).download, true);
  assert.equal(fileActions({ ...base, access: accessFor("viewer"), status: "restricted", restrictionReason: "asset_expired" }).download, false);
  assert.equal(fileActions({ ...base, access: accessFor("viewer"), status: "approved", expiredAt: "2026-10-01T00:00:00Z" }).download, false);
  assert.equal(fileActions({ ...base, access: accessFor("approver"), status: "restricted", restrictionReason: "manual" }).download, true);
  const guestFull = { ...accessFor("guest"), guestFiles: [{ assetId: FILE, level: "full" as const }] };
  assert.equal(fileActions({ ...base, access: guestFull, status: "approved" }).download, true);
  assert.equal(fileActions({ ...base, access: guestFull, status: "restricted", restrictionReason: "manual" }).download, false);
  assert.equal(fileActions({ ...base, access: accessFor("guest"), status: "approved" }).download, false);
});

// ---------------------------------------------------------------------------------------------
// Item 3: PDFs get AI tags
// ---------------------------------------------------------------------------------------------

test("item 3: a one-page PDF asks for page 1 only; an unknown page count still asks for page 2", () => {
  assert.deepEqual(visionRenditionTransforms("application/pdf", "flyer.pdf", 1), ["pg_1,c_limit,w_1536,h_1536,f_jpg,q_auto"]);
  assert.deepEqual(visionRenditionTransforms("application/pdf", "flyer.pdf", 3), [
    "pg_1,c_limit,w_1536,h_1536,f_jpg,q_auto",
    "pg_2,c_limit,w_1536,h_1536,f_jpg,q_auto",
  ]);
  assert.equal(visionRenditionTransforms("application/pdf", "flyer.pdf")?.length, 2);
  const url = "https://res.cloudinary.com/demo/image/upload/v1/asset-library/x/abc.pdf";
  assert.deepEqual(visionRenditionUrls(url, "application/pdf", "flyer.pdf", 1), [
    "https://res.cloudinary.com/demo/image/upload/pg_1,c_limit,w_1536,h_1536,f_jpg,q_auto/v1/asset-library/x/abc.pdf",
  ]);
  // Photos are unchanged.
  assert.deepEqual(visionRenditionTransforms("image/jpeg", "porch.jpg", 1), ["c_limit,w_1024,h_1024,f_jpg,q_auto"]);
});

test("item 3: only the first picture is required; a missing page 2 never stops the reading", () => {
  assert.equal(requiredRenditions(["a", "b"]), 1);
  assert.equal(requiredRenditions([]), 0);
  assert.deepEqual(usableRenditions(["page1", null]), ["page1"]);
  assert.deepEqual(usableRenditions(["page1", "page2"]), ["page1", "page2"]);
  assert.equal(usableRenditions([null, "page2"]), null);
  assert.equal(usableRenditions([null]), null);
  assert.equal(usableRenditions([]), null);
});

test("item 3 root cause, on real PDFium: page 2 of a one-page PDF cannot be drawn, page 1 can", async () => {
  const { parseCloudinaryChain } = await import("./image-ops");
  const { runImageJob, EngineError } = await import("./image-engine");
  const pdf = multiPagePdf([["Spring open house", "One page only."]]);
  const page = (n: number) => {
    const job = parseCloudinaryChain(`pg_${n},c_limit,w_1536,h_1536,f_jpg,q_auto`, { mime: "application/pdf", extension: "pdf" });
    assert.ok(job, "the vision chain runs on the engine");
    return job;
  };
  const first = await runImageJob(pdf, "application/pdf", page(1));
  assert.equal(first.contentType, "image/jpeg");
  await assert.rejects(
    () => runImageJob(pdf, "application/pdf", page(2)),
    (error: unknown) => error instanceof EngineError && /page does not exist/.test(error.message),
  );
});

// ---------------------------------------------------------------------------------------------
// Item 4: the first 4 AI tags, then "+N"
// ---------------------------------------------------------------------------------------------

test("item 4: every person's tag, the first 4 AI tags, then +N; expanded shows all with Show less", () => {
  const ai = Array.from({ length: 10 }, (_, i) => `ai${i + 1}`);
  const items = mergeTagLists(["porch", "spring"], ai);
  assert.equal(AI_TAGS_SHOWN, 4);
  const folded = visibleTagItems(items, false);
  assert.deepEqual(
    folded.shown.map((item) => item.name),
    ["porch", "spring", "ai1", "ai2", "ai3", "ai4"],
  );
  assert.equal(folded.hidden, 6);
  assert.equal(folded.collapsible, false);
  assert.equal(moreAiTagsLabel(6), "Show 6 more AI tags");
  assert.equal(moreAiTagsLabel(1), "Show 1 more AI tag");
  const open = visibleTagItems(items, true);
  assert.equal(open.shown.length, 12);
  assert.equal(open.hidden, 0);
  assert.equal(open.collapsible, true);
});

test("item 4: no chip at 4 AI tags or fewer; people's tags are never hidden; a word in both counts once", () => {
  const four = mergeTagLists(["a", "b", "c", "d", "e", "f"], ["x1", "x2", "x3", "x4"]);
  assert.deepEqual(visibleTagItems(four, false), { shown: four, hidden: 0, collapsible: false });
  assert.deepEqual(visibleTagItems(four, true).collapsible, false);
  // "Porch" is a person's tag and an AI tag: it shows once, as a person's tag, and is not counted in +N.
  const mixed = mergeTagLists(["Porch"], ["porch", "sun", "chair", "tree", "lawn", "sky"]);
  const view = visibleTagItems(mixed, false);
  assert.deepEqual(view.shown.map((item) => item.name), ["Porch", "sun", "chair", "tree", "lawn"]);
  assert.equal(view.hidden, 1);
  assert.equal(visibleTagItems([], false).hidden, 0);
});

// ---------------------------------------------------------------------------------------------
// Item 5: access that ends
// ---------------------------------------------------------------------------------------------

test("item 5: the choices are Never, 1 day, 1 week, 1 month, or a date (Never first)", () => {
  assert.deepEqual([...ACCESS_EXPIRY_CHOICES], ["never", "1d", "1w", "1m", "date"]);
  assert.deepEqual(accessExpiresAt("never", null, NOW), { ok: true, expiresAt: null });
  assert.deepEqual(accessExpiresAt("1d", null, NOW), { ok: true, expiresAt: "2026-10-30T15:00:00.000Z" });
  assert.deepEqual(accessExpiresAt("1w", null, NOW), { ok: true, expiresAt: "2026-11-05T15:00:00.000Z" });
  assert.deepEqual(accessExpiresAt("1m", null, NOW), { ok: true, expiresAt: "2026-11-29T15:00:00.000Z" });
  // A month from Jan 31 is the last day of February.
  assert.deepEqual(accessExpiresAt("1m", null, Date.parse("2027-01-31T09:00:00Z")), { ok: true, expiresAt: "2027-02-28T09:00:00.000Z" });
  // A date is the last day of access: it ends when the next day starts (UTC).
  assert.deepEqual(accessExpiresAt("date", "2026-11-15", NOW), { ok: true, expiresAt: "2026-11-16T00:00:00.000Z" });
  assert.deepEqual(accessExpiresAt("date", "2026-10-29", NOW), { ok: true, expiresAt: "2026-10-30T00:00:00.000Z" }, "today is allowed");
  assert.equal(accessExpiresAt("date", "2026-10-28", NOW).ok, false, "yesterday is refused");
  assert.equal(accessExpiresAt("date", "2026-02-30", NOW).ok, false);
  assert.equal(accessExpiresAt("date", "", NOW).ok, false);
  assert.equal(accessExpiresAt("date", "2035-01-01", NOW).ok, false, "more than five years ahead");
});

test("item 5: request bodies: absent keeps the end, null or never clears it, and the rest are checked", () => {
  assert.deepEqual(parseAccessExpiry(undefined, NOW), { ok: true, unchanged: true });
  assert.deepEqual(parseAccessExpiry(null, NOW), { ok: true, unchanged: false, expiresAt: null });
  assert.deepEqual(parseAccessExpiry("never", NOW), { ok: true, unchanged: false, expiresAt: null });
  assert.deepEqual(parseAccessExpiry("1d", NOW), { ok: true, unchanged: false, expiresAt: "2026-10-30T15:00:00.000Z" });
  assert.deepEqual(parseAccessExpiry("2026-11-15", NOW), { ok: true, unchanged: false, expiresAt: "2026-11-16T00:00:00.000Z" });
  // The pages send the end of the chosen day in the browser's own time zone.
  assert.deepEqual(parseAccessExpiry("2026-11-16T05:00:00.000Z", NOW), { ok: true, unchanged: false, expiresAt: "2026-11-16T05:00:00.000Z" });
  assert.deepEqual(parseAccessExpiry("2026-11-16T00:00:00-05:00", NOW), { ok: true, unchanged: false, expiresAt: "2026-11-16T05:00:00.000Z" });
  for (const bad of ["date", "forever", "2026-10-01T00:00:00Z", 7, {}, "2026-13-01"]) assert.equal(parseAccessExpiry(bad, NOW).ok, false, String(bad));
});

test("item 5: a grant counts until its end; labels and the date field read it back", () => {
  assert.equal(accessLive(null, NOW), true);
  assert.equal(accessLive("2026-10-29T15:00:01Z", NOW), true);
  assert.equal(accessLive("2026-10-29T15:00:00Z", NOW), false, "the end itself no longer counts");
  assert.equal(accessLive("2026-10-01T00:00:00Z", NOW), false);
  assert.equal(accessExpiryLabel(null), "Never expires");
  assert.equal(accessExpiryLabel("2026-11-16T00:00:00.000Z", { timeZone: "UTC" }), "Until Nov 16, 2026, 12:00 AM");
  assert.equal(accessExpiryDateValue("2026-11-16T00:00:00.000Z"), "2026-11-15", "the last day of access");
  assert.equal(accessExpiryDateValue(null), "");
});

test("item 5: approving never lowers a live share; same level keeps the later end; expired counts as none", () => {
  const week = new Date(NOW + 7 * DAY).toISOString();
  const day = new Date(NOW + DAY).toISOString();
  const past = new Date(NOW - DAY).toISOString();
  assert.deepEqual(mergeGuestGrant(null, { level: "viewer", expiresAt: day }, NOW), { level: "viewer", expiresAt: day });
  assert.deepEqual(mergeGuestGrant({ level: "viewer", expiresAt: week }, { level: "viewer", expiresAt: day }, NOW), { level: "viewer", expiresAt: week });
  assert.deepEqual(mergeGuestGrant({ level: "viewer", expiresAt: day }, { level: "viewer", expiresAt: null }, NOW), { level: "viewer", expiresAt: null });
  assert.deepEqual(mergeGuestGrant({ level: "full", expiresAt: null }, { level: "viewer", expiresAt: day }, NOW), { level: "full", expiresAt: null });
  assert.deepEqual(mergeGuestGrant({ level: "viewer", expiresAt: null }, { level: "full", expiresAt: day }, NOW), { level: "full", expiresAt: day });
  assert.deepEqual(mergeGuestGrant({ level: "full", expiresAt: past }, { level: "viewer", expiresAt: day }, NOW), { level: "viewer", expiresAt: day });
});

test("item 5: a Guest's files leave out ended shares; collections (no end) and the stronger level win", () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const day = new Date(NOW + DAY).toISOString();
  const week = new Date(NOW + 7 * DAY).toISOString();
  const grants = mergeGuestFiles(
    [
      { asset_id: A, level: "full", expires_at: day },
      { asset_id: A, level: "full", expires_at: week },
      { asset_id: B, level: "viewer", expires_at: new Date(NOW - 1).toISOString() },
      { asset_id: C, level: "viewer", expires_at: day },
      { asset_id: C, level: "viewer" },
    ],
    NOW,
  );
  assert.deepEqual(grants, [
    { assetId: A, level: "full", expiresAt: week },
    { assetId: C, level: "viewer" },
  ]);
  const guest = { role: "guest" as const, guestFiles: grants };
  assert.equal(guestFileExpiresAt(guest, A), week);
  assert.equal(guestFileExpiresAt(guest, B), null);
  assert.equal(guestFileExpiresAt(guest, C), null);
  // The access stamp changes when an end changes, so an open tab refreshes.
  assert.notEqual(guestFileStamp(grants), guestFileStamp([{ assetId: A, level: "full", expiresAt: day }, { assetId: C, level: "viewer" }]));
});

test("item 5: approving a request takes how long access lasts (Never by default)", () => {
  const body = { all: "approve" };
  const plain = parseGuestDecisionBody(body, NOW);
  assert.ok(!("error" in plain));
  assert.equal(plain.expiresAt, null);
  const week = parseGuestDecisionBody({ ...body, expires: "1w" }, NOW);
  assert.ok(!("error" in week));
  assert.equal(week.expiresAt, "2026-11-05T15:00:00.000Z");
  const dated = parseGuestDecisionBody({ decisions: [{ asset_id: FILE, decision: "approve" }], expires: "2026-11-15" }, NOW);
  assert.ok(!("error" in dated));
  assert.equal(dated.expiresAt, "2026-11-16T00:00:00.000Z");
  assert.ok("error" in parseGuestDecisionBody({ ...body, expires: "2020-01-01" }, NOW));
  assert.ok("error" in parseGuestDecisionBody({ ...body, expires: "sometime" }, NOW));
});

test("item 5: Activity words say when access ends", () => {
  assert.equal(guestShareWords({ subject: "Gus", from: "none", to: "full" }), "Shared with Gus (Full access)");
  assert.equal(
    guestShareWords({ subject: "Gus", from: "none", to: "viewer", expiresAt: "2026-11-16T00:00:00.000Z" }),
    "Shared with Gus (Viewer, until Nov 16, 2026, 12:00 AM UTC)",
  );
  assert.equal(guestShareWords({ subject: "Gus", from: "viewer", to: "viewer", expiresAt: null }), "Gus: Viewer, no end date");
  assert.equal(guestShareWords({ subject: "Gus", from: "viewer", to: "none", expiresAt: "2026-11-16T00:00:00.000Z" }), "Stopped sharing with Gus");
});
