import assert from "node:assert/strict";
import test from "node:test";
import {
  CREATORS_REQUIRED,
  CREATORS_TOO_MANY,
  CREATOR_BAD_ENTRY,
  CREATOR_NAME_TOO_LONG,
  canChangeCreators,
  confirmUserCreator,
  withUploaderName,
  creatorFromUploadedBy,
  creatorKey,
  creatorNames,
  creatorsForUpload,
  parseCreatorList,
  uploaderCreator,
} from "./creator-rules";

const USER = "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c";

test("uploaded_by → Creator, the same way the migration backfills it", () => {
  assert.deepEqual(creatorFromUploadedBy("Jane Doe <Jane@AutumnLakeMarketing.com>"), {
    name: "Jane Doe",
    email: "jane@autumnlakemarketing.com",
  });
  assert.deepEqual(creatorFromUploadedBy("bob@autumnhc.net"), { name: "bob@autumnhc.net", email: "bob@autumnhc.net" });
  assert.deepEqual(creatorFromUploadedBy("core-folder-import"), { name: "Branding import", email: null });
  assert.deepEqual(creatorFromUploadedBy("Dropbox"), { name: "Dropbox", email: null });
  assert.deepEqual(creatorFromUploadedBy("Marketing team"), { name: "Marketing team", email: null });
  assert.deepEqual(creatorFromUploadedBy(null, "Summer event photos"), { name: "Outside upload: Summer event photos", email: null });
  assert.deepEqual(creatorFromUploadedBy("   "), { name: "Unknown", email: null });
  assert.deepEqual(creatorFromUploadedBy(" <pat@example.com>"), { name: "pat@example.com", email: "pat@example.com" });
});

test("a 'Who made this?' list takes users, typed names, emails, and Name <email>", () => {
  const parsed = parseCreatorList([
    { user_id: USER, name: "Jane" },
    "Studio North",
    "Sam Freelance <SAM@freelance.example>",
    { name: "  Ana   Lopez ", email: "ana@agency.example" },
    "solo@example.com",
  ]);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.creators, [
    { userId: USER, name: "Jane", email: null },
    { userId: null, name: "Studio North", email: null },
    { userId: null, name: "Sam Freelance", email: "sam@freelance.example" },
    { userId: null, name: "Ana Lopez", email: "ana@agency.example" },
    { userId: null, name: "solo@example.com", email: "solo@example.com" },
  ]);
});

test("duplicates collapse, order is kept", () => {
  const parsed = parseCreatorList(["Studio North", "studio  north", { user_id: USER }, { userId: USER, name: "x" }]);
  assert.ok(parsed.ok);
  assert.deepEqual(
    parsed.creators.map((c) => c.name || c.userId),
    ["Studio North", USER],
  );
});

test("a list needs at least one person, at most ten, and sensible entries", () => {
  assert.deepEqual(parseCreatorList([]), { ok: false, error: CREATORS_REQUIRED });
  assert.deepEqual(parseCreatorList(["  "]), { ok: false, error: CREATOR_BAD_ENTRY });
  assert.deepEqual(parseCreatorList("Jane"), { ok: false, error: CREATORS_REQUIRED });
  assert.deepEqual(parseCreatorList([{ user_id: "not-a-uuid" }]), { ok: false, error: CREATOR_BAD_ENTRY });
  assert.deepEqual(parseCreatorList([{ name: "x", email: "not an email" }]), { ok: false, error: CREATOR_BAD_ENTRY });
  assert.deepEqual(parseCreatorList(["x".repeat(121)]), { ok: false, error: CREATOR_NAME_TOO_LONG });
  assert.deepEqual(
    parseCreatorList(Array.from({ length: 11 }, (_, i) => `Person ${i}`)),
    { ok: false, error: CREATORS_TOO_MANY },
  );
});

