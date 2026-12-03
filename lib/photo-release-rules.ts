/** Pure photo-release, auto-restrict, and Review privacy-gate rules. No database or network. */

export const RELEASE_SCOPES = ["internal", "social", "print", "paid_ads"] as const;
export type ReleaseScope = (typeof RELEASE_SCOPES)[number];

export const SCOPE_LABELS: Record<ReleaseScope, string> = {
  internal: "Internal",
  social: "Social",
  print: "Print",
  paid_ads: "Paid ads",
};

export const SUBJECT_TYPES = ["resident", "patient", "staff", "family", "visitor", "other"] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export const SUBJECT_TYPE_LABELS: Record<SubjectType, string> = {
  resident: "Resident",
  patient: "Patient",
  staff: "Staff",
  family: "Family",
  visitor: "Visitor",
  other: "Other",
};

export type ReleaseStatus = "active" | "expired" | "revoked";
export type RestrictionReason = "manual" | "release_expired" | "release_revoked";

export const RELEASE_WARNING_DAYS = 30;
export const RELEASE_TEXT_MAX = 2000;
export const RELEASE_NAME_MAX = 200;
export const RELEASE_SUBJECTS_MAX = 50;
export const RELEASE_FORM_MAX_BYTES = 4 * 1024 * 1024;
export const RELEASE_SYSTEM_ACTOR = "system:photo-releases";

export const RESTRICTION_MESSAGES: Record<RestrictionReason, string> = {
  manual: "Restricted in Review.",
  release_expired: "Restricted automatically: a linked photo release has expired.",
  release_revoked: "Restricted automatically: a linked photo release was revoked.",
};

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isReleaseScope(value: unknown): value is ReleaseScope {
  return typeof value === "string" && (RELEASE_SCOPES as readonly string[]).includes(value);
}

export function isSubjectType(value: unknown): value is SubjectType {
  return typeof value === "string" && (SUBJECT_TYPES as readonly string[]).includes(value);
}

/** YYYY-MM-DD for a real calendar day, else null. */
export function parseIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = DATE_RE.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** Release dates are calendar days in UTC, matching the cron and SQL checks. */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export type ReleaseDates = { expires_on: string | null; revoked_at: string | null };

/**
 * Revocation wins over expiry. `expires_on` is the first day the release is no longer
 * valid, so a release expiring today is already expired.
 */
export function releaseStatus(release: ReleaseDates, today: string): ReleaseStatus {
  if (release.revoked_at) return "revoked";
  if (release.expires_on && release.expires_on <= today) return "expired";
  return "active";
}

/** Days until expiry when an active release expires within the warning window, else null. */
export function expiryWarningDays(
  release: ReleaseDates,
  today: string,
  windowDays: number = RELEASE_WARNING_DAYS,
): number | null {
  if (releaseStatus(release, today) !== "active" || !release.expires_on) return null;
  const days = daysBetween(today, release.expires_on);
  return days >= 1 && days <= windowDays ? days : null;
}

/** Why an asset must be Restricted given its currently linked releases, or null if none applies. */
export function assetRestrictionFor(
  linked: readonly ReleaseDates[],
  today: string,
): Extract<RestrictionReason, "release_expired" | "release_revoked"> | null {
  const statuses = linked.map((r) => releaseStatus(r, today));
  if (statuses.includes("revoked")) return "release_revoked";
  if (statuses.includes("expired")) return "release_expired";
  return null;
}

export function shouldAutoRestrict(
  asset: { status: string },
  linked: readonly ReleaseDates[],
  today: string,
): boolean {
  return asset.status !== "restricted" && assetRestrictionFor(linked, today) !== null;
}

export function formatScopes(scopes: readonly string[]): string {
  return scopes.map((s) => (isReleaseScope(s) ? SCOPE_LABELS[s] : s)).join(", ");
}

// ---------------------------------------------------------------------------
// Browser views
// ---------------------------------------------------------------------------

type ViewSubject = { full_name: string; subject_type: string; is_minor: boolean };

