/**
 * Pure asset-request decisions. No database, cookies, or network.
 * Public payloads are built here so a route cannot accidentally add library fields.
 */

import { normalizeAuthEmail } from "./auth-rules";

export const REQUEST_TYPES = ["asset", "access", "guest_access"] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

export const DELIVERABLE_KINDS = ["logo", "photo", "video", "design", "document", "other"] as const;
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];

export const DELIVERABLE_KIND_LABELS: Record<DeliverableKind, string> = {
  logo: "Logo",
  photo: "Photo",
  video: "Video",
  design: "Design / graphic",
  document: "Document / PDF",
  other: "Other",
};

/** Stored values. internal, social, print, and paid_ads match photo-release scopes. */
export const INTENDED_USES = ["internal", "social", "print", "paid_ads", "website", "other"] as const;
export type IntendedUse = (typeof INTENDED_USES)[number];

export const INTENDED_USE_LABELS: Record<IntendedUse, string> = {
  internal: "Internal",
  social: "Social media",
  print: "Print",
  paid_ads: "Paid ads",
  website: "Website / email",
  other: "Other",
};

/** One example image or PDF. Matches the request-examples bucket limit. */
export const EXAMPLE_MAX_BYTES = 8 * 1024 * 1024;

export const REQUEST_STATUSES = ["new", "in_progress", "fulfilled", "declined"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_SOURCES = ["staff", "public_link"] as const;
export type RequestSource = (typeof REQUEST_SOURCES)[number];

export const RESIDENT_ANSWERS = ["yes", "no", "unsure"] as const;
export type ResidentAnswer = (typeof RESIDENT_ANSWERS)[number];

export const REQUEST_LINK_MODES = ["open", "password"] as const;
export type RequestLinkMode = (typeof REQUEST_LINK_MODES)[number];

export const DUE_FILTERS = ["soon", "overdue"] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

export const REQUEST_SUBMIT_LIMIT = 10;
export const ACCESS_REQUEST_TITLE = "Access request";
export const CONSENT_CHECK_COPY =
  "This request may include residents. Before fulfilling, make sure the files you pick have a photo release (their release status shows on each asset).";
export const ASSIGNEE_ERROR = "Choose an active approver or admin, or leave this unassigned.";

export const REQUESTS_OFF = "Requests are turned off.";
export const REQUEST_LINKS_OFF = "Request links are turned off.";
export const ACCESS_REQUESTS_OFF = "Access requests are turned off.";
export const REQUEST_LINK_GONE = "This request link is no longer available.";
export const REQUEST_RATE_LIMIT = "Too many requests. Try again in an hour.";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;

export type DueTone = "overdue" | "soon" | "later" | "none";

export type PublicRequestStatus = {
  title: string;
  status: RequestStatus;
  due_on: string | null;
  decline_reason: string | null;
  share_url: string | null;
  restriction_lifted: boolean;
};

export type StaffRequestInput = {
  request_type: "asset";
  title: string;
  details: string | null;
  facility_id: string | null;
  due_on: string | null;
  identifiable_residents: ResidentAnswer;
  intended_uses: IntendedUse[];
  deliverable_kinds: DeliverableKind[];
};

export type AccessRequestInput = {
  request_type: "access";
  title: typeof ACCESS_REQUEST_TITLE;
  details: string;
  due_on: string | null;
  target_asset_id: string;
};

export type PublicRequestInput = {
  title: string;
  details: string | null;
  due_on: string | null;
  identifiable_residents: ResidentAnswer;
  intended_uses: IntendedUse[];
  requester_name: string | null;
  requester_email: string | null;
  deliverable_kinds: DeliverableKind[];
};

export type RequestLinkInput = {
  name: string;
  facility_id: string | null;
  access_mode: RequestLinkMode;
  password: string | null;
  expires_at: string | null;
};

export type RequestPatch = {
  status?: "new" | "in_progress" | "declined";
  assignee_email?: string | null;
  due_on?: string | null;
  internal_notes?: string | null;
  decline_reason?: string | null;
};

export type FulfilChoice =
  | { kind: "access"; mode: "link"; share: Record<string, unknown> }
  | { kind: "access"; mode: "lift" }
  | { kind: "assets"; assetIds: string[]; share: Record<string, unknown> }
  | { kind: "collection"; collectionId: string; share: Record<string, unknown> };

/** Suggested end for a private access link. The approver can clear it. */
export const ACCESS_SHARE_DEFAULT_DAYS = 14;

export function defaultAccessShareExpiry(now = Date.now()): string {
  return new Date(now + ACCESS_SHARE_DEFAULT_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

/** Activity sentence for a deliberate grant of a restricted file. The email is the requester. */
export function restrictedAccessShareSummary(email: string | null | undefined): string {
  const who = email?.trim() || "the requester";
  return `Shared a restricted file with ${who} for an access request`;
}

/**
 * Viewers and contributors can ask. Approvers never see the button.
 * An open request for this person replaces it with a disabled label.
 */
export function fileAccessPrompt(input: {
  approver: boolean;
  guest: boolean;
  enabled: boolean;
  needsAccess: boolean;
  pending: boolean;
}): "hidden" | "request" | "requested" {
  if (input.approver || input.guest || !input.enabled || !input.needsAccess) return "hidden";
  return input.pending ? "requested" : "request";
}

export function fileRestrictionActions(
  approver: boolean,
  status: string,
): { restrict: boolean; lift: boolean } {
  if (!approver) return { restrict: false, lift: false };
  return { restrict: status === "approved", lift: status === "restricted" };
}

export const RESTRICTED_DOWNLOAD_NOTE =
  "This file is restricted. Only approvers and admins can download it.";

/** Fulfilled access request with no share, and the file is approved again. */
export function accessRestrictionLifted(input: {
  requestType: string;
  status: string;
  shareToken?: string | null;
  assetStatus?: string | null;
}): boolean {
  return (
    input.requestType === "access" &&
    input.status === "fulfilled" &&
    !input.shareToken &&
    input.assetStatus === "approved"
  );
}

export type RequestListQuery = {
  status: RequestStatus | "";
  facilityId: string;
  due: DueFilter | "";
  type: RequestType | "";
  source: RequestSource | "";
};

export function isRequestStatus(value: string): value is RequestStatus {
  return (REQUEST_STATUSES as readonly string[]).includes(value);
}

export function isRequestType(value: string): value is RequestType {
  return (REQUEST_TYPES as readonly string[]).includes(value);
}

export function isDeliverableKind(value: string): value is DeliverableKind {
  return (DELIVERABLE_KINDS as readonly string[]).includes(value);
}

export function deliverableKindLabel(value: string | null | undefined): string | null {
  if (!value || !isDeliverableKind(value)) return null;
  return DELIVERABLE_KIND_LABELS[value];
}

export function parseDeliverableKind(value: unknown): { kind: DeliverableKind } | { error: string } {
  const kinds = parseDeliverableKinds(value);
  if ("error" in kinds) return kinds;
  const kind = kinds.kinds[0];
  if (!kind) return { error: "Pick a type." };
  return { kind };
}

/** flyer / social (and the older flyer_print / social_graphic names) become design. */
export function legacyDeliverableKinds(value: string | null | undefined): DeliverableKind[] {
  if (!value) return [];
  if (value === "flyer" || value === "social" || value === "flyer_print" || value === "social_graphic") {
    return ["design"];
  }
  return isDeliverableKind(value) ? [value] : [];
}

export function parseDeliverableKinds(value: unknown): { kinds: DeliverableKind[] } | { error: string } {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!raw) return { error: "Pick at least one type." };
  const kinds: DeliverableKind[] = [];
  for (const item of raw) {
    const text = String(item).trim();
    if (!text) continue;
    if (!isDeliverableKind(text)) return { error: "Pick a type." };
    if (!kinds.includes(text)) kinds.push(text);
  }
  if (kinds.length === 0) return { error: "Pick at least one type." };
  return { kinds };
}

export function deliverableKindLabels(values: readonly string[] | null | undefined): string[] {
  const labels: string[] = [];
  for (const value of values ?? []) {
    const label = deliverableKindLabel(value) ?? (legacyDeliverableKinds(value)[0] ? deliverableKindLabel(legacyDeliverableKinds(value)[0]) : null);
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** Empty file is "no example". A present file must be a sniffed image or PDF under the cap. */
export function exampleAttachmentError(input: {
  size: number;
  sniffed: { mime: string; ext: string } | null;
}): string | null {
  if (input.size <= 0) return null;
  if (input.size > EXAMPLE_MAX_BYTES) return "Example file must be 8 MB or smaller.";
  if (!input.sniffed) return "Example must be a JPEG, PNG, WebP, or PDF.";
  return null;
}

export function exampleDownloadName(filename: string | null | undefined, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, "").slice(0, 8) || "bin";
  const raw = (filename ?? "example").replace(/\.[^.]+$/, "");
  const base = raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return `${base || "example"}.${safeExt.toLowerCase()}`;
}

export function isRequestSource(value: string): value is RequestSource {
  return (REQUEST_SOURCES as readonly string[]).includes(value);
}

export function isResidentAnswer(value: string): value is ResidentAnswer {
  return (RESIDENT_ANSWERS as readonly string[]).includes(value);
}

export function isRequestLinkMode(value: string): value is RequestLinkMode {
  return (REQUEST_LINK_MODES as readonly string[]).includes(value);
}

export function requestIdShape(value: string): boolean {
  return UUID_RE.test(value);
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function addUtcDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Open requests only. Fulfilled and declined stay neutral. */
export function dueTone(dueOn: string | null, status: RequestStatus, today: string): DueTone {
  if (!dueOn || status === "fulfilled" || status === "declined") return "none";
  if (dueOn < today) return "overdue";
  if (dueOn <= addUtcDays(today, 3)) return "soon";
  return "later";
}

export function consentBanner(input: {
  releasesOn: boolean;
  residents: ResidentAnswer;
  status: RequestStatus;
}): boolean {
  return input.releasesOn && input.residents === "yes" && input.status !== "fulfilled" && input.status !== "declined";
}

export function assetNeedsAccessRequest(asset: {
  status: string;
  restriction_reason?: string | null;
  expired_at?: string | null;
}): boolean {
  return asset.status === "restricted" || asset.restriction_reason === "asset_expired" || Boolean(asset.expired_at);
}

/** Pending, rejected, and archived stay approver-only, same as the asset page. */
export function assetVisibleForAccessRequest(status: string, approver: boolean): boolean {
  if (status === "pending" || status === "rejected" || status === "archived") return approver;
  return status === "approved" || status === "restricted";
}

export function requestLinkOpen(
  link: { active: boolean; expires_at: string | null },
  now = Date.now(),
): boolean {
  if (!link.active) return false;
  if (!link.expires_at) return true;
  const at = new Date(link.expires_at).getTime();
  if (Number.isNaN(at)) return false;
  return at > now;
}

export function requestLinkStatus(
  link: { active: boolean; expires_at: string | null },
  now = Date.now(),
): "active" | "expired" | "revoked" {
  if (!link.active) return "revoked";
  return requestLinkOpen(link, now) ? "active" : "expired";
}

export function submissionAllowed(countInWindow: number, limit = REQUEST_SUBMIT_LIMIT): boolean {
  return countInWindow < limit;
}

export function honeypotTripped(value: unknown): boolean {
  return typeof value === "string" ? value.trim().length > 0 : value != null && value !== false;
}

export function requestCollectionName(_id: string, title: string): string {
  return title.replace(/\s+/g, " ").trim().slice(0, 160);
}

/**
 * A request can be assigned to nobody, or to an active person who can see Requests (`people`:
 * Approvers and Admins by default, plus anyone an access grant gives See Requests, minus anyone it
 * was taken from).
 */
export function assigneeAllowed(email: string | null, people: readonly { email: string; active: boolean }[]): boolean {
  if (!email) return true;
  return people.some((person) => person.active && person.email === email);
}

export function publicSharePath(token: string | null | undefined): string | null {
  if (!token || !TOKEN_RE.test(token)) return null;
  return `/s/${token}`;
}

export function publicStatusPath(statusToken: string): string | null {
  if (!TOKEN_RE.test(statusToken)) return null;
  return `/r/status/${statusToken}`;
}

/** The only JSON a public submit may return. */
export function publicSubmitResponse(statusToken: string): { ok: true; statusPath: string } | { error: string } {
  const statusPath = publicStatusPath(statusToken);
  if (!statusPath) return { error: "Could not create a status link." };
  return { ok: true, statusPath };
}

/**
 * Status page fields only. Decline reason is included when the request was declined.
 * The share path is included when fulfilled. Everything else is dropped.
 */
export function toPublicRequestStatus(input: {
  title: string;
  status: string;
  due_on: string | null;
  decline_reason?: string | null;
  share_token?: string | null;
  request_type?: string | null;
  asset_status?: string | null;
}): PublicRequestStatus | null {
  if (!isRequestStatus(input.status)) return null;
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!title) return null;
  const due = input.due_on && DAY_RE.test(input.due_on) ? input.due_on : null;
  return {
    title,
    status: input.status,
    due_on: due,
    decline_reason:
      input.status === "declined" && input.decline_reason?.trim()
        ? input.decline_reason.trim().slice(0, 2000)
        : null,
    share_url: input.status === "fulfilled" ? publicSharePath(input.share_token) : null,
    restriction_lifted: accessRestrictionLifted({
      requestType: input.request_type ?? "",
      status: input.status,
      shareToken: input.share_token,
      assetStatus: input.asset_status,
    }),
  };
}

export function residentLabel(answer: ResidentAnswer): string {
  if (answer === "yes") return "Yes";
  if (answer === "no") return "No";
  return "Not sure";
}

export function requestStatusLabel(status: RequestStatus): string {
  if (status === "in_progress") return "In progress";
  if (status === "fulfilled") return "Fulfilled";
  if (status === "declined") return "Declined";
  return "New";
}

/** Files sent out show as Delivered. Closing an access request with no files stays Fulfilled. */
export function requestDeliveryLabel(input: {
  status: RequestStatus;
  shareToken?: string | null;
  shareActive?: boolean | null;
}): { label: string; filesHref: string | null; turnedOff: boolean } {
  const filesHref = input.status === "fulfilled" ? publicSharePath(input.shareToken) : null;
  if (!filesHref) return { label: requestStatusLabel(input.status), filesHref: null, turnedOff: false };
  const turnedOff = input.shareActive === false;
  return { label: "Delivered", filesHref: turnedOff ? null : filesHref, turnedOff };
}

function asRecord(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  return body as Record<string, unknown>;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.slice(0, max);
}

function parseDue(value: unknown): { due: string | null } | { error: string } {
  if (value == null || value === "") return { due: null };
  if (typeof value !== "string" || !DAY_RE.test(value)) return { error: "Due date must be YYYY-MM-DD." };
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { error: "Due date is not a real date." };
  }
  return { due: value };
}

export function isIntendedUse(value: unknown): value is IntendedUse {
  return typeof value === "string" && (INTENDED_USES as readonly string[]).includes(value);
}

function parseUses(value: unknown): { uses: IntendedUse[] } | { error: string } {
  if (value == null || value === "") return { uses: [] };
  if (typeof value === "string") {
    return parseUses(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    );
  }
  if (!Array.isArray(value)) return { error: "Intended use is not valid." };
  const uses: IntendedUse[] = [];
  for (const item of value) {
    if (!isIntendedUse(item)) return { error: "Intended use is not valid." };
    if (!uses.includes(item)) uses.push(item);
  }
  return { uses };
}

function parseResidents(value: unknown): ResidentAnswer {
  if (typeof value === "string" && isResidentAnswer(value)) return value;
  return "no";
}

function parseOptionalUuid(value: unknown, label: string): { id: string | null } | { error: string } {
  if (value == null || value === "") return { id: null };
  if (typeof value !== "string" || !requestIdShape(value)) return { error: `${label} is not valid.` };
  return { id: value };
}

export function parseStaffRequestBody(body: unknown): { error: string } | { input: StaffRequestInput } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  if (record.request_type === "access") return { error: "Use the access request form." };
  const title = cleanText(record.title, 160);
  if (!title) return { error: "Say what you need." };
  const details = cleanText(record.details, 4000);
  const facility = parseOptionalUuid(record.facility_id, "Facility");
  if ("error" in facility) return facility;
  const due = parseDue(record.due_on);
  if ("error" in due) return due;
  const uses = parseUses(record.intended_uses);
  if ("error" in uses) return uses;
  const kinds = parseDeliverableKinds(record.deliverable_kinds ?? record.deliverable_kind);
  if ("error" in kinds) return kinds;
  return {
    input: {
      request_type: "asset",
      title,
      details,
      facility_id: facility.id,
      due_on: due.due,
      identifiable_residents: parseResidents(record.identifiable_residents),
      intended_uses: uses.uses,
      deliverable_kinds: kinds.kinds,
    },
  };
}

export function parseAccessRequestBody(body: unknown): { error: string } | { input: AccessRequestInput } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  const asset = parseOptionalUuid(record.target_asset_id, "Asset");
  if ("error" in asset) return asset;
  if (!asset.id) return { error: "Asset is required." };
  const details = cleanText(record.reason ?? record.details, 4000);
  if (!details) return { error: "A reason is required." };
  const due = parseDue(record.due_on);
  if ("error" in due) return due;
  return {
    input: {
      request_type: "access",
      title: ACCESS_REQUEST_TITLE,
      details,
      due_on: due.due,
      target_asset_id: asset.id,
    },
  };
}

