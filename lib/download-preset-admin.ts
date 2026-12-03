import "server-only";

import { buildAuditSummary, logAudit } from "./audit";
import type { PresetWrite } from "./download-presets";
import { insertDownloadPreset, moveDownloadPreset, setDownloadPresetActive, updateDownloadPreset } from "./download-presets-db";

/**
 * Admin changes to the shared download sizes, with their Activity rows. Settings → Library
 * (app/(staff)/settings/preset-actions.ts) and the AI admin tools both call these, so the checks,
 * the "short name already used" message, and the Activity rows match. Callers check the admin
 * role and `download_presets_admin_enabled` first, and parse input with `parsePresetInput`.
 */

export type PresetActor = { id: string | null; email: string };

export type PresetResult = { ok: true } | { ok: false; error: string; notFound?: boolean };

export const PRESET_SLUG_TAKEN = "That short name is already used.";
export const PRESET_NOT_FOUND = "That size was not found.";

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code: string }).code === "23505";
}

export async function createPresetWithAudit(value: PresetWrite, actor: PresetActor): Promise<PresetResult> {
  try {
    await insertDownloadPreset(value);
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, error: PRESET_SLUG_TAKEN };
    throw err;
  }
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "preset.create",
    entityType: "preset",
    entityId: value.slug,
    after: { slug: value.slug, format: value.format },
    summary: buildAuditSummary({ action: "preset.create", actorEmail: actor.email, detail: value.slug }),
  });
  return { ok: true };
}

export async function updatePresetWithAudit(id: string, value: PresetWrite, actor: PresetActor): Promise<PresetResult> {
  try {
    const updated = await updateDownloadPreset(id, value);
    if (!updated) return { ok: false, error: PRESET_NOT_FOUND, notFound: true };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, error: PRESET_SLUG_TAKEN };
    throw err;
  }
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "preset.edit",
    entityType: "preset",
    entityId: id,
    after: { slug: value.slug, format: value.format, active: value.active },
    summary: buildAuditSummary({ action: "preset.edit", actorEmail: actor.email, detail: value.slug }),
  });
  return { ok: true };
}

export async function setPresetActiveWithAudit(id: string, active: boolean, actor: PresetActor): Promise<PresetResult> {
  const updated = await setDownloadPresetActive(id, active);
  if (!updated) return { ok: false, error: PRESET_NOT_FOUND, notFound: true };
  const action = active ? "preset.edit" : "preset.deactivate";
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action,
    entityType: "preset",
    entityId: id,
    after: { active },
    summary: buildAuditSummary({ action, actorEmail: actor.email }),
  });
  return { ok: true };
}

export async function movePresetWithAudit(id: string, direction: "up" | "down", actor: PresetActor): Promise<PresetResult> {
  const moved = await moveDownloadPreset(id, direction);
  if (!moved) return { ok: false, error: `That size is already at the ${direction === "up" ? "top" : "bottom"}.` };
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "preset.reorder",
    entityType: "preset",
    entityId: id,
    after: { direction },
    summary: buildAuditSummary({ action: "preset.reorder", actorEmail: actor.email, detail: direction }),
  });
  return { ok: true };
}
