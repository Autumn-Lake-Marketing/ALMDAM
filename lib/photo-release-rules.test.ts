import assert from "node:assert/strict";
import test from "node:test";
import {
  addDays,
  aiSuggestsPeople,
  assetRestrictionFor,
  containsPeopleDecision,
  daysBetween,
  evaluatePrivacyGate,
  expiryWarningDays,
  parseIsoDate,
  parsePrivacyCheck,
  parseReleaseInput,
  parseRevokeReason,
  releaseStatus,
  shouldAutoRestrict,
  sniffReleaseForm,
  toLinkedReleaseView,
  toReleaseOption,
  uncoveredUses,
  usableReleases,
  utcToday,
  type GateRelease,
  type PrivacyAnswer,
  type PrivacyState,
} from "./photo-release-rules";

const TODAY = "2026-10-05";

const active = { expires_on: null, revoked_at: null };
const expiresLater = { expires_on: "2027-01-01", revoked_at: null };
const expiresToday = { expires_on: TODAY, revoked_at: null };
const expiredYesterday = { expires_on: "2026-10-04", revoked_at: null };
const revoked = { expires_on: null, revoked_at: "2026-10-01T10:00:00Z" };
const revokedAndExpired = { expires_on: "2026-09-01", revoked_at: "2026-10-01T10:00:00Z" };

test("utcToday and day math use UTC calendar days", () => {
  assert.equal(utcToday(new Date("2026-10-05T23:59:59Z")), "2026-10-05");
  assert.equal(utcToday(new Date("2026-10-06T00:00:00Z")), "2026-10-06");
  assert.equal(daysBetween("2026-10-05", "2026-11-04"), 30);
  assert.equal(daysBetween("2026-10-05", "2026-10-04"), -1);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
});

test("parseIsoDate rejects impossible dates and other formats", () => {
  assert.equal(parseIsoDate("2026-02-29"), null);
  assert.equal(parseIsoDate("2028-02-29"), "2028-02-29");
  assert.equal(parseIsoDate("10/05/2026"), null);
  assert.equal(parseIsoDate(" 2026-10-05 "), "2026-10-05");
  assert.equal(parseIsoDate(20261005), null);
});

test("releaseStatus: active, expired (on the expiry day), revoked wins", () => {
  assert.equal(releaseStatus(active, TODAY), "active");
  assert.equal(releaseStatus(expiresLater, TODAY), "active");
  assert.equal(releaseStatus(expiresToday, TODAY), "expired");
  assert.equal(releaseStatus(expiredYesterday, TODAY), "expired");
  assert.equal(releaseStatus(revoked, TODAY), "revoked");
  assert.equal(releaseStatus(revokedAndExpired, TODAY), "revoked");
  assert.equal(releaseStatus({ expires_on: "2026-10-06", revoked_at: null }, TODAY), "active");
});

test("assetRestrictionFor: any revoked or expired linked release restricts; revoked reason wins", () => {
  assert.equal(assetRestrictionFor([], TODAY), null);
  assert.equal(assetRestrictionFor([active, expiresLater], TODAY), null);
  assert.equal(assetRestrictionFor([active, expiredYesterday], TODAY), "release_expired");
  assert.equal(assetRestrictionFor([expiresToday], TODAY), "release_expired");
  assert.equal(assetRestrictionFor([expiredYesterday, revoked], TODAY), "release_revoked");
  assert.equal(assetRestrictionFor([active, revoked], TODAY), "release_revoked");
});

test("shouldAutoRestrict skips assets that are already Restricted", () => {
  assert.equal(shouldAutoRestrict({ status: "approved" }, [expiredYesterday], TODAY), true);
  assert.equal(shouldAutoRestrict({ status: "pending" }, [revoked], TODAY), true);
  assert.equal(shouldAutoRestrict({ status: "rejected" }, [revoked], TODAY), true);
  assert.equal(shouldAutoRestrict({ status: "restricted" }, [revoked], TODAY), false);
  assert.equal(shouldAutoRestrict({ status: "approved" }, [active], TODAY), false);
  assert.equal(shouldAutoRestrict({ status: "approved" }, [], TODAY), false);
});

test("expiryWarningDays: 1–30 days out for active releases only", () => {
  assert.equal(expiryWarningDays({ expires_on: "2026-10-06", revoked_at: null }, TODAY), 1);
  assert.equal(expiryWarningDays({ expires_on: "2026-11-04", revoked_at: null }, TODAY), 30);
  assert.equal(expiryWarningDays({ expires_on: "2026-11-05", revoked_at: null }, TODAY), null);
  assert.equal(expiryWarningDays(expiresToday, TODAY), null);
  assert.equal(expiryWarningDays(expiredYesterday, TODAY), null);
  assert.equal(expiryWarningDays(active, TODAY), null);
  assert.equal(expiryWarningDays({ expires_on: "2026-10-20", revoked_at: "2026-10-01T00:00:00Z" }, TODAY), null);
  assert.equal(expiryWarningDays({ expires_on: "2026-10-20", revoked_at: null }, TODAY, 7), null);
});