export function parsePublicRequestBody(body: unknown): { error: string } | { input: PublicRequestInput } | { honeypot: true } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  if (honeypotTripped(record.company_website)) return { honeypot: true };
  const title = cleanText(record.title, 160);
  if (!title) return { error: "Say what you need." };
  const details = cleanText(record.details, 4000);
  const due = parseDue(record.due_on);
  if ("error" in due) return due;
  const uses = parseUses(record.intended_uses);
  if ("error" in uses) return uses;
  const kinds = parseDeliverableKinds(record.deliverable_kinds ?? record.deliverable_kind);
  if ("error" in kinds) return kinds;
  const requester_name = cleanText(record.requester_name, 120);
  let requester_email: string | null = null;
  if (typeof record.requester_email === "string" && record.requester_email.trim()) {
    const email = normalizeAuthEmail(record.requester_email);
    if (!email) return { error: "Enter a valid email, or leave it blank." };
    requester_email = email;
  }
  return {
    input: {
      title,
      details,
      due_on: due.due,
      identifiable_residents: parseResidents(record.identifiable_residents),
      intended_uses: uses.uses,
      requester_name,
      requester_email,
      deliverable_kinds: kinds.kinds,
    },
  };
}

export function parseRequestLinkBody(body: unknown): { error: string } | { input: RequestLinkInput } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  const name = cleanText(record.name, 120);
  if (!name) return { error: "Name is required." };
  const facility = parseOptionalUuid(record.facility_id, "Facility");
  if ("error" in facility) return facility;
  const modeRaw = record.access_mode == null || record.access_mode === "" ? "open" : String(record.access_mode);
  if (!isRequestLinkMode(modeRaw)) return { error: "Access must be open or password." };
  const password = typeof record.password === "string" ? record.password : "";
  if (modeRaw === "password") {
    if (password.length < 8) return { error: "Password must be at least 8 characters." };
    if (password.length > 200) return { error: "Password is too long." };
  }
  let expires_at: string | null = null;
  if (typeof record.expires_at === "string" && record.expires_at.trim()) {
    const d = new Date(record.expires_at);
    if (Number.isNaN(d.getTime())) return { error: "Expiry is not a valid date." };
    expires_at = d.toISOString();
  }
  return {
    input: {
      name,
      facility_id: facility.id,
      access_mode: modeRaw,
      password: modeRaw === "password" ? password : null,
      expires_at,
    },
  };
}

