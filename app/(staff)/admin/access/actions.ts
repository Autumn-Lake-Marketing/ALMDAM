"use server";

import { requireRole } from "@/lib/auth";
import { notice, type FormNotice } from "@/lib/form-notice";
import { CAPABILITY_INFO, GRANT_STATE_WORD, ROLE_WORD, isCapability, type Capability } from "@/lib/access-grant-rules";
import { saveAccessGrants, saveRoleAndAccess } from "@/lib/access-grants";
import { setUserFacility } from "@/lib/user-admin";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { confirmCreatorMatch, dismissCreatorMatch, setDisplayName } from "@/lib/display-names";

/**
 * Admin → Access: what one person can do. The form posts one `cap` per capability it showed and
 * one `on` per ticked box; capabilities not shown keep their stored state. Admins only, checked
 * here on every call (the page is admin-only too).
 */
export async function saveAccessGrantsAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can change access.");
  const userId = String(formData.get("user_id") ?? "").trim();
  const shown = formData.getAll("cap").map(String).filter(isCapability);
  if (shown.length === 0) return notice(false, "Nothing to save.");
  const on = new Set(formData.getAll("on").map(String));
  const wanted: Partial<Record<Capability, boolean>> = {};
  for (const capability of shown) wanted[capability] = on.has(capability);
  try {
    const result = await saveAccessGrants({ targetUserId: userId, wanted, actor: { id: user.id, email: user.email } });
    if (!result.ok) return notice(false, result.error);
    if (result.changed.length === 0) return notice(true, "No changes.");
    const words = result.changed
      .map((change) => `${CAPABILITY_INFO[change.capability].label}: ${GRANT_STATE_WORD[change.to].toLowerCase()}`)
      .join("; ");
    return notice(true, `Saved. ${words}.`);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/**
 * Admin → Access → one person, after the confirmation (decisions of Oct 25, 2026, item 6): the new
 * role, the ticks on the page (`cap_on`; absent means the new role's defaults), the rights on the
 * "lose" list the admin unticked (`keep`), the rights on the "gain" list the admin unticked
 * (`decline`), and what the page showed the person can do now (`before`). The server works out the
 * result again from the database (saveRoleAndAccess); admins only, checked here on every call.
 */
export async function saveRoleAndAccessAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can change access.");
  const list = (name: string) => formData.getAll(name).map(String);
  const tickedShown = formData.get("ticked_shown") === "1";
  try {
    const result = await saveRoleAndAccess({
      targetUserId: String(formData.get("user_id") ?? "").trim(),
      role: String(formData.get("role") ?? ""),
      ticked: tickedShown ? list("cap_on") : null,
      keep: list("keep"),
      decline: list("decline"),
      expectedBefore: formData.get("before_shown") === "1" ? list("before") : null,
      actor: { id: user.id, email: user.email },
    });
    if (!result.ok) return notice(false, result.error);
    if (!result.roleChanged && result.changed.length === 0) return notice(true, "No changes.");
    const parts: string[] = [];
    if (result.roleChanged) parts.push(`Role: ${ROLE_WORD[result.fromRole]} → ${ROLE_WORD[result.toRole]}`);
    for (const change of result.changed) {
      parts.push(`${CAPABILITY_INFO[change.capability].label}: ${GRANT_STATE_WORD[change.to].toLowerCase()}`);
    }
    return notice(true, `Saved. ${parts.join("; ")}.`);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/** Admin → Access → one person: the Facility on their profile (decisions of Oct 25, 2026, item 3). Admins only. */
export async function saveProfileFacilityAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can change a person's facility.");
  try {
    const result = await setUserFacility({
      userId: String(formData.get("user_id") ?? "").trim(),
      facilityId: String(formData.get("facility_id") ?? "").trim() || null,
      actor: { id: user.id, email: user.email },
    });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/** Admin → Access → one person: their display name (Review page fixes, item 11). Admins only. */
export async function saveDisplayNameAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can change someone else's name.");
  try {
    const result = await setDisplayName({
      userId: String(formData.get("user_id") ?? "").trim(),
      name: formData.get("display_name"),
      actor: { id: user.id, email: user.email },
    });
    if (!result.ok) return notice(false, result.error);
    return notice(true, result.changed ? `Saved. They show as ${result.name}.` : "No changes.");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

/**
 * Admin → Access → one person: "Possible match: N files credited to …". Confirm links those Creator
 * rows to the person; Dismiss stops offering the match. Never automatic. Admins only.
 */
export async function creatorMatchAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can link Creator names.");
  const input = {
    userId: String(formData.get("user_id") ?? "").trim(),
    nameKey: String(formData.get("name_key") ?? ""),
    actor: { id: user.id, email: user.email },
  };
  try {
    if (formData.get("decision") === "confirm") {
      const result = await confirmCreatorMatch(input);
      if (!result.ok) return notice(false, result.error);
      return notice(true, `Linked. ${result.files} ${result.files === 1 ? "file now shows" : "files now show"} this person as Creator.`);
    }
    if (formData.get("decision") === "dismiss") {
      const result = await dismissCreatorMatch(input);
      if (!result.ok) return notice(false, result.error);
      return notice(true, "Dismissed. That name is not offered for this person again.");
    }
    return notice(false, "Choose Confirm or Dismiss.");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}