test("an upload with no list credits the uploader; a list that is there must name someone", () => {
  const uploader = uploaderCreator({ id: USER, email: "Jane@AutumnLakeMarketing.com" });
  assert.deepEqual(creatorsForUpload(undefined, uploader), { ok: true, creators: [uploader] });
  assert.deepEqual(creatorsForUpload(null, uploader), { ok: true, creators: [uploader] });
  assert.deepEqual(creatorsForUpload([], uploader), { ok: false, error: CREATORS_REQUIRED });
});

test("the uploader as Creator uses their display name, else their email", () => {
  const user = { id: USER, email: "jane@autumnlakemarketing.com" };
  assert.deepEqual(uploaderCreator(user), { userId: USER, name: "jane@autumnlakemarketing.com", email: "jane@autumnlakemarketing.com" });
  assert.equal(uploaderCreator(user, "Jane Doe").name, "Jane Doe");
  assert.equal(uploaderCreator(user, "Jane Doe <jane@autumnlakemarketing.com>").name, "Jane Doe");
  assert.equal(uploaderCreator(user, "Someone Else <other@example.com>").name, "jane@autumnlakemarketing.com");
  assert.equal(uploaderCreator(user, "Dropbox").name, "jane@autumnlakemarketing.com");
});

test("a user entry takes the stored email; a typed name is kept", () => {
  const stored = { id: USER, email: "jane@autumnlakemarketing.com" };
  assert.deepEqual(confirmUserCreator({ userId: USER, name: "", email: null }, stored), {
    userId: USER,
    name: "jane@autumnlakemarketing.com",
    email: "jane@autumnlakemarketing.com",
  });
  assert.equal(confirmUserCreator({ userId: USER, name: "Jane D.", email: null }, stored).name, "Jane D.");
});

test("the uploader's own entry takes their display name; other entries are left alone", () => {
  const uploader = uploaderCreator({ id: USER, email: "jane@autumnlakemarketing.com" }, "Jane Doe");
  const other = { userId: "11111111-2222-4333-8444-555555555555", name: "cleo@autumnhc.net", email: "cleo@autumnhc.net" };
  assert.deepEqual(
    withUploaderName(
      [{ userId: USER, name: "jane@autumnlakemarketing.com", email: "jane@autumnlakemarketing.com" }, other, { userId: null, name: "Studio North", email: null }],
      uploader,
    ).map((c) => c.name),
    ["Jane Doe", "cleo@autumnhc.net", "Studio North"],
  );
  assert.equal(withUploaderName([{ userId: USER, name: "J. Doe", email: null }], uploader)[0].name, "J. Doe");
});

test("approvers, admins, and the person reviewing the file change Creator after upload", () => {
  const asset = "11111111-1111-4111-8111-111111111111";
  assert.equal(canChangeCreators({ role: "admin", capabilities: [] }), true);
  assert.equal(canChangeCreators({ role: "approver", capabilities: [] }), true);
  for (const role of ["contributor", "viewer", "guest"] as const) {
    assert.equal(canChangeCreators({ role, capabilities: ["upload"] }, asset), false, role);
  }
  // The person asked to review this one file, while the request is open; not other files.
  assert.equal(canChangeCreators({ role: "viewer", capabilities: [], reviewFiles: [asset] }, asset), true);
  assert.equal(canChangeCreators({ role: "viewer", capabilities: [], reviewFiles: [asset] }, "22222222-2222-4222-8222-222222222222"), false);
  assert.equal(canChangeCreators({ role: "guest", capabilities: [], reviewFiles: [asset] }, asset), false);
});

test("keys and names", () => {
  assert.equal(creatorKey({ userId: USER, email: "a@b.c", name: "A" }), `u:${USER}`);
  assert.equal(creatorKey({ email: "A@B.C", name: "A" }), "e:a@b.c");
  assert.equal(creatorKey({ name: " Studio  North " }), "n:studio north");
  assert.equal(creatorNames([{ name: "Jane" }, { name: "Studio North" }]), "Jane, Studio North");
});