export function parseRequestPatch(body: unknown): { error: string } | { patch: RequestPatch } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  const patch: RequestPatch = {};
  if (record.status != null && record.status !== "") {
    const status = String(record.status);
    if (status === "fulfilled") return { error: "Fulfil the request from the fulfil action." };
    if (status !== "new" && status !== "in_progress" && status !== "declined") {
      return { error: "Status must be new, in progress, or declined." };
    }
    patch.status = status;
  }
  if ("assignee_email" in record) {
    if (record.assignee_email == null || record.assignee_email === "") patch.assignee_email = null;
    else if (typeof record.assignee_email !== "string") return { error: "Assignee email is not valid." };
    else {
      const email = normalizeAuthEmail(record.assignee_email);
      if (!email) return { error: "Assignee email is not valid." };
      patch.assignee_email = email;
    }
  }
  if ("due_on" in record) {
    const due = parseDue(record.due_on);
    if ("error" in due) return due;
    patch.due_on = due.due;
  }
  if ("internal_notes" in record) {
    if (record.internal_notes == null || record.internal_notes === "") patch.internal_notes = null;
    else if (typeof record.internal_notes !== "string") return { error: "Notes are too long." };
    else if (record.internal_notes.trim().length > 4000) return { error: "Notes are too long." };
    else patch.internal_notes = record.internal_notes.trim();
  }
  if (patch.status === "declined" || "decline_reason" in record) {
    const reason = cleanText(record.decline_reason, 2000);
    if (patch.status === "declined" && !reason) return { error: "A decline reason is required." };
    if ("decline_reason" in record) patch.decline_reason = reason;
  }
  if (Object.keys(patch).length === 0) return { error: "Nothing to update." };
  return { patch };
}

