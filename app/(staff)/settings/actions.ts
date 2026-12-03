"use server";

import { requireRole } from "@/lib/auth";
import { isFormNotice, notice, type FormNotice } from "@/lib/form-notice";
import { getFeatureFlags, isMissingAppSettings } from "@/lib/feature-flags";
import { pickSubmittedFlags } from "@/lib/settings-save";
import { saveExpiryBypassRoleWithAudit, saveFlagChangesWithAudit } from "@/lib/settings-apply";
import { isAppRole, normalizeAuthEmail } from "@/lib/auth-rules";
import {
  addAllowedDomain,
  changeUserAccess,
  createInvite,
  removeAllowedDomain,
  removeInvite as deleteInviteAsAdmin,
} from "@/lib/user-admin";
import { friendlyDbMessage } from "@/lib/pg-errors";

async function admin() {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Sign in required.");
  return user;
}

export async function updateUser(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const signedIn = await admin();
  if (isFormNotice(signedIn)) return signedIn;
  const id = String(formData.get("id") ?? "").trim();
  const roleRaw = String(formData.get("role") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!isAppRole(roleRaw)) return notice(false, "Pick a role.");
  try {
    const result = await changeUserAccess({ id, role: roleRaw, active, actor: signedIn });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (err) {
    return notice(false, friendlyDbMessage(err));
  }
}

export async function addDomain(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  try {
    const result = await addAllowedDomain({ domain: String(formData.get("domain") ?? ""), actor });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

export async function removeDomain(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  try {
    const result = await removeAllowedDomain({ domain: String(formData.get("domain") ?? ""), actor });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

export async function addInvite(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  const email = String(formData.get("email") ?? "");
  const roleRaw = String(formData.get("role") ?? "");
  if (!normalizeAuthEmail(email)) return notice(false, "Enter an email address.");
  if (!isAppRole(roleRaw)) return notice(false, "Pick a role.");
  try {
    const result = await createInvite({ email, role: roleRaw, actor });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

export async function removeInvite(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  try {
    const result = await deleteInviteAsAdmin({ email: String(formData.get("email") ?? ""), actor });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

export async function updateFeatureFlags(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const sectionRaw = String(formData.get("_section") ?? "");
  const user = await admin();
  if (isFormNotice(user)) return user;
  const before = await getFeatureFlags();
  const keys = formData.has("_keys") ? formData.getAll("_keys").map((value) => String(value)) : null;
  const values: Record<string, string | null> = {};
  for (const key of keys ?? []) {
    const raw = formData.get(key);
    values[key] = raw == null ? null : String(raw);
  }
  const picked = pickSubmittedFlags({ section: sectionRaw || null, keys, values }, before);
  if (!picked.ok) return notice(false, picked.error);
  try {
    await saveFlagChangesWithAudit({ before, next: picked.next, changed: picked.changed, actor: user });
  } catch (error) {
    if (isMissingAppSettings(error)) {
      return notice(false, "Feature toggles are not in the database yet. Apply the app_settings migration.");
    }
    return notice(false, friendlyDbMessage(error));
  }
  if (formData.has("asset_expiry_bypass_role")) {
    const bypassRaw = String(formData.get("asset_expiry_bypass_role") ?? "");
    if (isAppRole(bypassRaw)) {
      try {
        await saveExpiryBypassRoleWithAudit(bypassRaw, user);
      } catch (error) {
        return notice(false, friendlyDbMessage(error));
      }
    }
  }
  return notice(true, "Saved");
}
