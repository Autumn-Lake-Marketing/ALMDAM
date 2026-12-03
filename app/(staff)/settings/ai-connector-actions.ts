"use server";

import { findAppUserByEmail, requireRole } from "@/lib/auth";
import { normalizeAuthEmail } from "@/lib/auth-rules";
import { getConnection, revokeAllLiveConnections, revokeConnection } from "@/lib/ai-connections";
import { getAiRoleLimits } from "@/lib/ai-connector-settings";
import { logAiConnectionChange, logAiDisconnectEveryone } from "@/lib/ai-audit";
import { AI_LIMIT_ROLES, isAiLevelLimit, limitChoicesForRole, type AiLevelLimit } from "@/lib/ai-levels";
import { isUuid } from "@/lib/assets";
import { isFormNotice, notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { ROLE_PLURAL, saveAiOverrideWithAudit, saveAiRoleLimitsWithAudit } from "@/lib/settings-apply";
import { applyConnectionSwitchForm, applyRoleSwitchForm } from "@/lib/ai-tool-switch-apply";
import { ToolSwitchesNotReady } from "@/lib/ai-tool-switches";

async function admin() {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Sign in required.");
  return user;
}

/** The most an AI app may do for each role. Only changed roles are written. */
export async function saveAiRoleLimitsAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  let before: Awaited<ReturnType<typeof getAiRoleLimits>>;
  try {
    before = await getAiRoleLimits();
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
  const changes: { role: (typeof AI_LIMIT_ROLES)[number]; from: AiLevelLimit; to: AiLevelLimit }[] = [];
  for (const role of AI_LIMIT_ROLES) {
    const raw = formData.get(`limit_${role}`);
    if (raw == null) continue;
    const value = String(raw);
    if (!isAiLevelLimit(value) || !limitChoicesForRole(role).includes(value)) {
      return notice(false, `That limit is not available for ${ROLE_PLURAL[role]}.`);
    }
    if (value !== before[role]) changes.push({ role, from: before[role], to: value });
  }
  if (changes.length === 0) return notice(true, "No changes");
  try {
    await saveAiRoleLimitsWithAudit(changes, user);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
  return notice(true, "Saved");
}

/** One person's limit. "role" clears it so they follow their role again. */
export async function saveAiOverrideAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const email = normalizeAuthEmail(String(formData.get("email") ?? ""));
  if (!email) return notice(false, "Enter the person’s email.");
  const raw = String(formData.get("max_level") ?? "");
  const next: AiLevelLimit | null = raw === "role" ? null : isAiLevelLimit(raw) ? raw : null;
  if (raw !== "role" && !next) return notice(false, "Pick a limit.");
  try {
    const person = await findAppUserByEmail(email);
    if (!person) return notice(false, "No ALMDAM account has that email. They need to sign in once first.");
    if (person.role === "guest" && next && next !== "none") {
      return notice(false, "Guests can never connect an AI app.");
    }
    await saveAiOverrideWithAudit({ person: { id: person.id, email }, next, actor: user });
    return notice(true, next ? "Saved" : "Now follows their role");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/** Disconnect anyone's AI app or key. */
export async function adminRevokeConnectionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return notice(false, "That connection was not found.");
  try {
    const owner = await getConnection(id);
    const revoked = await revokeConnection({ id, ownerId: null, byEmail: user.email });
    if (!revoked) return notice(false, "That connection was not found, or it is already disconnected.");
    logAiConnectionChange({
      action: "ai.revoke",
      actor: { id: user.id, email: user.email },
      connection: { id: revoked.id, name: revoked.name, levels: revoked.levels },
      ownerEmail: owner?.email ?? null,
    });
    return notice(true, "Disconnected");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/**
 * Disconnect everyone: every live AI connection and personal key, for every person (this admin's
 * own included), is revoked at once. Permanent: apps have to connect again and keys have to be made
 * again. The form must also send confirm=disconnect-everyone (the dialog sends it), so a stray post
 * does nothing. One Activity row records the counts.
 */
export async function disconnectEveryoneAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  if (String(formData.get("confirm") ?? "") !== "disconnect-everyone") {
    return notice(false, "Confirm in the dialog to disconnect everyone.");
  }
  try {
    const result = await revokeAllLiveConnections(user.email);
    const total = result.apps + result.keys;
    if (total === 0) return notice(true, "Nothing was connected");
    logAiDisconnectEveryone({ actor: { id: user.id, email: user.email }, ...result });
    const parts = [
      result.apps > 0 ? `${result.apps} ${result.apps === 1 ? "app" : "apps"}` : "",
      result.keys > 0 ? `${result.keys} personal ${result.keys === 1 ? "key" : "keys"}` : "",
    ].filter(Boolean);
    return notice(true, `Disconnected ${parts.join(" and ")}`);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/** Turns AI tools off or back on for everyone with one role. */
export async function saveRoleToolSwitchesAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  try {
    const result = await applyRoleSwitchForm({
      role: String(formData.get("role") ?? ""),
      shown: formData.getAll("shown").map(String),
      ticked: formData.getAll("on").map(String),
      person: { id: user.id, email: user.email, role: user.role },
    });
    if (!result.ok) return notice(false, result.error);
    return notice(true, result.changed === 0 ? "No changes" : "Saved. AI apps see the change on their next call.");
  } catch (error) {
    if (error instanceof ToolSwitchesNotReady) return notice(false, error.message);
    return notice(false, friendlyDbMessage(error));
  }
}

/**
 * Turns AI tools off or back on for anyone's connection. Turning one off on someone else's
 * connection locks it, so the owner cannot turn it back on.
 */
export async function adminSaveConnectionToolSwitchesAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return notice(false, "That connection was not found.");
  try {
    const result = await applyConnectionSwitchForm({
      connectionId: id,
      shown: formData.getAll("shown").map(String),
      ticked: formData.getAll("on").map(String),
      person: { id: user.id, email: user.email, role: user.role },
      as: "admin",
    });
    if (!result.ok) return notice(false, result.error);
    return notice(true, result.changed === 0 ? "No changes" : "Saved. The app sees the change on its next call.");
  } catch (error) {
    if (error instanceof ToolSwitchesNotReady) return notice(false, error.message);
    return notice(false, friendlyDbMessage(error));
  }
}
