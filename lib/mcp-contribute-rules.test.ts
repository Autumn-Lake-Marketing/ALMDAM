import assert from "node:assert/strict";
import test from "node:test";
import { CLOUDINARY_MAX_BYTES } from "./large-upload";
import { MAX_ORIGINAL_BYTES, SUPABASE_ORIGINAL_MAX_BYTES } from "./originals-config";
import {
  AI_PART_URL_BATCH,
  AI_UPLOAD_TTL_MS,
  canEditAssetDetails,
  canEditAssetTags,
  canSuggestAssetTags,
  collectionAddAllowed,
  confirmationNeeded,
  describeDuplicate,
  duplicateDecision,
  duplicateView,
  fulfilShareRecord,
  parseDropboxSource,
  partNumbersToSign,
  planAiUpload,
  requestRecordFromArgs,
  sharedLinkToDirect,
  shareOpenerLabel,
  sniffPreviewMime,
  uploadExpired,
  uploadProgress,
  type DuplicateMatchLite,
} from "./mcp-contribute-rules";
import { parseAccessRequestBody, parseStaffRequestBody } from "./asset-request-rules";
import { parseLibraryShareBody } from "./library-share";
import { parseShareAccessBody } from "./share-access-rules";

const MB = 1024 * 1024;
const GB = 1024 * MB;

test("upload part math: same thresholds and part sizes as the Upload page", () => {
  const cases: {
    label: string;
    size: number;
    mime: string;
    max?: number;
    want: { route: string; method: string; partSize: number | null; partCount: number; previewAllowed: boolean } | { error: RegExp };
  }[] = [
    { label: "small photo: one PUT", size: 3 * MB, mime: "image/jpeg", want: { route: "direct", method: "single_put", partSize: null, partCount: 1, previewAllowed: false } },
    { label: "exactly the Cloudinary limit", size: CLOUDINARY_MAX_BYTES, mime: "image/png", want: { route: "direct", method: "single_put", partSize: null, partCount: 1, previewAllowed: false } },
    { label: "big photo: multipart plus optional preview", size: 25 * MB, mime: "image/jpeg", want: { route: "reduce", method: "multipart", partSize: 8 * MB, partCount: 4, previewAllowed: true } },
    { label: "big PDF: storage only", size: 11 * MB, mime: "application/pdf", want: { route: "storage_only", method: "multipart", partSize: 8 * MB, partCount: 2, previewAllowed: false } },
    { label: "big TIFF: storage only", size: 40 * MB, mime: "image/tiff", want: { route: "storage_only", method: "multipart", partSize: 8 * MB, partCount: 5, previewAllowed: false } },
    { label: "video up to 100 MB: one PUT", size: 90 * MB, mime: "video/mp4", want: { route: "direct", method: "single_put", partSize: null, partCount: 1, previewAllowed: false } },
    { label: "video over 100 MB: storage only", size: 300 * MB, mime: "video/mp4", want: { route: "storage_only", method: "multipart", partSize: 32 * MB, partCount: 10, previewAllowed: false } },
    { label: "100 GB: grows parts to stay under 10,000", size: 100 * GB, mime: "video/quicktime", want: { route: "storage_only", method: "multipart", partSize: 32 * MB, partCount: 3200, previewAllowed: false } },
    { label: "over the cap", size: MAX_ORIGINAL_BYTES + 1, mime: "video/mp4", want: { error: /bigger than 100 GB/ } },
    { label: "over the Supabase cap", size: 250 * MB, mime: "video/mp4", max: SUPABASE_ORIGINAL_MAX_BYTES, want: { error: /bigger than 200 MB/ } },
    { label: "empty file", size: 0, mime: "image/jpeg", want: { error: /empty/ } },
    { label: "fractional size", size: 1.5, mime: "image/jpeg", want: { error: /whole number/ } },
  ];
  for (const c of cases) {
    const out = planAiUpload({ filename: "f", size: c.size, mime: c.mime, maxBytes: c.max ?? MAX_ORIGINAL_BYTES });
    if ("error" in c.want) {
      assert.equal(out.ok, false, c.label);
      if (!out.ok) assert.match(out.error, c.want.error, c.label);
    } else {
      assert.equal(out.ok, true, c.label);
      if (out.ok) assert.deepEqual(out.plan, c.want, c.label);
    }
  }
});

