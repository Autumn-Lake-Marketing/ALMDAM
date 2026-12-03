/** Stable embedding text. No database. */

import { createHash } from "node:crypto";
import type { PhiSeverity } from "./ai-analysis-rules";

export const EMBED_TEXT_VERSION = "1";
export const EMBED_TEXT_MAX = 8_000;
export const VISIBLE_TEXT_EMBED_MAX = 4_000;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const SEASONS = [
  "winter",
  "winter",
  "spring",
  "spring",
  "spring",
  "summer",
  "summer",
  "summer",
  "fall",
  "fall",
  "fall",
  "winter",
] as const;

export type EmbeddingTextInput = {
  filename: string;
  mimeType: string;
  facilityNames?: readonly string[];
  descriptiveTags?: readonly string[];
  aiTags?: readonly string[];
  description?: string | null;
  keywords?: readonly string[];
  visibleText?: string | null;
  phiSeverity?: PhiSeverity | null;
  capturedAt?: string | null;
};

export function embeddingTitle(filename: string): string {
  const base = filename.replace(/\.[^.]+$/, "");
  return base.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

export function embeddingTypeLabel(mimeType: string): string {
  const base = mimeType.toLowerCase().split(";")[0].trim();
  const [major, sub] = base.split("/");
  const kind = major === "image" || major === "video" ? major : "document";
  return sub ? `${kind} (${sub})` : kind;
}

/** Northern-hemisphere season from an embedded capture timestamp. No date → null. */
export function takenLine(capturedAt: string | null | undefined): string | null {
  if (!capturedAt?.trim()) return null;
  const date = new Date(capturedAt);
  if (Number.isNaN(date.getTime())) return null;
  const month = date.getUTCMonth();
  return `Taken: ${MONTHS[month]} ${date.getUTCFullYear()} (${SEASONS[month]})`;
}

export function buildEmbeddingText(asset: EmbeddingTextInput): string {
  const lines: string[] = [];
  const title = embeddingTitle(asset.filename);
  if (title) lines.push(`Title: ${title}`);
  lines.push(`Type: ${embeddingTypeLabel(asset.mimeType)}`);
  const facilities = (asset.facilityNames ?? []).map((name) => name.trim()).filter(Boolean);
  if (facilities.length > 0) lines.push(`Facilities: ${facilities.join(", ")}`);
  const tags = (asset.descriptiveTags ?? []).map((name) => name.trim()).filter(Boolean);
  if (tags.length > 0) lines.push(`Tags: ${tags.join(", ")}`);
  const aiTags = (asset.aiTags ?? []).map((name) => name.trim()).filter(Boolean);
  if (aiTags.length > 0) lines.push(`AI tags: ${aiTags.join(", ")}`);
  const description = asset.description?.trim();
  if (description) lines.push(`Description: ${description}`);
  const keywords = (asset.keywords ?? []).map((name) => name.trim()).filter(Boolean);
  if (keywords.length > 0) lines.push(`Keywords: ${keywords.join(", ")}`);
  if (asset.phiSeverity !== "review") {
    const visible = asset.visibleText?.trim().slice(0, VISIBLE_TEXT_EMBED_MAX);
    if (visible) lines.push(`Text in image: ${visible}`);
  }
  const taken = takenLine(asset.capturedAt);
  if (taken) lines.push(taken);
  const text = lines.join("\n");
  return text.length > EMBED_TEXT_MAX ? text.slice(0, EMBED_TEXT_MAX) : text;
}

export function embeddingContentHash(model: string, text: string): string {
  return createHash("sha256").update(`${model}|${EMBED_TEXT_VERSION}|${text}`).digest("hex");
}
