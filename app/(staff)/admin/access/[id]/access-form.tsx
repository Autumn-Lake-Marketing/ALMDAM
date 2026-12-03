"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import {
  CAPABILITIES,
  CAPABILITY_INFO,
  ROLE_DEFAULT_REVOKES_ALLOWED,
  ROLE_WORD,
  canHave,
  effectiveCapabilities,
  planAccessChange,
  roleHasByDefault,
  roleOnlyRightsChange,
  type Capability,
  type GrantState,
} from "@/lib/access-grant-rules";
import type { AppRole } from "@/lib/auth-rules";
import { creatorMatchAction, saveProfileFacilityAction, saveRoleAndAccessAction } from "../actions";
import { confirmBeforeSubmit } from "@/app/components/ui/ConfirmDialog";

function rowsFrom(states: Record<Capability, GrantState>): { capability: Capability; effect: GrantState }[] {
  return CAPABILITIES.map((capability) => ({ capability, effect: states[capability] }));
}

/**
 * Admin → Access → one person: their role, and one tick per capability against that role's default.
 * Saving opens a confirmation (decisions of Oct 25, 2026, item 6) listing the rights they will lose
 * (ticked; untick to let them keep it) and gain (ticked; untick to not give it). The server works
 * the result out again from the database and saves the role plus the per-person grants that give
 * exactly what was confirmed (saveRoleAndAccess).
 */
