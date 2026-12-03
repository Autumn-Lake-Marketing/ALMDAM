"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Unplug } from "lucide-react";
import { confirmBeforeSubmit } from "@/app/components/ui/ConfirmDialog";
import { FormResult } from "@/app/components/ui/SubmitButton";
import type { FormNotice } from "@/lib/form-notice";

function DisconnectEveryoneButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="btn btn-danger btn-sm" disabled={disabled || pending} aria-busy={pending}>
      {pending ? <span className="btn-spinner" aria-hidden /> : <Unplug aria-hidden />}
      {pending ? "Disconnecting…" : "Disconnect everyone"}
    </button>
  );
}

/**
 * Settings → Integrations → AI apps: "Disconnect everyone", beside the AI apps switch. It asks
 * first with ALMDAM's own confirm box (what happens, and that it can't be undone); only the
 * confirmed submit posts `confirm=disconnect-everyone` to the admin-only server action, which
 * revokes every live connection and personal key at once. Turning the switch off only pauses
 * apps; this is the permanent one.
 */
export function DisconnectEveryone({
  action,
  apps,
  keys,
}: {
  action: (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;
  /** Live connected apps and personal keys right now, for the confirm box's wording. */
  apps: number;
  keys: number;
}) {
  const [state, formAction] = useActionState(action, null);
  const total = apps + keys;
  const what = [
    apps > 0 ? `${apps} connected ${apps === 1 ? "app" : "apps"}` : "",
    keys > 0 ? `${keys} personal ${keys === 1 ? "key" : "keys"}` : "",
  ]
    .filter(Boolean)
    .join(" and ");

  return (
    <form
      action={formAction}
      className="flex flex-wrap items-center justify-between gap-3"
      onSubmit={(event) =>
        confirmBeforeSubmit(event, {
          title: "Disconnect every AI app?",
          body: `This disconnects ${what || "every AI app and personal key"}, for everyone, your own included. They stop working at once, and it can’t be undone: people connect their apps again, and make new personal keys, when they need them. To stop AI apps for a while instead, turn the AI apps switch off.`,
          confirmLabel: "Disconnect everyone",
          tone: "danger",
        })
      }
    >
      <input type="hidden" name="confirm" value="disconnect-everyone" />
      <p className="field-hint max-w-prose">
        Turning AI apps off only pauses them: apps keep their sign-in and carry on when you turn AI apps back on.
        Disconnect everyone is permanent: every app has to connect again and every personal key has to be made again.
      </p>
      <DisconnectEveryoneButton disabled={total === 0} />
      <FormResult state={state} />
    </form>
  );
}
