"use server";

import { requireRole } from "@/lib/auth";
import { notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { linkCreatorName } from "@/lib/creator-merge";
import { linkedLine } from "@/lib/creator-merge-rules";

/**
 * Admin → Creator names: link one typed Creator name to an account. Every file credited to that
 * name then lists the account instead (lib/creator-merge.ts). Admins only, checked on every call.
 */
export async function linkCreatorNameAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can link Creator names.");
  const userId = String(formData.get("user_id") ?? "").trim();
  if (!userId) return notice(false, "Pick the account first.");
  try {
    const result = await linkCreatorName({
      nameKey: String(formData.get("name_key") ?? ""),
      userId,
      actor: { id: user.id, email: user.email },
      via: "creator_names",
    });
    if (!result.ok) return notice(false, result.error);
    return notice(true, linkedLine(result.files, result.typedName, result.personName));
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}
