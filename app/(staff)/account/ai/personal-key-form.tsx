"use client";

import { useActionState } from "react";
import { CopyButton } from "@/app/components/ai/CopyButton";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { createPersonalKeyAction, type KeyNotice } from "./actions";

export function PersonalKeyForm({
  levels,
  expiryChoices,
}: {
  levels: { id: string; label: string; description: string; enabled: boolean; note: string | null }[];
  expiryChoices: { value: string; label: string }[];
}) {
  const [state, formAction] = useActionState<KeyNotice | null, FormData>(createPersonalKeyAction, null);
  return (
    <div className="space-y-4">
      {state?.ok && state.token ? (
        <div className="alert alert-success space-y-2" role="status">
          <p className="font-medium">Copy this key now. You won’t see it again.</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              readOnly
              value={state.token}
              aria-label="Your new personal key"
              className="field min-w-0 flex-1 font-mono text-xs"
              onFocus={(event) => event.currentTarget.select()}
            />
            <CopyButton text={state.token} label="Copy key" />
          </div>
          <p className="text-xs">
            Anyone with this key can use ALMDAM as you, up to what you chose. Keep it like a password. To stop it, select
            Disconnect next to it under Your connections.
          </p>
        </div>
      ) : null}
      <form action={formAction} className="space-y-3">
        <label className="block text-sm">
          <span className="mb-1 block text-ink-muted">Name (so you know which is which)</span>
          <input name="name" required maxLength={60} placeholder="Weekly report script" className="field w-full" />
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm text-ink-muted">What may it do?</legend>
          {levels.map((level) => (
            <label key={level.id} className={`flex items-start gap-3 text-sm ${level.enabled ? "" : "opacity-60"}`}>
              {level.id === "read" ? <input type="hidden" name="level" value="read" /> : null}
              <input
                type="checkbox"
                name={level.id === "read" ? undefined : "level"}
                value={level.id}
                className="mt-0.5"
                defaultChecked={level.id === "read"}
                disabled={level.id === "read" || !level.enabled}
              />
              <span>
                <span className="font-medium text-ink">{level.label}</span>
                {level.note ? <span className="badge ml-2">{level.note}</span> : null}
                <span className="block text-ink-muted">{level.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="block text-sm">
          <span className="mb-1 block text-ink-muted">Stops working</span>
          <select name="expires" defaultValue="90" className="field w-full sm:w-auto">
            {expiryChoices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton idle="Create key" pending="Creating…" className="btn btn-primary btn-sm" />
          <FormResult state={state} />
        </div>
      </form>
    </div>
  );
}