function answer(checked: boolean, intended: PrivacyAnswer["intended_uses"] = null): PrivacyAnswer {
  return { checked, intended_uses: intended, checked_by: "approver@autumnhc.net", checked_at: "2026-10-05T10:00:00Z" };
}

const goodRelease: GateRelease = { ...expiresLater, scopes: ["social", "print"], has_form: true };
const noForm: GateRelease = { ...expiresLater, scopes: ["social", "print"], has_form: false };
const expiredRelease: GateRelease = { ...expiredYesterday, scopes: ["social"], has_form: true };

const allTicked: PrivacyState = {
  contains_people: answer(true),
  release_on_file: answer(true),
  no_phi_visible: answer(true),
  scope_matches: answer(true, ["social"]),
};

test("containsPeopleDecision: explicit answer wins, then people AI tags, else unknown", () => {
  assert.deepEqual(containsPeopleDecision({}, false), { value: null, source: null });
  assert.deepEqual(containsPeopleDecision({}, true), { value: true, source: "ai" });
  assert.deepEqual(containsPeopleDecision({ contains_people: answer(false) }, true), {
    value: false,
    source: "approver",
  });
  assert.deepEqual(containsPeopleDecision({ contains_people: answer(true) }, false), {
    value: true,
    source: "approver",
  });
});

test("aiSuggestsPeople matches people words conservatively", () => {
  assert.equal(aiSuggestsPeople(["Person", "Furniture"]), true);
  assert.equal(aiSuggestsPeople(["senior citizen"]), true);
  assert.equal(aiSuggestsPeople(["Human Face"]), true);
  assert.equal(aiSuggestsPeople(["building", "garden", "logo"]), false);
  assert.equal(aiSuggestsPeople(["womanhood"]), false);
  assert.equal(aiSuggestsPeople([]), false);
});

test("Approve gate matrix", () => {
  const gate = (state: PrivacyState, aiPeople: boolean, releases: GateRelease[]) =>
    evaluatePrivacyGate({ state, aiPeople, releases, today: TODAY });

  // Unanswered, no AI people tags: blocked until the toggle is answered.
  const unanswered = gate({}, false, []);
  assert.equal(unanswered.canApprove, false);
  assert.equal(unanswered.people.value, null);
  assert.equal(unanswered.blockers.length, 1);

  // Explicit "no people": approvable with nothing else ticked; PHI stays optional.
  assert.equal(gate({ contains_people: answer(false) }, false, []).canApprove, true);
  assert.equal(gate({ contains_people: answer(false) }, true, []).canApprove, true);

  // AI people tags imply yes: blocked until the full checklist is done.
  const aiOnly = gate({}, true, [goodRelease]);
  assert.equal(aiOnly.canApprove, false);
  assert.equal(aiOnly.people.source, "ai");
  assert.equal(gate({ ...allTicked, contains_people: undefined }, true, [goodRelease]).canApprove, true);

  // People = yes: all ticks + a usable release.
  assert.equal(gate(allTicked, false, [goodRelease]).canApprove, true);
  assert.equal(gate({ ...allTicked, release_on_file: answer(false) }, false, [goodRelease]).canApprove, false);
  assert.equal(gate({ ...allTicked, no_phi_visible: undefined }, false, [goodRelease]).canApprove, false);
  assert.equal(gate({ ...allTicked, scope_matches: answer(false, ["social"]) }, false, [goodRelease]).canApprove, false);
  assert.equal(gate({ ...allTicked, scope_matches: answer(true, []) }, false, [goodRelease]).canApprove, false);

  // No linked release, or only one without its signed form: blocked even with every tick.
  assert.equal(gate(allTicked, false, []).canApprove, false);
  assert.equal(gate(allTicked, false, [noForm]).canApprove, false);

  // Intended use not covered by the linked releases.
  const paid = gate({ ...allTicked, scope_matches: answer(true, ["social", "paid_ads"]) }, false, [goodRelease]);
  assert.equal(paid.canApprove, false);
  assert.deepEqual(paid.uncovered, ["paid_ads"]);

  // Any expired or revoked linked release blocks Approve, even for "no people".
  assert.equal(gate(allTicked, false, [goodRelease, expiredRelease]).canApprove, false);
  assert.equal(gate({ contains_people: answer(false) }, false, [expiredRelease]).canApprove, false);
});