test("upload progress counts parts R2 holds at the planned size; the rest are missing", () => {
  const size = 20 * MB;
  const part = 8 * MB;
  const cases: { label: string; listed: { partNumber: number; etag: string; size: number }[]; want: ReturnType<typeof uploadProgress> }[] = [
    { label: "nothing yet", listed: [], want: { partsDone: 0, partCount: 3, bytesDone: 0, missing: [1, 2, 3] } },
    {
      label: "two of three",
      listed: [
        { partNumber: 1, etag: "a", size: part },
        { partNumber: 3, etag: "c", size: 4 * MB },
      ],
      want: { partsDone: 2, partCount: 3, bytesDone: 12 * MB, missing: [2] },
    },
    {
      label: "a short part does not count",
      listed: [{ partNumber: 1, etag: "a", size: part - 1 }],
      want: { partsDone: 0, partCount: 3, bytesDone: 0, missing: [1, 2, 3] },
    },
  ];
  for (const c of cases) assert.deepEqual(uploadProgress(size, part, c.listed), c.want, c.label);
});

test("part URLs are signed in batches from a starting part", () => {
  const missing = Array.from({ length: 250 }, (_, i) => i + 1);
  assert.equal(partNumbersToSign(missing).length, AI_PART_URL_BATCH);
  assert.deepEqual(partNumbersToSign(missing, 245), [245, 246, 247, 248, 249, 250]);
  assert.deepEqual(partNumbersToSign([2, 7, 9], 3, 1), [7]);
  assert.deepEqual(partNumbersToSign([], 1), []);
});

test("a preview copy must be a JPEG, PNG, or WebP by its bytes", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const text = (value: string) => new Uint8Array([...value].map((c) => c.charCodeAt(0)));
  const cases: [Uint8Array, string | null][] = [
    [bytes(0xff, 0xd8, 0xff, 0xe0), "image/jpeg"],
    [bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00), "image/png"],
    [new Uint8Array([...text("RIFF"), 0, 0, 0, 0, ...text("WEBP")]), "image/webp"],
    [new Uint8Array([...text("RIFF"), 0, 0, 0, 0, ...text("WAVE")]), null],
    [text("%PDF-1.7"), null],
    [bytes(0xff, 0xd8), null],
    [new Uint8Array(0), null],
  ];
  for (const [head, want] of cases) assert.equal(sniffPreviewMime(head), want);
});

test("unfinished uploads expire after 48 hours", () => {
  const now = Date.UTC(2026, 9, 14, 12);
  assert.equal(uploadExpired(new Date(now - AI_UPLOAD_TTL_MS + 1000), now), false);
  assert.equal(uploadExpired(new Date(now - AI_UPLOAD_TTL_MS), now), true);
  assert.equal(uploadExpired("not a date", now), true);
});

test("duplicate decision: a match stops the upload until the AI chooses", () => {
  const match: DuplicateMatchLite = { id: "a1", filename: "x.jpg", status: "approved", kind: "hash" };
  const cases: { label: string; match: DuplicateMatchLite | null; choice?: "upload_anyway" | "add_version" | "skip"; want: string; assetId?: string }[] = [
    { label: "no match uploads", match: null, want: "upload" },
    { label: "no match ignores skip", match: null, choice: "skip", want: "upload" },
    { label: "no match ignores add_version", match: null, choice: "add_version", want: "upload" },
    { label: "match without a choice asks", match, want: "ask" },
    { label: "upload anyway", match, choice: "upload_anyway", want: "upload" },
    { label: "skip", match, choice: "skip", want: "skip" },
    { label: "new version of the match", match, choice: "add_version", want: "version", assetId: "a1" },
  ];
  for (const c of cases) {
    const out = duplicateDecision(c.match, c.choice);
    assert.equal(out.action, c.want, c.label);
    if (out.action === "version") assert.equal(out.assetId, c.assetId, c.label);
  }
});

test("duplicate messages say how it matched and call out rejected and archived files", () => {
  const cases: { match: DuplicateMatchLite; includes: string[]; rejected: boolean }[] = [
    { match: { id: "1", filename: "a.jpg", status: "approved", kind: "hash" }, includes: ["This exact file", "Approved"], rejected: false },
    { match: { id: "2", filename: "b.jpg", status: "pending", kind: "filename" }, includes: ["same name", "Pending review", "different picture"], rejected: false },
    { match: { id: "3", filename: "c.jpg", status: "rejected", kind: "hash" }, includes: ["Rejected", "rejected before"], rejected: true },
    { match: { id: "4", filename: "d.jpg", status: "archived", kind: "filename" }, includes: ["archived"], rejected: false },
  ];
  for (const c of cases) {
    const text = describeDuplicate(c.match);
    for (const piece of c.includes) assert.ok(text.includes(piece), `${c.match.id}: ${piece}`);
    const view = duplicateView(c.match);
    assert.equal(view.asset_id, c.match.id);
    assert.equal("previously_rejected" in view, c.rejected);
    assert.deepEqual(Object.keys(view.choices), ["upload_anyway", "add_version", "skip"]);
  }
});

