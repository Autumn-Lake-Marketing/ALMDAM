import "server-only";

import { settingChangeSummary } from "./activity-labels";
import { AI_LEVEL_LABEL, aiRoleLimitKey, type AiLevelLimit } from "./ai-levels";
import { getAiSettings, saveAiSettingValues } from "./ai-settings-store";
import { type AiSettingKey } from "./ai-settings";
import { saveAiOverride, saveAiRoleLimit } from "./ai-connector-settings";
import { getExpiryBypassRole, saveExpiryBypassRole } from "./asset-expiry";
import { buildAuditSummary, logAudit } from "./audit";
import type { AppRole } from "./auth-rules";
import { saveFeatureFlagChanges, type FeatureFlagKey, type FeatureFlags } from "./feature-flags";
import { settingById } from "./settings-registry";

/**
 * Saving settings and writing their Activity rows: the one path behind the Settings forms and
 * the AI connector's update_setting, set_ai_role_limit, and set_person_ai_limit. Callers check
 * the admin role and what may change (lib/settings-save.ts, lib/mcp-admin-rules.ts) first.
 */

export type SettingsActor = { id: string; email: string };

/** Feature toggles: writes only `changed`, then one "Changed setting" row per key. */
export async function saveFlagChangesWithAudit(input: {
  before: FeatureFlags;
  next: FeatureFlags;
  changed: readonly FeatureFlagKey[];
  actor: SettingsActor;
}): Promise<void> {
  const changes: Partial<FeatureFlags> = {};
  for (const key of input.changed) changes[key] = input.next[key];
  await saveFeatureFlagChanges(changes, input.actor.email);
  if (input.changed.length === 0) return;
  logAudit(
    input.changed.map((key) => ({
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      action: "setting.feature_toggle" as const,
      entityType: "setting" as const,
      entityId: key,
      before: { value: input.before[key] },
      after: { value: input.next[key] },
      summary: settingChangeSummary(
        settingById(key)?.label ?? "Setting",
        input.before[key] ? "on" : "off",
        input.next[key] ? "on" : "off",
      ),
    })),
  );
}

function roleWord(role: string): string {
  return role ? role[0].toUpperCase() + role.slice(1) : role;
}

/** "Who can still download and share expired assets". Returns the previous role. */
export async function saveExpiryBypassRoleWithAudit(next: AppRole, actor: SettingsActor): Promise<AppRole> {
  const previous = await getExpiryBypassRole();
  if (next === previous) return previous;
  await saveExpiryBypassRole(next, actor.email);
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "setting.feature_toggle",
    entityType: "setting",
    entityId: "asset_expiry_bypass_role",
    before: { value: previous },
    after: { value: next },
    summary: settingChangeSummary(
      settingById("asset_expiry_bypass_role")?.label ?? "Who can still use expired files",
      roleWord(previous),
      roleWord(next),
    ),
  });
  return previous;
}

/** AI model and ZDR settings (Settings → AI & smart search). Returns the keys that changed. */
export async function saveAiSettingsWithAudit(
  values: Partial<Record<AiSettingKey, string | boolean>>,
  actor: SettingsActor,
): Promise<AiSettingKey[]> {
  const submitted = Object.keys(values) as AiSettingKey[];
  if (submitted.length === 0) return [];
  const before = await getAiSettings();
  await saveAiSettingValues(values, actor.email);
  // getAiSettings is cached for the request; compare against what was saved instead.
  const after = {
    requireZdr: typeof values.ai_require_zdr === "boolean" ? values.ai_require_zdr : before.requireZdr,
    skipCoreVariants: typeof values.ai_skip_core_variants === "boolean" ? values.ai_skip_core_variants : before.skipCoreVariants,
    visionModel: typeof values.ai_vision_model === "string" ? values.ai_vision_model : before.visionModel,
    embeddingModel: typeof values.ai_embedding_model === "string" ? values.ai_embedding_model : before.embeddingModel,
  };
  const changed = submitted.filter((key) => {
    if (key === "ai_require_zdr") return before.requireZdr !== after.requireZdr;
    if (key === "ai_skip_core_variants") return before.skipCoreVariants !== after.skipCoreVariants;
    if (key === "ai_vision_model") return before.visionModel !== after.visionModel;
    return before.embeddingModel !== after.embeddingModel;
  });
  if (changed.length > 0) {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "ai.settings",
      entityType: "setting",
      entityId: "ai",
      after: { keys: changed, ai_vision_model: after.visionModel, ai_embedding_model: after.embeddingModel },
      summary: buildAuditSummary({ action: "ai.settings", actorEmail: actor.email, detail: changed.join(", ") }),
    });
  }
  return changed;
}

export const ROLE_PLURAL: Record<Exclude<AppRole, "guest">, string> = {
  viewer: "Viewers",
  contributor: "Contributors",
  approver: "Approvers",
  admin: "Admins",
};

/** The most an AI app may do for each role. Only the given changes are written. */
export async function saveAiRoleLimitsWithAudit(
  changes: readonly { role: Exclude<AppRole, "guest">; from: AiLevelLimit; to: AiLevelLimit }[],
  actor: SettingsActor,
): Promise<void> {
  if (changes.length === 0) return;
  for (const change of changes) await saveAiRoleLimit(change.role, change.to, actor.email);
  logAudit(
    changes.map((change) => ({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "setting.ai_limit",
      entityType: "setting" as const,
      entityId: aiRoleLimitKey(change.role),
      before: { value: change.from },
      after: { value: change.to },
      summary: settingChangeSummary(
        `Most an AI app may do for ${ROLE_PLURAL[change.role]}`,
        AI_LEVEL_LABEL[change.from],
        AI_LEVEL_LABEL[change.to],
      ),
    })),
  );
}

/** One person's AI limit; null follows their role again. Returns the previous value. */
export async function saveAiOverrideWithAudit(input: {
  person: { id: string; email: string };
  next: AiLevelLimit | null;
  actor: SettingsActor;
}): Promise<AiLevelLimit | null> {
  const previous = await saveAiOverride(input.person.id, input.next, input.actor.email);
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "setting.ai_limit",
    entityType: "user",
    entityId: input.person.id,
    before: { value: previous },
    after: { value: input.next },
    summary: settingChangeSummary(
      `Most an AI app may do for ${input.person.email}`,
      previous ? AI_LEVEL_LABEL[previous] : "Same as role",
      input.next ? AI_LEVEL_LABEL[input.next] : "Same as role",
    ),
  });
  return previous;
}