export function parseFulfilBody(body: unknown): { error: string } | { choice: FulfilChoice } {
  const record = asRecord(body);
  if (!record) return { error: "Invalid JSON" };
  if ("access" in record) {
    if (record.access === "lift") return { choice: { kind: "access", mode: "lift" } };
    if (record.access === "link") {
      const share = asRecord(record.share) ?? {};
      return { choice: { kind: "access", mode: "link", share } };
    }
    return { error: "Choose a private link or lift the restriction." };
  }
  const share = asRecord(record.share) ?? record;
  const assetIds = Array.isArray(record.assetIds) ? record.assetIds : null;
  const collectionId = typeof record.collectionId === "string" ? record.collectionId.trim() : "";
  if (assetIds && collectionId) return { error: "Attach assets or choose a collection, not both." };
  if (assetIds) {
    const ids: string[] = [];
    for (const item of assetIds) {
      if (typeof item !== "string" || !requestIdShape(item)) return { error: "An asset id is not valid." };
      if (!ids.includes(item)) ids.push(item);
    }
    if (ids.length === 0) return { error: "Choose at least one approved asset." };
    if (ids.length > 50) return { error: "Attach at most 50 assets." };
    return { choice: { kind: "assets", assetIds: ids, share } };
  }
  if (collectionId) {
    if (!requestIdShape(collectionId)) return { error: "Collection is not valid." };
    return { choice: { kind: "collection", collectionId, share } };
  }
  return { error: "Choose assets or a collection." };
}