test("confirmation thresholds", () => {
  const cases: { tool: string; count: number; liveLinks?: number; want: boolean }[] = [
    { tool: "add_tags", count: 10, want: false },
    { tool: "add_tags", count: 11, want: true },
    { tool: "remove_tags", count: 1, want: false },
    { tool: "remove_tags", count: 2, want: true },
    { tool: "add_to_collection", count: 3, want: false },
    { tool: "add_to_collection", count: 3, liveLinks: 1, want: true },
    { tool: "add_to_collection", count: 11, want: true },
    { tool: "fulfill_request", count: 1, want: true },
    { tool: "update_asset_details", count: 1, want: false },
  ];
  for (const c of cases) assert.equal(confirmationNeeded(c), c.want, `${c.tool} ${c.count} ${c.liveLinks ?? 0}`);
});

test("which files a role may tag, edit, or put in a collection", () => {
  const statuses = ["pending", "approved", "restricted", "rejected", "archived"];
  // Tags after upload: Approvers and Admins only, contributors' own files included (phase 2, M2).
  // Suggestions stay readable for contributors on Library files.
  const cases: { role: "viewer" | "contributor" | "approver" | "admin"; tags: string[]; suggest: string[]; details: boolean }[] = [
    { role: "viewer", tags: [], suggest: [], details: false },
    { role: "contributor", tags: [], suggest: ["approved", "restricted"], details: false },
    { role: "approver", tags: statuses, suggest: statuses, details: true },
    { role: "admin", tags: statuses, suggest: statuses, details: true },
  ];
  for (const c of cases) {
    assert.deepEqual(statuses.filter((s) => canEditAssetTags(c.role, s)), c.tags, c.role);
    assert.deepEqual(statuses.filter((s) => canSuggestAssetTags(c.role, s)), c.suggest, c.role);
    assert.equal(canEditAssetDetails(c.role), c.details, c.role);
  }
  assert.deepEqual(statuses.filter(collectionAddAllowed), ["approved", "restricted"]);
});

test("Dropbox shared links become direct download links; folders and other hosts are refused", () => {
  const cases: { input: string; want: { link: string; name: string } | RegExp }[] = [
    {
      input: "https://www.dropbox.com/scl/fi/abc123/Garden%20Party.jpg?rlkey=xyz&st=q1&dl=0",
      want: { link: "https://dl.dropboxusercontent.com/scl/fi/abc123/Garden%20Party.jpg?rlkey=xyz&st=q1&dl=1", name: "Garden Party.jpg" },
    },
    {
      input: "https://www.dropbox.com/s/k9/logo.png?dl=0",
      want: { link: "https://dl.dropboxusercontent.com/s/k9/logo.png?dl=1", name: "logo.png" },
    },
    {
      input: "https://dl.dropboxusercontent.com/s/k9/logo.png?dl=1",
      want: { link: "https://dl.dropboxusercontent.com/s/k9/logo.png?dl=1", name: "logo.png" },
    },
    { input: "https://www.dropbox.com/scl/fo/abc/folder?rlkey=x", want: /folder/ },
    { input: "https://www.dropbox.com/sh/abc/xyz", want: /folder/ },
    { input: "https://evil.example.com/s/k9/logo.png", want: /not a Dropbox link/ },
    { input: "http://www.dropbox.com/s/k9/logo.png", want: /not a Dropbox link/ },
    { input: "https://www.dropbox.com/home/Photos", want: /not a shared file link/ },
    { input: "not a url", want: /not a Dropbox link/ },
  ];
  for (const c of cases) {
    const out = sharedLinkToDirect(c.input);
    if (c.want instanceof RegExp) {
      assert.ok("error" in out, c.input);
      if ("error" in out) assert.match(out.error, c.want, c.input);
    } else {
      assert.deepEqual(out, c.want, c.input);
    }
  }
});

test("Dropbox source: a path or a shared link, never both", () => {
  const cases: { input: { path?: string; shared_link?: string }; want: Record<string, unknown> | RegExp }[] = [
    { input: { path: "/Marketing/2026/fall.jpg" }, want: { ok: true, kind: "path", id: "/Marketing/2026/fall.jpg", name: "fall.jpg" } },
    { input: { path: "Marketing/fall.jpg" }, want: { ok: true, kind: "path", id: "/Marketing/fall.jpg", name: "fall.jpg" } },
    { input: { path: "id:AbC123" }, want: { ok: true, kind: "path", id: "id:AbC123", name: "id:AbC123" } },
    { input: { path: "/a/../b.jpg" }, want: /not valid/ },
    { input: { path: "/" }, want: /not valid/ },
    { input: { path: "/a.jpg", shared_link: "https://www.dropbox.com/s/k/a.jpg" }, want: /not both/ },
    { input: {}, want: /Give a Dropbox path/ },
    {
      input: { shared_link: "https://www.dropbox.com/s/k/a.jpg?dl=0" },
      want: { ok: true, kind: "link", link: "https://dl.dropboxusercontent.com/s/k/a.jpg?dl=1", name: "a.jpg" },
    },
  ];
  for (const c of cases) {
    const out = parseDropboxSource(c.input);
    if (c.want instanceof RegExp) {
      assert.equal(out.ok, false, JSON.stringify(c.input));
      if (!out.ok) assert.match(out.error, c.want);
    } else {
      assert.deepEqual(out, c.want, JSON.stringify(c.input));
    }
  }
});

