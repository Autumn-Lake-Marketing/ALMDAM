"use client";

import { useActionState } from "react";
import { confirmBeforeSubmit } from "@/app/components/ui/ConfirmDialog";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { disconnectConfirm } from "@/lib/ai-apps-page-rules";
import type { FormNotice } from "@/lib/form-notice";

/**
 * One Disconnect button for an AI app or personal key. It asks first with ALMDAM's own confirm
 * box, then posts the connection id to the given server action (which runs its own checks:
 * the owner's action only reaches the person's own connections, the admin's needs Admin).
 */
export function DisconnectForm({
  action,
  id,
  name,
  kind,
  owner,
  className = "flex flex-col items-end gap-1",
}: {
  action: (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;
  id: string;
  name: string;
  kind: "oauth" | "pat";
  /** Set when an admin disconnects someone else's app, so the box says whose it is. */
  owner?: string | null;
  className?: string;
}) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form
      action={formAction}
      className={className}
      onSubmit={(event) => confirmBeforeSubmit(event, disconnectConfirm({ name, kind, owner }))}
    >
      <input type="hidden" name="id" value={id} />
      <SubmitButton idle="Disconnect" pending="Disconnecting…" className="btn btn-danger btn-sm" ariaLabel={`Disconnect ${name}`} />
      <FormResult state={state} />
    </form>
  );
}
