"use client";

import { useActionState, useId, useState } from "react";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { DISPLAY_NAME_MAX } from "@/lib/display-name-rules";
import type { FormNotice } from "@/lib/form-notice";

type NameAction = (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;

/**
 * One person's display name (Review page fixes, item 11): the first-use form in the staff layout,
 * Account, and Admin → Access. The server checks who may save it and the name itself
 * (lib/display-name-rules.ts); a saved name refreshes the page.
 */
export function DisplayNameForm({
  action,
  initial,
  userId,
  ready = true,
  label = "Your name",
  submitLabel = "Save name",
  hint = "Shown in the header and on files you made, instead of your email.",
}: {
  action: NameAction;
  initial: string;
  /** Admin → Access: whose name. Left out, the signed-in person's own. */
  userId?: string;
  /** The display name column exists. */
  ready?: boolean;
  label?: string;
  submitLabel?: string;
  /** Null: no hint line (the first-use form says it above). */
  hint?: string | null;
}) {
  const [state, formAction] = useActionState(action, null);
  const [value, setValue] = useState(initial);
  const id = useId();
  const unchanged = value.trim() === initial.trim();
  return (
    <form action={formAction} className="space-y-2">
      {userId ? <input type="hidden" name="user_id" value={userId} /> : null}
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={id}
          name="display_name"
          type="text"
          required
          maxLength={DISPLAY_NAME_MAX}
          autoComplete="name"
          className="field min-w-[16rem] flex-1"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={!ready}
          placeholder="Jane Doe"
        />
        <SubmitButton idle={submitLabel} pending="Saving…" disabled={!ready || !value.trim() || unchanged} />
        <FormResult state={state} />
      </div>
      {!ready ? (
        <p className="field-hint">Display names arrive with 20261026120000_review_page_fixes.sql.</p>
      ) : hint ? (
        <p className="field-hint">{hint}</p>
      ) : null}
    </form>
  );
}
