import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_FEATURE_FLAGS } from "./feature-flags";
import {
  accessFulfilRefusal,
  approvalReadiness,
  decisionBatchRefusal,
  expiryChangeReasons,
  gateFromOpener,
  LINK_OPENERS,
  openerFromGate,
  PHI_CHECK_BLOCKER,
  privacyCheckEffect,
  privacyCheckLabel,
  PURGED_DECISION_REASON,
  reviewTransition,
  shareLinkWidening,
  sizeWords,
  uploadLinkWidening,
  versionDiff,
  type ReviewDecision,
  type ShareLinkState,
  type UploadLinkState,
} from "./mcp-review-rules";

const STATUSES = ["pending", "approved", "restricted", "rejected", "archived"] as const;

test("status moves match what Review and the file page offer", () => {
  const want: Record<ReviewDecision, Record<(typeof STATUSES)[number], string | null>> = {
    approve: { pending: "approved", approved: null, restricted: null, rejected: "approved", archived: null },
    restrict: { pending: "restricted", approved: "restricted", restricted: null, rejected: "restricted", archived: null },
    reject: { pending: "rejected", approved: null, restricted: null, rejected: "rejected", archived: null },
    lift: { pending: null, approved: null, restricted: "approved", rejected: null, archived: null },
  };
  for (const decision of Object.keys(want) as ReviewDecision[]) {
    for (const status of STATUSES) {
      const out = reviewTransition(decision, { status });
      const expected = want[decision][status];
      if (expected) assert.deepEqual(out, { ok: true, to: expected }, `${decision} from ${status}`);
      else assert.equal(out.ok, false, `${decision} from ${status}`);
    }
  }
});

test("refusals point to the right next step", () => {
  const cases: { decision: ReviewDecision; status: string; purged?: boolean; match: RegExp }[] = [
    { decision: "approve", status: "restricted", match: /lift_restriction/ },
    { decision: "approve", status: "approved", match: /already Approved/ },
    { decision: "approve", status: "archived", match: /archived/ },
    { decision: "restrict", status: "restricted", match: /already Restricted/ },
    { decision: "reject", status: "approved", match: /Restrict an approved file instead/ },
    { decision: "lift", status: "approved", match: /not restricted/ },
    { decision: "approve", status: "nonsense", match: /cannot be approved/ },
  ];
  for (const c of cases) {
    const out = reviewTransition(c.decision, { status: c.status, purged: c.purged });
    assert.equal(out.ok, false, `${c.decision} ${c.status}`);
    if (!out.ok) assert.match(out.reason, c.match, `${c.decision} ${c.status}`);
  }
});

test("a rejected file whose stored copies are gone can only be rejected again", () => {
  assert.deepEqual(reviewTransition("approve", { status: "rejected", purged: true }), { ok: false, reason: PURGED_DECISION_REASON });
  assert.deepEqual(reviewTransition("restrict", { status: "rejected", purged: true }), { ok: false, reason: PURGED_DECISION_REASON });
  assert.deepEqual(reviewTransition("reject", { status: "rejected", purged: true }), { ok: true, to: "rejected" });
});

test("several files at once need bulk actions on, like Review's Approve all", () => {
  const on = { ...DEFAULT_FEATURE_FLAGS };
  const off = { ...DEFAULT_FEATURE_FLAGS, bulk_actions_enabled: false };
  assert.equal(decisionBatchRefusal(1, off), null);
  assert.equal(decisionBatchRefusal(2, on), null);
  assert.match(decisionBatchRefusal(2, off) ?? "", /one file at a time/);
});

test("access requests need the Review level", () => {
  assert.equal(accessFulfilRefusal(["read", "contribute", "review"]), null);
  assert.match(accessFulfilRefusal(["read", "contribute"]) ?? "", /Review level/);
});

