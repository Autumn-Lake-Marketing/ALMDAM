"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { updateUser } from "./actions";
import type { AppRole } from "@/lib/auth-rules";
import { ROLE_WORD } from "@/lib/access-grant-rules";

export function UserRoleForm({
  id,
  email,
  role,
  active,
  saved,
  lastSignIn,
  changes = 0,
}: {
  id: string;
  email: string;
  role: AppRole;
  active: boolean;
  saved: boolean;
  lastSignIn: string;
  /** Access grants that change what the role gives (Admin → Access). */
  changes?: number;
}) {
  const [nextActive, setNextActive] = useState(active ? "true" : "false");
  const [state, formAction] = useActionState(updateUser, null);
  const dirty = nextActive !== (active ? "true" : "false");

  return (
    <form action={formAction} className="grid grid-cols-2 items-center gap-3 md:grid-cols-[minmax(0,1fr)_9rem_8rem_9rem_auto]">
      <input type="hidden" name="id" value={id} />
      <span className="col-span-2 flex min-w-0 items-center gap-2 text-sm font-medium text-ink md:col-span-1">
        <span className="truncate">{email}</span>
        {active ? null : <span className="badge">Inactive</span>}
      </span>
      {/* Roles change on Admin → Access, which confirms what the person loses and gains first. */}
      <span className="flex items-center gap-2 text-sm">
        <span className="font-medium text-ink">{ROLE_WORD[role]}</span>
        <Link href={`/admin/access/${id}`} className="link text-xs" aria-label={`Change role for ${email}`}>
          Change
        </Link>
      </span>
      <label className="text-sm">
        <span className="sr-only">Status for {email}</span>
        <select
          name="active"
          value={nextActive}
          onChange={(event) => setNextActive(event.target.value)}
          className="field w-full"
        >
          <option value="true">Active</option>
          <option value="false">Inactive</option>
        </select>
      </label>
      <span className="text-xs text-ink-muted">
        <span className="md:sr-only">Last sign-in: </span>
        {lastSignIn}
      </span>
      <span className="flex flex-wrap items-center gap-2 justify-self-start md:justify-self-end">
        {saved ? <span className="text-xs font-medium text-success">Saved</span> : null}
        <Link href={`/admin/access/${id}`} className="link text-xs" aria-label={`Access for ${email}`}>
          {changes > 0 ? `Access (${changes} changed)` : "Access"}
        </Link>
        <FormResult state={state} />
        <SubmitButton idle="Save changes" pending="Saving…" className="btn btn-secondary btn-sm" disabled={!dirty} />
      </span>
    </form>
  );
}
