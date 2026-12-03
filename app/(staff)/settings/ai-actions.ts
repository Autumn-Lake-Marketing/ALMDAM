"use server";

import { buildAuditSummary, logAudit } from "@/lib/audit";
import { runAiBackfill } from "@/lib/ai-backfill";
import { testGatewayEmbed } from "@/lib/ai-gateway";
import { isAiSettingKey, isModelId, type AiSettingKey } from "@/lib/ai-settings";
import { getAiSettings } from "@/lib/ai-settings-store";
import { saveAiSettingsWithAudit } from "@/lib/settings-apply";
import { requireRole } from "@/lib/auth";
import { isFormNotice, notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage, isMissingRelation } from "@/lib/pg-errors";
import { batchMessage, connectionMessage, plainGatewayReason } from "@/lib/settings-feedback";

async function admin() {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Sign in required.");
  return user;
}

export async function saveAiSettings(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const submitted = [...new Set(formData.getAll("ai_setting_keys").map((value) => String(value)))].filter(isAiSettingKey);
  if (submitted.length === 0) return notice(true, "Saved");

  const values: Partial<Record<AiSettingKey, string | boolean>> = {};
  for (const key of submitted) {
    if (key === "ai_require_zdr" || key === "ai_skip_core_variants") {
      values[key] = formData.get(key) === "on";
      continue;
    }
    const raw = String(formData.get(key) ?? "").trim();
    if (!isModelId(raw)) return notice(false, "Model ids look like provider/model.");
    values[key] = raw;
  }

  try {
    await saveAiSettingsWithAudit(values, user);
  } catch (error) {
    if (isMissingRelation(error)) return notice(false, "AI settings are not in the database yet. Apply the migration.");
    return notice(false, friendlyDbMessage(error));
  }
  return notice(true, "Saved");
}

export async function testAiConnection(prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  void prev;
  void formData;
  const user = await admin();
  if (isFormNotice(user)) return user;
  const started = Date.now();
  let result;
  let modelId = "";
  try {
    const settings = await getAiSettings();
    modelId = settings.embeddingModel;
    result = await testGatewayEmbed({ model: settings.embeddingModel, requireZdr: settings.requireZdr });
  } catch (error) {
    return notice(false, `Couldn't connect: ${friendlyDbMessage(error)}`);
  }
  logAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    action: "ai.test_connection",
    entityType: "setting",
    entityId: "ai",
    after: { ok: result.ok, code: result.ok ? null : result.code },
    summary: buildAuditSummary({
      action: "ai.test_connection",
      actorEmail: user.email,
      detail: result.ok ? "ok" : result.code,
    }),
  });
  return notice(
    result.ok,
    connectionMessage({
      ok: result.ok,
      modelId,
      elapsedMs: Date.now() - started,
      code: result.ok ? null : result.code,
    }),
  );
}

export async function runNextAiBatch(prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  void prev;
  void formData;
  const user = await admin();
  if (isFormNotice(user)) return user;
  let result;
  try {
    result = await runAiBackfill({ trigger: "admin", email: user.email, kind: "backfill" });
  } catch (error) {
    if (isMissingRelation(error)) return notice(false, "Apply the AI migration before running a backfill.");
    return notice(false, friendlyDbMessage(error));
  }
  if (!result.ok && !result.busy) return notice(false, "The backfill could not start.");
  if (result.busy) return notice(false, "A batch is already running.");
  logAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    action: "ai.backfill",
    entityType: "setting",
    entityId: "ai",
    after: {
      analyzed: result.analyzed,
      embedded: result.embedded,
      error_code: result.errorCode,
    },
    summary: buildAuditSummary({
      action: "ai.backfill",
      actorEmail: user.email,
      count: result.analyzed,
    }),
  });
  if (result.errorCode && result.analyzed === 0 && result.failed === 0) {
    return notice(false, `Couldn't finish: ${plainGatewayReason(result.errorCode)}`);
  }
  const message = batchMessage({
    analyzed: result.analyzed,
    remaining: result.remainingAnalyses,
    failed: result.failed,
  });
  return notice(result.failed === 0 && !result.errorCode, message);
}
