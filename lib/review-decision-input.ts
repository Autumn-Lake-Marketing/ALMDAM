import "server-only";

import { can, CAPABILITY_INFO, type Access } from "./access-grant-rules";
import { renameFile } from "./file-rename-rules";
import { canChangeCreators, CREATORS_REVIEWERS_ONLY, parseCreatorList, type CreatorDraft } from "./creator-rules";
import { CreatorError, resolveCreators } from "./creators";
import type { DecisionItem } from "./review-decisions";

/**
 * One file's part of a Review decision as the page sends it (PATCH /api/review/[id], and each item of
 * POST /api/review/decisions): labels, name, Creators, and the PHI tick, checked the same way for both.
 * Everything is checked before the decision, so a refused file changes nothing.
 */
export type RawDecisionItem = {
  facility_ids?: unknown;
  tags?: unknown;
  filename?: unknown;
  phi_checked?: unknown;
  creators?: unknown;
};

export type ReadDecisionItem =
  | { ok: true; item: DecisionItem; creators?: CreatorDraft[] }
  | { ok: false; status: number; error: string };

export function needsCapabilityMessage(label: string): string {
  return `That needs “${label}”. Ask an admin if you need it.`;
}

/**
 * `currentName` is the file's name now (null when the file does not exist); it is read only when a
 * name was sent. Changing facilities, tags, or the name needs Edit tags; changing Creators needs
 * `canChangeCreators`.
 */
export async function readDecisionItem(
  access: Access,
  id: string,
  raw: RawDecisionItem,
  currentName: () => Promise<string | null>,
): Promise<ReadDecisionItem> {
  const { facility_ids, tags, filename, phi_checked, creators } = raw;
  if ((facility_ids !== undefined || tags !== undefined || filename !== undefined) && !can(access, "edit_tags")) {
    return { ok: false, status: 403, error: needsCapabilityMessage(CAPABILITY_INFO.edit_tags.label) };
  }

  let newName: string | undefined;
  if (filename !== undefined) {
    const current = await currentName();
    if (current === null) return { ok: false, status: 404, error: "Not found" };
    const renamed = renameFile(filename, current);
    if (!renamed.ok) return { ok: false, status: 400, error: renamed.error };
    if (renamed.changed) newName = renamed.filename;
  }

  let creatorDrafts: CreatorDraft[] | undefined;
  if (creators !== undefined) {
    if (!canChangeCreators(access, id)) return { ok: false, status: 403, error: CREATORS_REVIEWERS_ONLY };
    const parsed = parseCreatorList(creators);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    try {
      creatorDrafts = await resolveCreators(parsed.creators);
    } catch (error) {
      if (error instanceof CreatorError) return { ok: false, status: 400, error: error.message };
      throw error;
    }
  }

  const facilityIds =
    facility_ids === undefined
      ? undefined
      : Array.isArray(facility_ids)
        ? facility_ids.map((value) => String(value).trim()).filter((value) => value && value !== "null")
        : [];
  const parsedTags = Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : undefined;
  return {
    ok: true,
    item: { id, facilityIds, tags: parsedTags, filename: newName, phiChecked: phi_checked === true },
    ...(creatorDrafts ? { creators: creatorDrafts } : {}),
  };
}