test("approval readiness lists blockers in the order the server checks them", () => {
  const base = {
    status: "pending",
    expiryBlock: null as string | null,
    releaseBlocked: false,
    checklistRequired: true,
    gate: { canApprove: true, blockers: [] as string[] },
    phiOpen: false,
  };
  const cases: { label: string; patch: Partial<typeof base> & { purged?: boolean }; ready: boolean; onlyPhi: boolean; first?: RegExp }[] = [
    { label: "clear", patch: {}, ready: true, onlyPhi: false },
    { label: "restricted", patch: { status: "restricted" }, ready: false, onlyPhi: false, first: /lift_restriction/ },
    { label: "expired", patch: { expiryBlock: "This file has expired. An admin needs to extend it first." }, ready: false, onlyPhi: false, first: /expired/ },
    { label: "ended release", patch: { releaseBlocked: true }, ready: false, onlyPhi: false, first: /photo release/ },
    {
      label: "checklist",
      patch: { gate: { canApprove: false, blockers: ["Answer “Contains identifiable people”."] } },
      ready: false,
      onlyPhi: false,
      first: /Privacy checklist: Answer/,
    },
    { label: "checklist not required", patch: { checklistRequired: false, gate: { canApprove: false, blockers: ["x"] } }, ready: true, onlyPhi: false },
    { label: "only PHI", patch: { phiOpen: true }, ready: false, onlyPhi: true, first: /phi_checked/ },
    { label: "PHI and checklist", patch: { phiOpen: true, gate: { canApprove: false, blockers: ["x"] } }, ready: false, onlyPhi: false },
    { label: "purged", patch: { status: "rejected", purged: true }, ready: false, onlyPhi: false, first: /deleted/ },
  ];
  for (const c of cases) {
    const out = approvalReadiness({ ...base, ...c.patch });
    assert.equal(out.ready, c.ready, c.label);
    assert.equal(out.onlyPhiCheck, c.onlyPhi, c.label);
    if (c.first) assert.match(out.blockers[0], c.first, c.label);
  }
  assert.equal(approvalReadiness({ ...base, phiOpen: true }).blockers.at(-1), PHI_CHECK_BLOCKER);
});

test("privacy answers: clearing and ticking ask first; Yes to people and repeats do not", () => {
  const ticked = { checked: true, intended_uses: null, checked_by: "a@x", checked_at: "2026-10-01T00:00:00Z" };
  const scope = { ...ticked, intended_uses: ["social" as const] };
  type Item = Parameters<typeof privacyCheckEffect>[0]["item"];
  const cases: { label: string; item: Item; checked: boolean; uses?: string[]; state: object; want: string }[] = [
    { label: "tick an item", item: "no_phi_visible", checked: true, state: {}, want: "attests" },
    { label: "tick release on file (verified)", item: "release_on_file", checked: true, state: {}, want: "attests" },
    { label: "tick it again", item: "no_phi_visible", checked: true, state: { no_phi_visible: ticked }, want: "same" },
    { label: "untick a ticked item", item: "no_phi_visible", checked: false, state: { no_phi_visible: ticked }, want: "clears" },
    { label: "untick an unticked item", item: "release_on_file", checked: false, state: {}, want: "same" },
    { label: "people yes", item: "contains_people", checked: true, state: {}, want: "stricter" },
    { label: "people yes again", item: "contains_people", checked: true, state: { contains_people: ticked }, want: "same" },
    { label: "people no (first answer)", item: "contains_people", checked: false, state: {}, want: "clears" },
    { label: "people no after yes", item: "contains_people", checked: false, state: { contains_people: ticked }, want: "clears" },
    { label: "people no again", item: "contains_people", checked: false, state: { contains_people: { ...ticked, checked: false } }, want: "same" },
    { label: "scope ticked for the same uses", item: "scope_matches", checked: true, uses: ["social"], state: { scope_matches: scope }, want: "same" },
    { label: "scope ticked for other uses", item: "scope_matches", checked: true, uses: ["social", "print"], state: { scope_matches: scope }, want: "attests" },
  ];
  for (const c of cases) {
    assert.equal(privacyCheckEffect({ item: c.item, checked: c.checked, intended_uses: c.uses ?? null }, c.state), c.want, c.label);
  }
  assert.equal(privacyCheckLabel({ item: "contains_people", checked: false }), "Contains identifiable people: No");
  assert.equal(privacyCheckLabel({ item: "release_on_file", checked: true }), "Tick “Release on file and linked”");
});

