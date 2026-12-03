/**
 * Settings search. Case-insensitive, every word must match, ranked.
 * Blank queries return nothing. Entries above the role are left out.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { sectionById, type SettingEntry, type SettingsSectionId } from "./settings-registry";

function norm(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function wordsOf(query: string): string[] {
  const text = norm(query);
  if (!text) return [];
  return text.split(" ");
}

function blob(entry: SettingEntry, sectionLabel: string): string {
  return norm(
    [
      entry.label,
      entry.description,
      entry.offNote ?? "",
      ...(entry.keywords ?? []),
      entry.group ?? "",
      sectionLabel,
      entry.id,
      entry.id.replace(/_/g, " "),
    ].join(" "),
  );
}

function sectionLabel(id: SettingsSectionId): string {
  return sectionById(id).label;
}

/** Lower is a better match. Label prefix beats label contains, then keyword, prose, then id. */
export function settingsSearchRank(entry: SettingEntry, query: string): number {
  const q = norm(query);
  const label = norm(entry.label);
  if (q && label.startsWith(q)) return 0;
  if (q && label.includes(q)) return 1;
  const keywords = (entry.keywords ?? []).map(norm);
  const parts = q.split(" ");
  if (keywords.some((keyword) => keyword.includes(q) || parts.every((word) => keyword.includes(word)))) return 2;
  const prose = norm(`${entry.description} ${entry.offNote ?? ""}`);
  if (prose.includes(q) || parts.every((word) => prose.includes(word))) return 3;
  const id = norm(entry.id.replace(/_/g, " "));
  if (norm(entry.id).includes(q) || id.includes(q)) return 4;
  return 5;
}

export function searchSettings(query: string, entries: readonly SettingEntry[], role: AppRole): SettingEntry[] {
  const words = wordsOf(query);
  if (words.length === 0) return [];
  const visible = entries.filter((entry) => hasRole(role, entry.minRole));
  const hits = visible.filter((entry) => {
    const text = blob(entry, sectionLabel(entry.section));
    return words.every((word) => text.includes(word));
  });
  return hits.sort(
    (a, b) => settingsSearchRank(a, query) - settingsSearchRank(b, query) || a.label.localeCompare(b.label),
  );
}
