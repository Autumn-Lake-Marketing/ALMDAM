/** PHI categories, rule flags, and vision rendition URLs. No network or database. */

import { isPdfMime, isSvgMime } from "./ai-tag-source";
import { AI_DESCRIPTION_SENTENCES, AI_DESCRIPTION_WORDS } from "./ai-description-rules";

export const ANALYSIS_PROMPT_VERSION = "1";

export const PHI_CATEGORIES = [
  "person_name",
  "identifiable_face",
  "date_of_birth",
  "medical_info",
  "medical_record_number",
  "room_or_bed_number",
  "wristband_or_badge",
  "screen_or_document",
  "contact_info",
] as const;

export type PhiCategory = (typeof PHI_CATEGORIES)[number];
export type PhiSeverity = "none" | "info" | "review";
export type PhiConfidence = "low" | "medium" | "high";

export type PhiAssetView = {
  severity: PhiSeverity;
  categories: PhiCategory[];
  reasons: string[];
  open: boolean;
  fingerprint: string | null;
  /** Screen or document is visible, and the text cannot be read. Informational only. */
  illegibleScreen?: boolean;
};

export const PHI_CATEGORY_LABELS: Record<PhiCategory, string> = {
  person_name: "Person name",
  identifiable_face: "Identifiable person",
  date_of_birth: "Date of birth",
  medical_info: "Medical information",
  medical_record_number: "Medical record number",
  room_or_bed_number: "Room or bed number",
  wristband_or_badge: "Wristband or badge",
  screen_or_document: "Screen or document",
  contact_info: "Contact information",
};

export const IDENTIFIABLE_FACE_CHIP = "Identifiable person — confirm a photo release covers them";

const DATE_NEAR =
  String.raw`(?:\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{2,4})`;