/** Linked release as sent to the browser. `subjects` is null for viewers and contributors. */
export type LinkedReleaseView = ReleaseDates & {
  id: string;
  facility_name: string | null;
  signed_on: string;
  scopes: ReleaseScope[];
  has_form: boolean;
  status: ReleaseStatus;
  subject_count: number;
  subjects: ViewSubject[] | null;
};

export type ReleaseOption = {
  id: string;
  label: string;
  expires_on: string | null;
  scopes: ReleaseScope[];
  has_form: boolean;
};

/** Names of people pictured are shown only to approvers and admins. */
export function toLinkedReleaseView(
  release: ReleaseDates & {
    id: string;
    facility_name: string | null;
    signed_on: string;
    scopes: ReleaseScope[];
    has_form: boolean;
    status: ReleaseStatus;
    subjects: ViewSubject[];
  },
  showNames: boolean,
): LinkedReleaseView {
  return {
    id: release.id,
    facility_name: release.facility_name,
    signed_on: release.signed_on,
    expires_on: release.expires_on,
    revoked_at: release.revoked_at,
    scopes: release.scopes,
    has_form: release.has_form,
    status: release.status,
    subject_count: release.subjects.length,
    subjects: showNames
      ? release.subjects.map((s) => ({ full_name: s.full_name, subject_type: s.subject_type, is_minor: s.is_minor }))
      : null,
  };
}

export function toReleaseOption(release: {
  id: string;
  facility_name: string | null;
  expires_on: string | null;
  scopes: ReleaseScope[];
  has_form: boolean;
  subjects: { full_name: string }[];
}): ReleaseOption {
  const names = release.subjects.map((s) => s.full_name);
  const who = names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
  return {
    id: release.id,
    label: release.facility_name ? `${who} (${release.facility_name})` : who,
    expires_on: release.expires_on,
    scopes: release.scopes,
    has_form: release.has_form,
  };
}

// ---------------------------------------------------------------------------
// Release input
// ---------------------------------------------------------------------------

export type ReleaseSubjectInput = {
  full_name: string;
  subject_type: SubjectType;
  is_minor: boolean;
  guardian_name: string | null;
};

export type ReleaseInput = {
  facility_id: string | null;
  signed_on: string;
  expires_on: string | null;
  scopes: ReleaseScope[];
  notes: string | null;
  subjects: ReleaseSubjectInput[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (!t) return null;
  return t.length > max ? null : t;
}

export function parseReleaseInput(
  body: unknown,
  today: string,
): { ok: true; value: ReleaseInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid release." };
  const b = body as Record<string, unknown>;

  const rawSubjects = Array.isArray(b.subjects) ? b.subjects : [];
  const subjects: ReleaseSubjectInput[] = [];
  for (const raw of rawSubjects) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    const name = typeof s.full_name === "string" ? s.full_name.trim() : "";
    if (!name) continue;
    if (name.length > RELEASE_NAME_MAX) {
      return { ok: false, error: `Names must be ${RELEASE_NAME_MAX} characters or fewer.` };
    }
    const isMinor = s.is_minor === true;
    const guardian = cleanText(s.guardian_name, RELEASE_NAME_MAX);
    if (isMinor && !guardian) {
      return { ok: false, error: `Add the parent or guardian who signed for ${name}.` };
    }
    subjects.push({
      full_name: name,
      subject_type: isSubjectType(s.subject_type) ? s.subject_type : "resident",
      is_minor: isMinor,
      guardian_name: isMinor ? guardian : null,
    });
  }
  if (subjects.length === 0) return { ok: false, error: "Add at least one person pictured." };
  if (subjects.length > RELEASE_SUBJECTS_MAX) {
    return { ok: false, error: `A release can list at most ${RELEASE_SUBJECTS_MAX} people.` };
  }

  const signed = parseIsoDate(b.signed_on);
  if (!signed) return { ok: false, error: "Signed date is required (YYYY-MM-DD)." };
  if (signed > today) return { ok: false, error: "Signed date cannot be in the future." };

  let expires: string | null = null;
  if (b.expires_on !== undefined && b.expires_on !== null && b.expires_on !== "") {
    expires = parseIsoDate(b.expires_on);
    if (!expires) return { ok: false, error: "Expiry date must be YYYY-MM-DD, or empty for no expiry." };
    if (expires <= signed) return { ok: false, error: "Expiry date must be after the signed date." };
  }

  const scopes = Array.isArray(b.scopes)
    ? RELEASE_SCOPES.filter((scope) => (b.scopes as unknown[]).includes(scope))
    : [];
  if (scopes.length === 0) return { ok: false, error: "Choose at least one scope of use." };

  let facility: string | null = null;
  if (typeof b.facility_id === "string" && b.facility_id.trim() && b.facility_id !== "null") {
    if (!UUID_RE.test(b.facility_id.trim())) return { ok: false, error: "Unknown facility." };
    facility = b.facility_id.trim();
  }

  let notes: string | null = null;
  if (typeof b.notes === "string" && b.notes.trim()) {
    if (b.notes.trim().length > RELEASE_TEXT_MAX) {
      return { ok: false, error: `Notes must be ${RELEASE_TEXT_MAX} characters or fewer.` };
    }
    notes = b.notes.trim();
  }

  return {
    ok: true,
    value: { facility_id: facility, signed_on: signed, expires_on: expires, scopes, notes, subjects },
  };
}

