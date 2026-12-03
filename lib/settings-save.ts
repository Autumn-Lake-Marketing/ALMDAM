/**
 * Pure picker for a section's feature-toggle form.
 * Only keys listed in `_keys` and owned by `_section` can change.
 * A missing or empty `_keys` is an error. Unknown keys are ignored.
 */

import { isFeatureFlagKey, type FeatureFlagKey, type FeatureFlags } from "./feature-flags";
import { isSectionControl, isSettingsSectionId, sectionEntries, type SettingsSectionId } from "./settings-registry";

export type SubmittedFlagForm = {
  section: string | null;
  /** Null when the form did not post `_keys` at all. */
  keys: readonly string[] | null;
  values: Readonly<Record<string, string | null | undefined>>;
};

export type PickSubmittedFlagsResult =
  | { ok: true; section: SettingsSectionId; next: FeatureFlags; changed: FeatureFlagKey[] }
  | { ok: false; error: string };

const MISSING_KEYS = "This form did not include the settings it should save.";

export function pickSubmittedFlags(form: SubmittedFlagForm, before: FeatureFlags): PickSubmittedFlagsResult {
  if (!form.keys || form.keys.length === 0) {
    return { ok: false, error: MISSING_KEYS };
  }
  if (!form.section || !isSettingsSectionId(form.section)) {
    return { ok: false, error: "That settings section is not valid." };
  }
  const section: SettingsSectionId = form.section;
  const allowed = new Set(
    sectionEntries(section, "admin")
      .filter((entry) => entry.kind === "flag" && isSectionControl(entry))
      .map((entry) => entry.id),
  );
  const next: FeatureFlags = { ...before };
  const changed: FeatureFlagKey[] = [];
  const seen = new Set<string>();
  for (const raw of form.keys) {
    if (!isFeatureFlagKey(raw) || !allowed.has(raw) || seen.has(raw)) continue;
    seen.add(raw);
    const value = form.values[raw] === "on";
    next[raw] = value;
    if (before[raw] !== value) changed.push(raw);
  }
  if (seen.size === 0) {
    return { ok: false, error: MISSING_KEYS };
  }
  return { ok: true, section, next, changed };
}