const RULES: { category: PhiCategory; pattern: RegExp }[] = [
  { category: "room_or_bed_number", pattern: /\b(?:rooms?|rms?|beds?|suites?|ste)\s*(?:#|no\.?|number)?\s*\d{1,4}[a-z]?\b/i },
  { category: "date_of_birth", pattern: new RegExp(String.raw`\b(?:d\.?\s*o\.?\s*b\.?|date of birth|born)\b[\s\S]{0,24}?` + DATE_NEAR, "i") },
  { category: "medical_record_number", pattern: /\b(?:mrn|medical record(?:\s+number)?|patient\s*id|chart)\b(?:\s*(?:number|#|no\.?|:))?\s*[:#-]?\s*\d{2,}/i },
  { category: "contact_info", pattern: /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/ },
  { category: "person_name", pattern: /\b(?:name|resident|patient)\s*:/i },
  { category: "person_name", pattern: /\b(?:happy birthday|welcome)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/ },
  { category: "medical_info", pattern: /\b(?:meds?|medications?|prescriptions?|rx)\b/i },
];

const WRISTBAND_TAGS = ["wristband", "badge", "name tag", "nametag", "lanyard", "id card", "name badge"];
const SCREEN_TAGS = ["monitor", "screen", "clipboard", "document", "whiteboard", "chart"];

export function isPhiCategory(value: string): value is PhiCategory {
  return (PHI_CATEGORIES as readonly string[]).includes(value);
}

const ILLEGIBLE_TEXT =
  /not legible|not readable|illegible|unreadable|cannot be read|can't be read|can’t be read|cannot read|can't read|can’t read|no readable|text (?:is |was )?not/;

/** A screen or document flag is noise when the picture has no readable text. */
export function screenDocumentIsIllegible(input: {
  categories: readonly string[];
  reasons: readonly string[];
  visibleText?: string | null;
}): boolean {
  const categories = new Set(input.categories);
  if (!categories.has("screen_or_document")) return false;
  for (const category of categories) {
    if (category !== "screen_or_document" && category !== "identifiable_face") return false;
  }
  if (ILLEGIBLE_TEXT.test(input.reasons.join(" ").toLowerCase())) return true;
  return (input.visibleText ?? "").trim() === "";
}

export const ILLEGIBLE_SCREEN_NOTE = "Papers or a screen are visible, but the text can't be read";

/** Shown after Re-run AI tags when the image reading did not finish (lib/ai-analysis.ts codes). */
export function readingSkipReason(code: string | null | undefined): string {
  switch (code) {
    case "flag_off":
      return "Image reading is turned off (Settings, AI & smart search). Stored AI tags stay.";
    case "core_variant":
      return "Branding files are not read by the AI.";
    case "unsupported_type":
      return "This file type is not read by the AI.";
    case "daily_cap":
      return "Today's AI reading limit was reached. It reads this file again tomorrow.";
    case "auth":
      return "The AI service is not set up, so the file was not read. Stored AI tags stay.";
    case "unavailable":
      return "The picture could not be loaded for the AI. Try again in a minute.";
    default:
      return "The AI could not read this file just now. Stored AI tags stay. Try again in a minute.";
  }
}

export function phiSeverity(
  categories: readonly PhiCategory[],
  options?: { illegibleScreen?: boolean },
): PhiSeverity {
  const unique = new Set(categories);
  if (unique.size === 0) return "none";
  const blocking = [...unique].filter((category) => category !== "identifiable_face");
  if (blocking.length === 0) return "info";
  if (blocking.length === 1 && blocking[0] === "screen_or_document" && options?.illegibleScreen) return "info";
  return "review";
}

/** Mask digit runs of 3+ and date-like tokens, then cap at 120 characters. */
export function sanitizePhiReason(value: string): string {
  let text = value.replace(/\s+/g, " ").trim();
  text = text.replace(
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{2,4}\b/gi,
    "###",
  );
  text = text.replace(/\b\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}\b/g, "###");
  text = text.replace(/\b\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}\b/g, "###");
  text = text.replace(/\d{3,}/g, "###");
  if (text.length > 120) text = text.slice(0, 120).trim();
  return text;
}

export function computeRulePhiFlags(
  visibleText: string,
  aiTagNames: readonly string[],
): { categories: PhiCategory[]; reasons: string[] } {
  const categories: PhiCategory[] = [];
  const reasons: string[] = [];
  const text = visibleText ?? "";
  const seen = new Set<PhiCategory>();
  function add(category: PhiCategory, reason: string) {
    if (seen.has(category)) return;
    seen.add(category);
    categories.push(category);
    const clean = sanitizePhiReason(reason);
    if (clean) reasons.push(clean);
  }

  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      add(rule.category, ruleReason(rule.category));
    }
  }

  const tags = aiTagNames.map((name) => name.toLowerCase());
  if (tags.some((name) => WRISTBAND_TAGS.some((needle) => name.includes(needle)))) {
    add("wristband_or_badge", "A badge, wristband, or name tag is visible");
  }
  if (text.trim() && tags.some((name) => SCREEN_TAGS.some((needle) => name.includes(needle)))) {
    add("screen_or_document", "A screen or document has readable text");
  }
  return { categories, reasons };
}

function ruleReason(category: PhiCategory): string {
  switch (category) {
    case "room_or_bed_number":
      return "A room, bed, or suite number is visible";
    case "date_of_birth":
      return "A date of birth is visible";
    case "medical_record_number":
      return "A medical record or patient id is visible";
    case "contact_info":
      return "A phone number is visible";
    case "person_name":
      return "A person name label is visible";
    case "medical_info":
      return "Medication or prescription wording is visible";
    default:
      return PHI_CATEGORY_LABELS[category];
  }
}

export function mergePhiFlags(
  model: { categories: readonly string[]; reasons: readonly string[] },
  rules: { categories: readonly PhiCategory[]; reasons: readonly string[] },
  visibleText?: string | null,
): { categories: PhiCategory[]; reasons: string[]; severity: PhiSeverity } {
  const categories: PhiCategory[] = [];
  const seen = new Set<PhiCategory>();
  for (const raw of [...model.categories, ...rules.categories]) {
    if (!isPhiCategory(raw) || seen.has(raw)) continue;
    seen.add(raw);
    categories.push(raw);
  }
  const reasons: string[] = [];
  const reasonSeen = new Set<string>();
  for (const raw of [...model.reasons, ...rules.reasons]) {
    const clean = sanitizePhiReason(raw);
    if (!clean || reasonSeen.has(clean.toLowerCase())) continue;
    reasonSeen.add(clean.toLowerCase());
    reasons.push(clean);
    if (reasons.length >= 5) break;
  }
  return {
    categories,
    reasons,
    severity: phiSeverity(categories, {
      illegibleScreen: screenDocumentIsIllegible({ categories, reasons, visibleText }),
    }),
  };
}

/** Haiku stays when it is sure. Low confidence or a result that does not validate is read once more on Sonnet. */
export function visionNeedsStrongerModel(input: { valid: boolean; confidence?: string | null }): boolean {
  if (!input.valid) return true;
  return input.confidence !== "medium" && input.confidence !== "high";
}

export function analysisFingerprint(input: {
  currentVersionId: string | null;
  contentSha256: string | null;
  model: string;
}): string {
  return `${input.currentVersionId ?? ""}|${input.contentSha256 ?? ""}|${input.model}|${ANALYSIS_PROMPT_VERSION}`;
}

export function collapseVisibleText(value: string): string {
  const text = value.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[^\S\n]+/g, " ").trim();
  return text.length > 20_000 ? text.slice(0, 20_000) : text;
}