export function parseRequestListQuery(sp: {
  status?: string | string[];
  facility?: string | string[];
  due?: string | string[];
  type?: string | string[];
  source?: string | string[];
}): RequestListQuery {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const status = one(sp.status);
  const type = one(sp.type);
  const source = one(sp.source);
  const due = one(sp.due);
  const facility = one(sp.facility);
  return {
    status: isRequestStatus(status) ? status : "",
    type: isRequestType(type) ? type : "",
    source: isRequestSource(source) ? source : "",
    due: due === "soon" || due === "overdue" ? due : "",
    facilityId: requestIdShape(facility) ? facility : "",
  };
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** Short day for the queue, e.g. "Oct 20" (with the year when it is not this year). */
export function shortRequestDay(day: string, today: string): string {
  const at = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(at);
}

/** "Overdue by 2 days", "Due today", "Due in 3 days", "Due Oct 20". Null when there is no due date. */
export function requestDueLabel(dueOn: string | null, status: RequestStatus, today: string): string | null {
  if (!dueOn) return null;
  const days = daysBetween(today, dueOn);
  if (status === "fulfilled" || status === "declined") return `Due ${shortRequestDay(dueOn, today)}`;
  if (days < 0) return `Overdue by ${-days} ${days === -1 ? "day" : "days"}`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days <= 7) return `Due in ${days} days`;
  return `Due ${shortRequestDay(dueOn, today)}`;
}

/** Who asked: the staff name or email, or the request link a visitor used. */
export function requesterLabel(row: {
  source: RequestSource;
  requester_name: string | null;
  requester_email: string | null;
  request_link_name: string | null;
}): string {
  const person = row.requester_name?.trim() || row.requester_email?.trim() || "";
  if (row.source === "public_link") {
    const link = row.request_link_name?.trim() || "request link";
    return person ? `${person} via ${link}` : `Via ${link}`;
  }
  return person || "Staff";
}

/** The queue URL with some filters changed. Empty values drop out, so the URL stays short. */
export function requestQueueHref(query: RequestListQuery, patch: Partial<RequestListQuery>): string {
  const next = { ...query, ...patch };
  const params = new URLSearchParams();
  if (next.status) params.set("status", next.status);
  if (next.facilityId) params.set("facility", next.facilityId);
  if (next.due) params.set("due", next.due);
  if (next.type) params.set("type", next.type);
  if (next.source) params.set("source", next.source);
  const text = params.toString();
  return text ? `/requests?${text}` : "/requests";
}

/** True when any filter other than the status tab is set. */
export function requestFiltersActive(query: RequestListQuery): boolean {
  return Boolean(query.facilityId || query.due || query.type || query.source);
}