test("expiry changes that remove or shorten a file's life", () => {
  const now = Date.UTC(2026, 9, 14, 12);
  const d = (day: string) => `${day}T00:00:00.000Z`;
  const cases: { label: string; current: { expiresAt: string | null; action: string | null }; next: { expiresAt: string | null; action: "restrict" | "archive" }; want: RegExp[] }[] = [
    { label: "first date in the future", current: { expiresAt: null, action: "restrict" }, next: { expiresAt: d("2026-12-01"), action: "restrict" }, want: [] },
    { label: "later date", current: { expiresAt: d("2026-11-01"), action: "restrict" }, next: { expiresAt: d("2026-12-01"), action: "restrict" }, want: [] },
    { label: "no change", current: { expiresAt: d("2026-11-01"), action: "restrict" }, next: { expiresAt: d("2026-11-01"), action: "restrict" }, want: [] },
    { label: "nothing to nothing", current: { expiresAt: null, action: null }, next: { expiresAt: null, action: "restrict" }, want: [] },
    { label: "removed", current: { expiresAt: d("2026-11-01"), action: "restrict" }, next: { expiresAt: null, action: "restrict" }, want: [/removes the expiry date/] },
    { label: "earlier", current: { expiresAt: d("2026-12-01"), action: "restrict" }, next: { expiresAt: d("2026-11-01"), action: "restrict" }, want: [/earlier, from 2026-12-01 to 2026-11-01/] },
    { label: "today", current: { expiresAt: null, action: null }, next: { expiresAt: d("2026-10-14"), action: "restrict" }, want: [/right away/] },
    { label: "in the past", current: { expiresAt: d("2026-12-01"), action: "restrict" }, next: { expiresAt: d("2026-01-01"), action: "restrict" }, want: [/right away/] },
    { label: "switch to archive", current: { expiresAt: d("2026-12-01"), action: "restrict" }, next: { expiresAt: d("2026-12-01"), action: "archive" }, want: [/archived/] },
    { label: "first date with archive", current: { expiresAt: null, action: "restrict" }, next: { expiresAt: d("2026-12-01"), action: "archive" }, want: [/archived/] },
    { label: "already archive", current: { expiresAt: d("2026-12-01"), action: "archive" }, next: { expiresAt: d("2027-01-01"), action: "archive" }, want: [] },
  ];
  for (const c of cases) {
    const got = expiryChangeReasons({ current: c.current, next: c.next, now });
    assert.equal(got.length, c.want.length, `${c.label}: ${got.join(" | ")}`);
    c.want.forEach((pattern, i) => assert.match(got[i], pattern, c.label));
  }
});

test("share link widening: password removed, downloads on, expiry extended, and more", () => {
  const base: ShareLinkState = {
    active: true,
    gate: "password",
    allowedEmails: [],
    allowedMinRole: null,
    expiresAt: "2026-11-01T00:00:00.000Z",
    allowDownload: false,
    delivery: "watermarked",
  };
  const login: ShareLinkState = { ...base, gate: "login", allowedEmails: ["a@autumnhc.net"], allowedMinRole: "approver" };
  const cases: { label: string; before: ShareLinkState; after: ShareLinkState; want: RegExp[] }[] = [
    { label: "nothing changes", before: base, after: base, want: [] },
    { label: "password removed", before: base, after: { ...base, gate: "link" }, want: [/no password or sign-in/] },
    { label: "sign-in to password", before: login, after: { ...login, gate: "password" }, want: [/the password could open it/] },
    { label: "password to sign-in narrows", before: base, after: { ...base, gate: "login" }, want: [] },
    { label: "link to password narrows", before: { ...base, gate: "link" }, after: base, want: [] },
    { label: "turned back on", before: { ...base, active: false }, after: base, want: [/back on/] },
    { label: "turned off narrows", before: base, after: { ...base, active: false }, want: [] },
    { label: "downloads on", before: base, after: { ...base, allowDownload: true }, want: [/download/] },
    { label: "downloads off narrows", before: { ...base, allowDownload: true }, after: base, want: [] },
    { label: "expiry extended", before: base, after: { ...base, expiresAt: "2026-12-01T00:00:00.000Z" }, want: [/until 2026-12-01/] },
    { label: "expiry removed", before: base, after: { ...base, expiresAt: null }, want: [/no longer expire/] },
    { label: "expiry shortened narrows", before: base, after: { ...base, expiresAt: "2026-10-20T00:00:00.000Z" }, want: [] },
    { label: "full files instead of watermarked", before: base, after: { ...base, delivery: "full" }, want: [/full files/] },
    { label: "sign-in list cleared to anyone", before: login, after: { ...login, allowedEmails: [], allowedMinRole: null }, want: [/Any signed-in ALMDAM person/] },
    { label: "sign-in role lowered", before: login, after: { ...login, allowedMinRole: "viewer" }, want: [/viewer role or higher/] },
    { label: "sign-in role raised narrows", before: login, after: { ...login, allowedMinRole: "admin" }, want: [] },
    { label: "sign-in email added", before: login, after: { ...login, allowedEmails: ["a@autumnhc.net", "B@autumnhc.net"] }, want: [/b@autumnhc.net/] },
    { label: "sign-in email removed narrows", before: login, after: { ...login, allowedEmails: [] }, want: [] },
    { label: "sign-in anyone stays anyone", before: { ...login, allowedEmails: [], allowedMinRole: null }, after: { ...login, allowedEmails: [], allowedMinRole: null }, want: [] },
    { label: "several at once", before: { ...base, active: false }, after: { ...base, gate: "link", allowDownload: true }, want: [/back on/, /no password/, /download/] },
  ];
  for (const c of cases) {
    const got = shareLinkWidening(c.before, c.after);
    assert.equal(got.length, c.want.length, `${c.label}: ${got.join(" | ")}`);
    c.want.forEach((pattern, i) => assert.match(got[i], pattern, c.label));
  }
});