export function AccessGrantForm({
  userId,
  email,
  role,
  states,
  ready,
  roles,
}: {
  userId: string;
  email: string;
  role: AppRole;
  states: Record<Capability, GrantState>;
  /** The access grant tables exist. */
  ready: boolean;
  /** Roles the admin may pick (Guest only while the Guest role is on, or when the person is one). */
  roles: readonly AppRole[];
}) {
  const [state, formAction] = useActionState(saveRoleAndAccessAction, null);
  const fromRows = useMemo(() => rowsFrom(states), [states]);
  const current = useMemo(() => effectiveCapabilities(role, fromRows), [role, fromRows]);
  const [nextRole, setNextRole] = useState<AppRole>(role);
  const [ticked, setTicked] = useState<Set<Capability>>(() => new Set(current));
  const [confirming, setConfirming] = useState(false);
  const [keep, setKeep] = useState<Set<Capability>>(() => new Set());
  const [decline, setDecline] = useState<Set<Capability>>(() => new Set());
  const dialogRef = useRef<HTMLDivElement>(null);

  // After a save the page reloads with the new role and states; start from them again.
  const [seen, setSeen] = useState({ role, current });
  if (seen.role !== role || seen.current.join() !== current.join()) {
    setSeen({ role, current });
    setNextRole(role);
    setTicked(new Set(current));
    setConfirming(false);
  }
  // The confirmation closes once the save answers (saved, or the reason it was refused).
  const [answered, setAnswered] = useState(state);
  if (answered !== state) {
    setAnswered(state);
    setConfirming(false);
  }

  const plan = useMemo(
    () => planAccessChange({ fromRole: role, fromRows, toRole: nextRole, ticked: [...ticked] }),
    [role, fromRows, nextRole, ticked],
  );
  const finalPlan = useMemo(
    () =>
      planAccessChange({ fromRole: role, fromRows, toRole: nextRole, ticked: [...ticked], keep: [...keep], decline: [...decline] }),
    [role, fromRows, nextRole, ticked, keep, decline],
  );
  const roleOnly = roleOnlyRightsChange(role, nextRole);
  const dirty = nextRole !== role || plan.lose.length > 0 || plan.gain.length > 0;
  const guest = nextRole === "guest";
  const approveWithoutQueue = ticked.has("approve_uploads") && !ticked.has("review_queue");

  useEffect(() => {
    if (!confirming) return;
    dialogRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setConfirming(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming]);

  function pickRole(value: AppRole) {
    setNextRole(value);
    // A new role starts from its own defaults; the admin can change the ticks after.
    setTicked(new Set(value === role ? current : CAPABILITIES.filter((capability) => roleHasByDefault(value, capability))));
  }

  function openConfirm() {
    setKeep(new Set());
    setDecline(new Set());
    setConfirming(true);
  }

  const toggle = (set: Set<Capability>, capability: Capability) => {
    const next = new Set(set);
    if (next.has(capability)) next.delete(capability);
    else next.add(capability);
    return next;
  };

  return (
    <section className="card overflow-hidden" aria-labelledby="access-form-heading">
      <div className="card-header flex flex-wrap items-center justify-between gap-3">
        <h2 id="access-form-heading" className="section-title">
          What {email} can do
        </h2>
        <span className="flex items-center gap-2">
          <FormResult state={state} />
          <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || !ready} onClick={openConfirm}>
            Save changes
          </button>
        </span>
      </div>
      {!ready ? (
        <p className="card-section alert alert-warning m-4">
          Access grants are not in the database yet. Apply the migration 20261024120000_access_grants.sql to save changes.
        </p>
      ) : null}
      <div className="card-section flex flex-wrap items-end gap-3 border-b border-border">
        <label className="text-sm">
          <span className="field-label">Role</span>
          <select
            className="field mt-1"
            value={nextRole}
            onChange={(event) => pickRole(event.target.value as AppRole)}
            aria-describedby="access-role-hint"
          >
            {roles.map((item) => (
              <option key={item} value={item}>
                {ROLE_WORD[item]}
              </option>
            ))}
          </select>
        </label>
        <p id="access-role-hint" className="field-hint max-w-xl">
          A new role starts from that role&apos;s defaults below. You confirm what they lose and gain before anything is saved.
        </p>
      </div>
      {guest ? (
        <p className="card-section alert alert-warning m-4">Guests can only browse watermarked pictures. Nothing can be added for them.</p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Can use</th>
              <th scope="col">What it opens</th>
              <th scope="col">{ROLE_WORD[nextRole]} default</th>
              <th scope="col">This person</th>
            </tr>
          </thead>
          <tbody>
            {CAPABILITIES.map((capability) => {
              const info = CAPABILITY_INFO[capability];
              const byDefault = roleHasByDefault(nextRole, capability);
              const offered = !guest && canHave(nextRole, capability);
              // A role default can only be taken away while removals are allowed (A5).
              const locked = !offered || (byDefault && !ROLE_DEFAULT_REVOKES_ALLOWED);
              const on = ticked.has(capability) && offered;
              const change = !offered || on === byDefault ? null : on ? "Added" : "Taken away";
              const staleAdd = states[capability] === "add" && !canHave(role, capability) && role !== "guest";
              const id = `cap-${capability}`;
              return (
                <tr key={capability}>
                  <td>
                    <label htmlFor={id} className="font-medium text-ink">
                      {info.label}
                    </label>
                  </td>
                  <td className="text-sm text-ink-muted">
                    {info.description}
                    {staleAdd ? (
                      <span className="mt-1 block text-xs">
                        An older grant is stored for this person but no longer counts (Approvers and Admins only).
                      </span>
                    ) : null}
                  </td>
                  <td className="text-sm">{byDefault ? "Yes" : "No"}</td>
                  <td>
                    {offered ? (
                      <span className="flex items-center gap-2">
                        <input
                          id={id}
                          type="checkbox"
                          checked={on}
                          disabled={locked}
                          onChange={() => setTicked((set) => toggle(set, capability))}
                        />
                        {change ? <span className={change === "Added" ? "badge badge-core" : "badge"}>{change}</span> : null}
                      </span>
                    ) : (
                      <span id={id} className="text-xs text-ink-muted">
                        {guest
                          ? "Not for Guests"
                          : info.defaultRolesOnly
                            ? "Approvers and Admins only. Ask them to review single files instead."
                            : "Not offered"}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {approveWithoutQueue ? (
        <p className="card-section alert alert-warning m-4">
          Approve uploads works from the Review queue. Without “Use the Review queue” this person cannot approve anything.
        </p>
      ) : null}
      <p className="card-section field-hint">
        {ROLE_DEFAULT_REVOKES_ALLOWED
          ? "Tick to give something the role does not include; untick to take away something it does."
          : "Tick to give something the role does not include. Taking away what a role includes is turned off; change the role instead."}{" "}
        Changes apply on this person’s next page or tab switch, without signing out.
      </p>

      {confirming ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/60 p-4" onClick={() => setConfirming(false)}>
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="access-confirm-heading"
            className="card max-h-[90vh] w-full max-w-xl overflow-y-auto p-5 shadow-pop"
            onClick={(event) => event.stopPropagation()}
          >
            <form action={formAction} className="space-y-4">
              <input type="hidden" name="user_id" value={userId} />
              <input type="hidden" name="role" value={nextRole} />
              <input type="hidden" name="ticked_shown" value="1" />
              {[...ticked].map((capability) => (
                <input key={capability} type="hidden" name="cap_on" value={capability} />
              ))}
              <input type="hidden" name="before_shown" value="1" />
              {plan.before.map((capability) => (
                <input key={capability} type="hidden" name="before" value={capability} />
              ))}
              {[...keep].map((capability) => (
                <input key={capability} type="hidden" name="keep" value={capability} />
              ))}
              {[...decline].map((capability) => (
                <input key={capability} type="hidden" name="decline" value={capability} />
              ))}
              <h2 id="access-confirm-heading" className="section-title">
                Confirm changes for {email}
              </h2>
              {nextRole !== role ? (
                <p className="text-sm text-ink">
                  Role: <span className="font-medium">{ROLE_WORD[role]}</span> → <span className="font-medium">{ROLE_WORD[nextRole]}</span>
                </p>
              ) : null}

              <fieldset className="space-y-1.5" data-confirm-list="lose">
                <legend className="text-sm font-semibold text-ink">They will lose</legend>
                {plan.lose.length === 0 ? <p className="text-sm text-ink-muted">Nothing.</p> : null}
                {plan.lose.map((choice) => (
                  <label key={choice.capability} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4"
                      checked={choice.locked ? true : !keep.has(choice.capability)}
                      disabled={Boolean(choice.locked)}
                      onChange={() => setKeep((set) => toggle(set, choice.capability))}
                    />
                    <span>
                      <span className="font-medium text-ink">{CAPABILITY_INFO[choice.capability].label}</span>
                      <span className="block text-xs text-ink-muted">{choice.locked ?? "Untick to let them keep it."}</span>
                    </span>
                  </label>
                ))}
              </fieldset>

              <fieldset className="space-y-1.5" data-confirm-list="gain">
                <legend className="text-sm font-semibold text-ink">They will gain</legend>
                {plan.gain.length === 0 ? <p className="text-sm text-ink-muted">Nothing.</p> : null}
                {plan.gain.map((choice) => (
                  <label key={choice.capability} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4"
                      checked={choice.locked ? true : !decline.has(choice.capability)}
                      disabled={Boolean(choice.locked)}
                      onChange={() => setDecline((set) => toggle(set, choice.capability))}
                    />
                    <span>
                      <span className="font-medium text-ink">{CAPABILITY_INFO[choice.capability].label}</span>
                      <span className="block text-xs text-ink-muted">{choice.locked ?? "Untick to not give it."}</span>
                    </span>
                  </label>
                ))}
              </fieldset>

              {roleOnly.lose.length > 0 || roleOnly.gain.length > 0 ? (
                <div className="rounded-lg bg-subtle p-3 text-sm">
                  <p className="font-medium text-ink">Also changes with the role (cannot be kept or given one by one)</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-muted">
                    {roleOnly.lose.map((label) => (
                      <li key={`lose-${label}`}>Loses: {label}</li>
                    ))}
                    {roleOnly.gain.map((label) => (
                      <li key={`gain-${label}`}>Gains: {label}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <p className="text-sm text-ink-muted">
                After saving they can use:{" "}
                <span className="text-ink">
                  {finalPlan.final.length === 0 ? "nothing beyond browsing" : finalPlan.final.map((capability) => CAPABILITY_INFO[capability].label).join(", ")}
                </span>
                .
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
                <SubmitButton idle="Confirm and save" pending="Saving…" className="btn btn-primary btn-sm" />
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** The Facility on this person's profile (decisions of Oct 25, 2026, item 3). Most people leave it blank. */
export function ProfileFacilityForm({
  userId,
  facilityId,
  facilities,
  ready,
}: {
  userId: string;
  facilityId: string | null;
  facilities: readonly { id: string; name: string }[];
  /** The profile facility column exists. */
  ready: boolean;
}) {
  const [state, formAction] = useActionState(saveProfileFacilityAction, null);
  const [value, setValue] = useState(facilityId ?? "");
  return (
    <form action={formAction} className="card overflow-hidden">
      <input type="hidden" name="user_id" value={userId} />
      <div className="card-header flex flex-wrap items-center justify-between gap-3">
        <h2 className="section-title">Facility</h2>
        <span className="flex items-center gap-2">
          <FormResult state={state} />
          <SubmitButton idle="Save facility" pending="Saving…" disabled={!ready || value === (facilityId ?? "")} className="btn btn-secondary btn-sm" />
        </span>
      </div>
      <div className="card-section flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="field-label">Works at</span>
          <select name="facility_id" className="field mt-1 min-w-[16rem]" value={value} onChange={(event) => setValue(event.target.value)} disabled={!ready}>
            <option value="">No facility (most people)</option>
            {facilities.map((facility) => (
              <option key={facility.id} value={facility.id}>
                {facility.name}
              </option>
            ))}
          </select>
        </label>
        <p className="field-hint max-w-xl">
          Optional. When set, files and search suggestions from this facility come first for this person. Blank: their
          most-used facility counts instead.
          {!ready ? " Apply 20261025120100_user_profile_facility.sql to set it." : ""}
        </p>
      </div>
    </form>
  );
}

/**
 * "Possible match: N files credited to 'Jane Doe'" (Review page fixes, item 11): typed Creator names
 * that equal this person's display name. The admin confirms (those files then list this person) or
 * dismisses (not offered again). Nothing links on its own.
 */
export function CreatorMatchForm({
  userId,
  match,
}: {
  userId: string;
  match: { nameKey: string; name: string; files: number; line: string };
}) {
  const [state, formAction] = useActionState(creatorMatchAction, null);
  return (
    <form
      action={formAction}
      className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
      onSubmit={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value !== "confirm") return;
        confirmBeforeSubmit(event, {
          title: `Link ${match.files} ${match.files === 1 ? "file" : "files"} to this person?`,
          body: `Files credited to “${match.name}” will list this person as Creator. There is no Undo.`,
          confirmLabel: "Link files",
        });
      }}
    >
      <input type="hidden" name="user_id" value={userId} />
      <input type="hidden" name="name_key" value={match.nameKey} />
      <p className="text-sm text-ink">{match.line}</p>
      <span className="flex items-center gap-2">
        <FormResult state={state} />
        <button type="submit" name="decision" value="dismiss" className="btn btn-secondary btn-sm">
          Dismiss
        </button>
        <button type="submit" name="decision" value="confirm" className="btn btn-primary btn-sm">
          Confirm
        </button>
      </span>
    </form>
  );
}
