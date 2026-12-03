"use server";

import { requireRole } from "@/lib/auth";
import { createPersonalKey, revokeConnection } from "@/lib/ai-connections";
import { getAiOverride, getAiRoleLimits } from "@/lib/ai-connector-settings";
import { logAiConnectionChange } from "@/lib/ai-audit";
import { grantableLevels, levelsToGrant, personLimit } from "@/lib/ai-levels";
import { parsePatExpiryDays, patExpiresAt } from "@/lib/ai-tokens";
import { db } from "@/lib/db";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { isUuid } from "@/lib/assets";
import { notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { applyConnectionSwitchForm } from "@/lib/ai-tool-switch-apply";
import { ToolSwitchesNotReady } from "@/lib/ai-tool-switches";

/** Most live personal keys one person may have. */
const MAX_ACTIVE_KEYS = 10;

export type KeyNotice = FormNotice & { token?: string; hint?: string };

/**
 * Makes a personal key for a script or an app that cannot sign in. The key is returned once, in
 * this response only; ALMDAM keeps its sha256. Levels are cut to what this person may grant.
 */
export async function createPersonalKeyAction(_prev: KeyNotice | null, formData: FormData): Promise<KeyNotice> {
  const user = await requireRole("guest");
  if (user instanceof Response) return notice(false, "Sign in required.");
  if (!aiConnectorEnabled(await getFeatureFlags())) return notice(false, "An admin has turned AI apps off right now, so new keys can’t be made.");
  const name = String(formData.get("name") ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) return notice(false, "Give the key a name, like “Weekly report script”.");
  const days = parsePatExpiryDays(formData.get("expires"));
  if (days === undefined) return notice(false, "Pick when the key stops working.");
  const [roleLimits, override] = await Promise.all([getAiRoleLimits(), getAiOverride(user.id)]);
  const grantable = grantableLevels(personLimit({ role: user.role, roleLimits, override, capabilities: user.capabilities }));
  const levels = levelsToGrant(formData.getAll("level").map(String), grantable);
  if (levels.length === 0) return notice(false, "Your account can’t make a personal key right now.");
  try {
    const { rows } = await db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.ai_connections
        where user_id = $1::uuid and kind = 'pat' and revoked_at is null
          and (token_expires_at is null or token_expires_at > now())`,
      [user.id],
    );
    if ((rows[0]?.n ?? 0) >= MAX_ACTIVE_KEYS) {
      return notice(false, `You already have ${MAX_ACTIVE_KEYS} keys. Disconnect one you no longer use first.`);
    }
    const created = await createPersonalKey({ userId: user.id, name, levels, expiresAt: patExpiresAt(days) });
    logAiConnectionChange({
      action: "ai.key_create",
      actor: { id: user.id, email: user.email },
      connection: { id: created.connectionId, name, levels },
    });
    return { ...notice(true, "Key created. Copy it now."), token: created.token, hint: created.hint };
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/** Disconnects one of your own apps or keys at once. */
export async function revokeMyConnectionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("guest");
  if (user instanceof Response) return notice(false, "Sign in required.");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return notice(false, "That connection was not found.");
  try {
    const revoked = await revokeConnection({ id, ownerId: user.id, byEmail: user.email });
    if (!revoked) return notice(false, "That app or key was not found, or it is already disconnected.");
    logAiConnectionChange({
      action: "ai.revoke",
      actor: { id: user.id, email: user.email },
      connection: { id: revoked.id, name: revoked.name, levels: revoked.levels },
    });
    return notice(true, "Disconnected");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/**
 * Turns tools off (or back on) for one of your own connections. Turning a tool on only removes
 * your own switch: never one an admin set, and never past the connection's level or your role.
 */
export async function saveMyToolSwitchesAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("guest");
  if (user instanceof Response) return notice(false, "Sign in required.");
  const id = String(formData.get("id") ?? "");
  if (!isUuid(id)) return notice(false, "That connection was not found.");
  try {
    const result = await applyConnectionSwitchForm({
      connectionId: id,
      shown: formData.getAll("shown").map(String),
      ticked: formData.getAll("on").map(String),
      person: { id: user.id, email: user.email, role: user.role },
      as: "owner",
    });
    if (!result.ok) return notice(false, result.error);
    return notice(true, result.changed === 0 ? "No changes" : "Saved. The app sees the change on its next call.");
  } catch (error) {
    if (error instanceof ToolSwitchesNotReady) return notice(false, error.message);
    return notice(false, friendlyDbMessage(error));
  }
}
