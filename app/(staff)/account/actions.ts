"use server";

import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { isPreferenceKey, preferencesForRole } from "@/lib/notification-rules";
import { friendlyDbMessage, isMissingRelation } from "@/lib/pg-errors";
import { notice, type FormNotice } from "@/lib/form-notice";
import { setDisplayName } from "@/lib/display-names";

export async function saveNotificationPreferences(formData: FormData) {
  const user = await requireRole("guest");
  if (user instanceof Response) redirect("/login?next=/account");
  const allowed = new Set(preferencesForRole(user).map((item) => item.key));
  try {
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("pref_")) continue;
      const kind = key.slice("pref_".length);
      if (!isPreferenceKey(kind) || !allowed.has(kind)) continue;
      const on = value === "on";
      await db().query(
        `insert into asset_library.notification_preferences
           (user_id, user_email, kind, in_app, email, updated_at)
         values ($1, $2, $3, $4, false, now())
         on conflict (user_id, kind) do update
           set in_app = excluded.in_app,
               user_email = excluded.user_email,
               updated_at = now()`,
        [user.id, user.email, kind, on],
      );
    }
    for (const item of preferencesForRole(user)) {
      if (formData.get(`pref_${item.key}`) === "on") continue;
      await db().query(
        `insert into asset_library.notification_preferences
           (user_id, user_email, kind, in_app, email, updated_at)
         values ($1, $2, $3, false, false, now())
         on conflict (user_id, kind) do update
           set in_app = false,
               user_email = excluded.user_email,
               updated_at = now()`,
        [user.id, user.email, item.key],
      );
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    redirect("/account?error=notifications");
  }
  logAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    action: "user.notifications",
    entityType: "user",
    entityId: user.id,
    summary: "Updated notification preferences",
  });
  redirect("/account?saved=notifications");
}

/**
 * The signed-in person's own display name (Review page fixes, item 11): the first-use form in the
 * staff layout and Account. Anyone signed in and active, for themselves only.
 */
export async function saveOwnDisplayNameAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("guest");
  if (user instanceof Response) return notice(false, "Sign in again to save your name.");
  try {
    const result = await setDisplayName({ userId: user.id, name: formData.get("display_name"), actor: { id: user.id, email: user.email } });
    if (!result.ok) return notice(false, result.error);
    return notice(true, result.changed ? `Saved. You show as ${result.name}.` : "No changes.");
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}