test("upload link widening: reopen, access, invites, auto-approve, gallery, types, and limits", () => {
  const base: UploadLinkState = {
    active: true,
    expiresAt: "2026-11-01T00:00:00.000Z",
    accessMode: "password",
    inviteEmails: [],
    autoApprove: false,
    sharedGallery: false,
    allowedTypes: ["image"],
    maxFileBytes: 100 * 1024 * 1024,
    maxFiles: 20,
  };
  const invite: UploadLinkState = { ...base, accessMode: "invite_only", inviteEmails: ["a@x.org"] };
  const cases: { label: string; before: UploadLinkState; after: UploadLinkState; want: RegExp[] }[] = [
    { label: "nothing", before: base, after: base, want: [] },
    { label: "paused narrows", before: base, after: { ...base, active: false }, want: [] },
    { label: "reopened", before: { ...base, active: false }, after: base, want: [/reopens/] },
    { label: "expiry removed", before: base, after: { ...base, expiresAt: null }, want: [/no longer expire/] },
    { label: "expiry extended", before: base, after: { ...base, expiresAt: "2027-01-01T00:00:00.000Z" }, want: [/until 2027-01-01/] },
    { label: "password removed", before: base, after: { ...base, accessMode: "open" }, want: [/no password or invite/] },
    { label: "invite to password", before: invite, after: { ...invite, accessMode: "password" }, want: [/not only invited/] },
    { label: "invite added", before: invite, after: { ...invite, inviteEmails: ["a@x.org", "b@x.org"] }, want: [/b@x.org/] },
    { label: "open to password narrows", before: { ...base, accessMode: "open" }, after: base, want: [] },
    { label: "auto-approve on", before: base, after: { ...base, autoApprove: true }, want: [/without review/] },
    { label: "shared gallery on", before: base, after: { ...base, sharedGallery: true }, want: [/Visitors would see/] },
    { label: "all types", before: base, after: { ...base, allowedTypes: [] }, want: [/more kinds/] },
    { label: "another type", before: base, after: { ...base, allowedTypes: ["image", "video"] }, want: [/more kinds/] },
    { label: "fewer types narrows", before: { ...base, allowedTypes: ["image", "video"] }, after: base, want: [] },
    { label: "any type stays any", before: { ...base, allowedTypes: [] }, after: { ...base, allowedTypes: [] }, want: [] },
    { label: "bigger files", before: base, after: { ...base, maxFileBytes: null }, want: [/bigger files/] },
    { label: "more files", before: base, after: { ...base, maxFiles: 50 }, want: [/more files/] },
    { label: "smaller limits narrow", before: base, after: { ...base, maxFiles: 5, maxFileBytes: 1024 }, want: [] },
  ];
  for (const c of cases) {
    const got = uploadLinkWidening(c.before, c.after);
    assert.equal(got.length, c.want.length, `${c.label}: ${got.join(" | ")}`);
    c.want.forEach((pattern, i) => assert.match(got[i], pattern, c.label));
  }
});

test("who can open a link maps both ways", () => {
  for (const opener of LINK_OPENERS) assert.equal(openerFromGate(gateFromOpener(opener)), opener);
  assert.equal(gateFromOpener("signed_in"), "login");
  assert.equal(gateFromOpener("anyone_with_link"), "link");
});

test("version diff says what changed between the last two files", () => {
  const v1 = { version_number: 1, filename: "a.jpg", mime_type: "image/jpeg", file_size_bytes: 2 * 1024 * 1024, uploaded_by: "a@x.org", created_at: "2026-10-01" };
  const cases: { label: string; prev: typeof v1 | null; cur: typeof v1 | null; want: RegExp[] }[] = [
    { label: "none", prev: null, cur: null, want: [/No file versions/] },
    { label: "first", prev: null, cur: v1, want: [/first file/] },
    { label: "same", prev: v1, cur: { ...v1, version_number: 2 }, want: [/Same name, type, and size/] },
    {
      label: "everything",
      prev: v1,
      cur: { version_number: 2, filename: "b.png", mime_type: "image/png", file_size_bytes: 3 * 1024 * 1024, uploaded_by: "b@x.org", created_at: "2026-10-02" },
      want: [/“a.jpg” to “b.png”/, /image\/jpeg to image\/png/, /2 MB to 3 MB \(\+1 MB\)/, /b@x.org/],
    },
    { label: "smaller", prev: v1, cur: { ...v1, version_number: 2, file_size_bytes: 1024 * 1024 }, want: [/−1 MB/] },
  ];
  for (const c of cases) {
    const got = versionDiff(c.prev, c.cur);
    assert.equal(got.changes.length, c.want.length, `${c.label}: ${got.changes.join(" | ")}`);
    c.want.forEach((pattern, i) => assert.match(got.changes[i], pattern, c.label));
  }
  assert.equal(sizeWords(500), "500 bytes");
  assert.equal(sizeWords(2048), "2 KB");
});
