"use server";

import { redirect } from "next/navigation";
import { requireSetPasswordSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { validatePassword } from "@/lib/auth-rules";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function updatePassword(formData: FormData) {
  const user = await requireSetPasswordSession();
  if (user instanceof Response) return;

  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const check = validatePassword(password, confirm);
  if (!check.ok) redirect(`/account/password?error=${check.reason}`);

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) redirect("/account/password?error=save");
  logAudit({
    actorUserId: user.id,
    actorEmail: user.email,
    action: "user.password_change",
    entityType: "user",
    entityId: user.id,
    summary: "Changed password",
  });
  // The recovery link only needed a session to allow this change. End it fully.
  await supabase.auth.signOut();
  redirect("/login?password=updated");
}