test("usableReleases and uncoveredUses", () => {
  assert.deepEqual(usableReleases([goodRelease, noForm, expiredRelease], TODAY), [goodRelease]);
  assert.deepEqual(uncoveredUses(["social", "print"], [goodRelease]), []);
  assert.deepEqual(uncoveredUses(["internal", "paid_ads"], [goodRelease]), ["internal", "paid_ads"]);
});

test("parseReleaseInput validates people, dates, scopes, and minors", () => {
  const base = {
    subjects: [{ full_name: "  Jane Doe ", subject_type: "resident" }],
    signed_on: "2026-09-01",
    expires_on: "2027-09-01",
    scopes: ["social", "nope", "print"],
    facility_id: "",
    notes: " ",
  };
  const ok = parseReleaseInput(base, TODAY);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.value.subjects, [
      { full_name: "Jane Doe", subject_type: "resident", is_minor: false, guardian_name: null },
    ]);
    assert.deepEqual(ok.value.scopes, ["social", "print"]);
    assert.equal(ok.value.facility_id, null);
    assert.equal(ok.value.notes, null);
  }
  const noExpiry = parseReleaseInput({ ...base, expires_on: "" }, TODAY);
  assert.equal(noExpiry.ok && noExpiry.value.expires_on, null);

  assert.equal(parseReleaseInput({ ...base, subjects: [] }, TODAY).ok, false);
  assert.equal(parseReleaseInput({ ...base, signed_on: "2026-10-06" }, TODAY).ok, false);
  assert.equal(parseReleaseInput({ ...base, expires_on: "2026-09-01" }, TODAY).ok, false);
  assert.equal(parseReleaseInput({ ...base, scopes: [] }, TODAY).ok, false);
  assert.equal(parseReleaseInput({ ...base, facility_id: "not-a-uuid" }, TODAY).ok, false);
  assert.equal(
    parseReleaseInput({ ...base, subjects: [{ full_name: "Kid", is_minor: true }] }, TODAY).ok,
    false,
  );
  const minor = parseReleaseInput(
    { ...base, subjects: [{ full_name: "Kid", is_minor: true, guardian_name: "Parent" }] },
    TODAY,
  );
  assert.equal(minor.ok && minor.value.subjects[0].guardian_name, "Parent");
});

test("parseRevokeReason and parsePrivacyCheck", () => {
  assert.equal(parseRevokeReason("  ").ok, false);
  assert.deepEqual(parseRevokeReason(" withdrew "), { ok: true, reason: "withdrew" });
  assert.equal(parsePrivacyCheck({ item: "bogus", checked: true }).ok, false);
  assert.equal(parsePrivacyCheck({ item: "no_phi_visible", checked: "yes" }).ok, false);
  assert.deepEqual(parsePrivacyCheck({ item: "no_phi_visible", checked: true, intended_uses: ["social"] }), {
    ok: true,
    item: "no_phi_visible",
    checked: true,
    intended_uses: null,
  });
  assert.equal(parsePrivacyCheck({ item: "scope_matches", checked: true, intended_uses: [] }).ok, false);
  assert.deepEqual(parsePrivacyCheck({ item: "scope_matches", checked: false, intended_uses: [] }), {
    ok: true,
    item: "scope_matches",
    checked: false,
    intended_uses: [],
  });
});

test("sniffReleaseForm trusts file signatures, not names", () => {
  assert.deepEqual(sniffReleaseForm(new TextEncoder().encode("%PDF-1.7\n")), { mime: "application/pdf", ext: "pdf" });
  assert.deepEqual(sniffReleaseForm(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), { mime: "image/jpeg", ext: "jpg" });
  assert.deepEqual(sniffReleaseForm(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), {
    mime: "image/png",
    ext: "png",
  });
  assert.equal(sniffReleaseForm(new TextEncoder().encode("<svg></svg>")), null);
  assert.equal(sniffReleaseForm(new Uint8Array([])), null);
});

test("toLinkedReleaseView hides names unless allowed; toReleaseOption labels", () => {
  const release = {
    id: "r1",
    facility_name: "Nella's",
    signed_on: "2026-09-01",
    expires_on: null,
    revoked_at: null,
    scopes: ["social" as const],
    has_form: true,
    status: "active" as const,
    subjects: [
      { full_name: "Jane Doe", subject_type: "resident", is_minor: false },
      { full_name: "Sam Roe", subject_type: "staff", is_minor: false },
    ],
  };
  const viewer = toLinkedReleaseView(release, false);
  assert.equal(viewer.subjects, null);
  assert.equal(viewer.subject_count, 2);
  assert.equal(JSON.stringify(viewer).includes("Jane"), false);
  assert.equal(toLinkedReleaseView(release, true).subjects?.[0].full_name, "Jane Doe");
  assert.equal(toReleaseOption(release).label, "Jane Doe, Sam Roe (Nella's)");
});