export function parseRevokeReason(value: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  if (typeof value !== "string" || !value.trim()) return { ok: false, error: "A revocation reason is required." };
  const reason = value.trim();
  if (reason.length > RELEASE_TEXT_MAX) {
    return { ok: false, error: `Reason must be ${RELEASE_TEXT_MAX} characters or fewer.` };
  }
  return { ok: true, reason };
}

/** Accepted signed-form types, identified by file signature rather than the client's MIME claim. */
export function sniffReleaseForm(bytes: Uint8Array): { mime: string; ext: string } | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 5 && at(0) === 0x25 && at(1) === 0x50 && at(2) === 0x44 && at(3) === 0x46 && at(4) === 0x2d) {
    return { mime: "application/pdf", ext: "pdf" };
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (
    bytes.length >= 8 &&
    at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 &&
    at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  if (
    bytes.length >= 12 &&
    at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 &&
    at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Review privacy checklist
// ---------------------------------------------------------------------------

export const PRIVACY_ITEMS = ["contains_people", "release_on_file", "no_phi_visible", "scope_matches"] as const;
export type PrivacyItem = (typeof PRIVACY_ITEMS)[number];

export const PRIVACY_ITEM_LABELS: Record<PrivacyItem, string> = {
  contains_people: "Contains identifiable people",
  release_on_file: "Release on file and linked",
  no_phi_visible: "No PHI visible",
  scope_matches: "Scope of use matches intended use",
};

export const PHI_HELPER =
  "Check for names on wristbands, charts, screens, room numbers, whiteboards, and badges.";

export function isPrivacyItem(value: unknown): value is PrivacyItem {
  return typeof value === "string" && (PRIVACY_ITEMS as readonly string[]).includes(value);
}

export type PrivacyAnswer = {
  checked: boolean;
  intended_uses: ReleaseScope[] | null;
  checked_by: string;
  checked_at: string;
};

/** Latest answer per item for the asset's current file version. */
export type PrivacyState = Partial<Record<PrivacyItem, PrivacyAnswer>>;

export type GateRelease = ReleaseDates & { scopes: readonly string[]; has_form: boolean };

const PEOPLE_TERMS = new Set([
  "person", "people", "human", "humans", "face", "faces", "man", "men", "woman", "women",
  "adult", "adults", "child", "children", "kid", "kids", "baby", "toddler", "girl", "boy",
  "senior", "elderly", "portrait", "smile", "smiling", "crowd", "nurse", "doctor", "patient",
  "caregiver", "family", "selfie", "grandparent", "grandmother", "grandfather", "teen", "teenager",
]);

/** Conservative: any people-ish AI tag counts as a signal. */
export function aiSuggestsPeople(tagNames: readonly string[]): boolean {
  return tagNames.some((name) =>
    name
      .toLowerCase()
      .split(/[^a-z]+/)
      .some((word) => PEOPLE_TERMS.has(word)),
  );
}

export type PeopleDecision = { value: boolean | null; source: "approver" | "ai" | null };

/** The approver's explicit answer wins; otherwise a people AI tag means yes; otherwise unknown. */
export function containsPeopleDecision(state: PrivacyState, aiPeople: boolean): PeopleDecision {
  const answer = state.contains_people;
  if (answer) return { value: answer.checked, source: "approver" };
  if (aiPeople) return { value: true, source: "ai" };
  return { value: null, source: null };
}

export type PrivacyGate = {
  canApprove: boolean;
  people: PeopleDecision;
  /** Human-readable reasons Approve is disabled, in checklist order. */
  blockers: string[];
  /** Intended uses not covered by any usable linked release. */
  uncovered: ReleaseScope[];
};

/** A linked release counts toward "on file" only when active and its signed form is uploaded. */
export function usableReleases<T extends GateRelease>(releases: readonly T[], today: string): T[] {
  return releases.filter((r) => r.has_form && releaseStatus(r, today) === "active");
}

export function uncoveredUses(intended: readonly ReleaseScope[], releases: readonly GateRelease[]): ReleaseScope[] {
  const covered = new Set(releases.flatMap((r) => r.scopes));
  return intended.filter((use) => !covered.has(use));
}

/**
 * Approve is enabled only when:
 * - "Contains identifiable people" is answered (or implied yes by people AI tags), and
 * - when yes: a usable release is linked, and Release on file, No PHI visible, and
 *   Scope matches (with a non-empty intended use covered by those releases) are all ticked.
 * When no: nothing else is required; the PHI tick stays optional.
 */
export function evaluatePrivacyGate(input: {
  state: PrivacyState;
  aiPeople: boolean;
  releases: readonly GateRelease[];
  today: string;
}): PrivacyGate {
  const people = containsPeopleDecision(input.state, input.aiPeople);
  const blockers: string[] = [];
  let uncovered: ReleaseScope[] = [];

  if (input.releases.some((r) => releaseStatus(r, input.today) !== "active")) {
    blockers.push("A linked release is expired or revoked. Unlink it first.");
  }
  if (people.value === null) {
    blockers.push(`Answer “${PRIVACY_ITEM_LABELS.contains_people}”.`);
  } else if (people.value) {
    const usable = usableReleases(input.releases, input.today);
    if (usable.length === 0) {
      blockers.push("Link an active photo release with its signed form uploaded.");
    }
    if (!input.state.release_on_file?.checked) {
      blockers.push(`Tick “${PRIVACY_ITEM_LABELS.release_on_file}”.`);
    }
    if (!input.state.no_phi_visible?.checked) {
      blockers.push(`Tick “${PRIVACY_ITEM_LABELS.no_phi_visible}”.`);
    }
    const scope = input.state.scope_matches;
    const intended = scope?.intended_uses ?? [];
    if (!scope?.checked || intended.length === 0) {
      blockers.push(`Choose the intended use and tick “${PRIVACY_ITEM_LABELS.scope_matches}”.`);
    } else if (usable.length > 0) {
      uncovered = uncoveredUses(intended, usable);
      if (uncovered.length > 0) {
        blockers.push(`Linked releases do not cover: ${formatScopes(uncovered)}.`);
      }
    }
  }

  return { canApprove: blockers.length === 0, people, blockers, uncovered };
}

export function parsePrivacyCheck(
  body: unknown,
):
  | { ok: true; item: PrivacyItem; checked: boolean; intended_uses: ReleaseScope[] | null }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid check." };
  const b = body as Record<string, unknown>;
  if (!isPrivacyItem(b.item)) return { ok: false, error: "Unknown checklist item." };
  if (typeof b.checked !== "boolean") return { ok: false, error: "checked must be true or false." };
  if (b.item !== "scope_matches") {
    return { ok: true, item: b.item, checked: b.checked, intended_uses: null };
  }
  const uses = Array.isArray(b.intended_uses)
    ? RELEASE_SCOPES.filter((scope) => (b.intended_uses as unknown[]).includes(scope))
    : [];
  if (b.checked && uses.length === 0) return { ok: false, error: "Choose at least one intended use." };
  return { ok: true, item: "scope_matches", checked: b.checked, intended_uses: uses };
}