export function isScreenshotName(filename: string): boolean {
  return /screenshot|screen[\s_-]?shot/i.test(filename);
}

/**
 * Vision input size. Null means no vision call (video and other unsupported types).
 *
 * A PDF (or Illustrator file) sends pictures of its first two pages, but only pages it has: asking
 * for `pg_2` of a one-page PDF is refused (Cloudinary answers an error, and the image engine throws
 * "That PDF page does not exist."), and that refusal used to fail the whole reading, so one-page
 * PDFs (most flyers) never got AI tags (Oct 29, 2026, item 3). `pageCount` null means the page
 * count could not be read: page 2 is still asked for, and is optional (see `requiredRenditions`).
 */
export function visionRenditionTransforms(mime: string, filename: string, pageCount: number | null = null): string[] | null {
  if (isPdfMime(mime)) {
    const size = "c_limit,w_1536,h_1536,f_jpg,q_auto";
    return pageCount === 1 ? [`pg_1,${size}`] : [`pg_1,${size}`, `pg_2,${size}`];
  }
  if (isSvgMime(mime) || isScreenshotName(filename)) {
    return ["c_limit,w_1536,h_1536,f_jpg,q_auto"];
  }
  const base = mime.toLowerCase().split(";")[0].trim();
  if (base.startsWith("image/")) return ["c_limit,w_1024,h_1024,f_jpg,q_auto"];
  return null;
}

export function visionRenditionUrls(
  cloudinaryUrl: string,
  mime: string,
  filename: string,
  pageCount: number | null = null,
): string[] | null {
  const transforms = visionRenditionTransforms(mime, filename, pageCount);
  if (!transforms || !cloudinaryUrl.includes("/upload/")) return null;
  return transforms.map((transform) => cloudinaryUrl.replace("/upload/", `/upload/${transform}/`));
}

/**
 * How many of the renditions must arrive for the reading to go ahead: the first picture always;
 * later ones (page 2 of a PDF) are a bonus, so a page that is missing or fails to render never
 * stops the reading.
 */
export function requiredRenditions(urls: readonly unknown[]): number {
  return Math.min(1, urls.length);
}

/**
 * The pictures to send, from the fetch results in rendition order: null when a required one is
 * missing, else every picture that arrived, in order.
 */
export function usableRenditions<T>(results: readonly (T | null)[]): T[] | null {
  const required = requiredRenditions(results);
  for (let index = 0; index < required; index += 1) if (results[index] == null) return null;
  const images = results.filter((item): item is T => item != null);
  return images.length > 0 ? images : null;
}

export const ANALYSIS_PROMPT = `You extract search text and privacy flags from one facility photo or document.
Return only the structured object.
visible_text: verbatim legible text, at most about 4,000 characters (for a long document, the headings and the lines that matter most). Empty string when there is none. Do not invent text.
description: ${AI_DESCRIPTION_SENTENCES} sentences (${AI_DESCRIPTION_WORDS} words) for search, plain and concrete, using the words someone would search with. Cover whatever applies: how many people and what they are doing (such as smiling, dancing, eating, playing cards, exercising); the type of place (such as dining room, patio, garden, lobby, therapy gym, bedroom, chapel, parking lot), indoor or outdoor, and season or weather cues; the event or occasion (such as birthday party, holiday celebration, outing, therapy session, staff meeting, award); notable objects (such as balloons, cake, flowers, wheelchair, walker, decorations, vehicles); clothing, uniforms, and the main colors, including brand colors; signs, banners, logos, or other visible text in general terms (quote only short generic wording such as "Happy Holidays", never a name, number, or date); the mood; and the shot (wide, group shot, close-up, portrait, overhead). For a logo, graphic, flyer, or document, say what kind it is, what it is for, its layout, and its colors. Describe only what is visible. No names. Never guess who someone is, or anyone's age, ethnicity, religion, health, diagnosis, or disability (say "a person using a walker", not why).
keywords: at most 15 lowercase search words.
phi.categories: only from person_name, identifiable_face, date_of_birth, medical_info, medical_record_number, room_or_bed_number, wristband_or_badge, screen_or_document, contact_info. identifiable_face means a person could be recognized. medical_info means diagnosis, medication, care notes, or charts.
phi.reasons: at most 5. Each is at most 120 characters and describes the kind and location only, such as "Name tag visible on a resident (left)" or "Whiteboard with what looks like a room number". Never quote the value, the name, the number, or the date.
phi.confidence: low, medium, or high.
confidence: low, medium, or high. How sure you are about the description and the keywords. Use low when the picture is unclear or you are guessing.`;