test("request rules: create_request arguments pass the same parsers as the request form", () => {
  const file = parseStaffRequestBody(
    requestRecordFromArgs({
      title: "Fall photos for Maple Grove",
      details: "Outdoor, residents optional",
      due_on: "2026-11-01",
      identifiable_people: "unsure",
      intended_uses: ["social", "print"],
      kinds: ["photo"],
    }),
  );
  assert.ok("input" in file);
  if ("input" in file) {
    assert.equal(file.input.title, "Fall photos for Maple Grove");
    assert.equal(file.input.due_on, "2026-11-01");
    assert.equal(file.input.identifiable_residents, "unsure");
    assert.deepEqual(file.input.intended_uses, ["social", "print"]);
    assert.deepEqual(file.input.deliverable_kinds, ["photo"]);
    assert.equal(file.input.facility_id, null);
  }
  const cases: { label: string; record: Record<string, unknown>; access: boolean; error: RegExp }[] = [
    { label: "a file request needs a title", record: requestRecordFromArgs({ title: "  " }), access: false, error: /what you need/ },
    { label: "bad intended use", record: requestRecordFromArgs({ title: "x", intended_uses: ["billboard"] }), access: false, error: /Intended use/ },
    { label: "access needs a file", record: requestRecordFromArgs({ type: "access", reason: "For the gala" }), access: true, error: /Asset is required/ },
    {
      label: "access needs a reason",
      record: requestRecordFromArgs({ type: "access", asset_id: "0b7c2f5e-2a4e-4d55-9a57-3d0f4f1f9a10" }),
      access: true,
      error: /reason is required/,
    },
  ];
  for (const c of cases) {
    const out = c.access ? parseAccessRequestBody(c.record) : parseStaffRequestBody(c.record);
    assert.ok("error" in out, c.label);
    if ("error" in out) assert.match(out.error, c.error, c.label);
  }
  const access = parseAccessRequestBody(
    requestRecordFromArgs({ type: "access", asset_id: "0b7c2f5e-2a4e-4d55-9a57-3d0f4f1f9a10", reason: "Gala slideshow" }),
  );
  assert.ok("input" in access);
});

test("request rules: fulfill share options map onto the share-link parsers", () => {
  const now = Date.UTC(2026, 9, 14, 12);
  const access = { passwordEnabled: true, loginEnabled: true, requirePassword: true, defaultGate: "link" as const };

  const plain = fulfilShareRecord({}, now);
  const plainShare = parseLibraryShareBody(plain);
  const plainAccess = parseShareAccessBody(plain, access);
  assert.ok("input" in plainShare && "input" in plainAccess);
  if ("input" in plainShare && "input" in plainAccess) {
    assert.equal(plainShare.input.access_mode, "full");
    assert.equal(plainShare.input.expires_at, null);
    assert.equal(plainAccess.input.gate, "link");
  }

  const marked = fulfilShareRecord(
    { delivery: "watermarked", watermark_text: "Autumn Lake", who_can_open: "signed_in", allowed_emails: ["ada@autumnhc.net"], expires_in_days: 14 },
    now,
  );
  const markedShare = parseLibraryShareBody(marked);
  const markedAccess = parseShareAccessBody(marked, access);
  assert.ok("input" in markedShare && "input" in markedAccess);
  if ("input" in markedShare && "input" in markedAccess) {
    assert.equal(markedShare.input.access_mode, "watermarked");
    assert.equal(markedShare.input.watermark_text, "Autumn Lake");
    assert.equal(markedShare.input.expires_at, new Date(now + 14 * 86_400_000).toISOString());
    assert.equal(markedAccess.input.gate, "login");
    assert.deepEqual(markedAccess.input.allowedEmails, ["ada@autumnhc.net"]);
  }

  const noPassword = parseShareAccessBody(fulfilShareRecord({ who_can_open: "password" }, now), access);
  assert.ok("error" in noPassword);
  const offLogin = parseShareAccessBody(fulfilShareRecord({ who_can_open: "signed_in" }, now), { ...access, loginEnabled: false });
  assert.ok("error" in offLogin);

  assert.equal(shareOpenerLabel({}), "Anyone who has the link");
  assert.equal(shareOpenerLabel({ who_can_open: "signed_in" }), "Any signed-in ALMDAM person");
  assert.match(shareOpenerLabel({ who_can_open: "signed_in", allowed_emails: ["a@b.co"] }), /a@b\.co/);
});
