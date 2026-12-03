"use client";

import { useState } from "react";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import {
  PHI_HELPER,
  PRIVACY_ITEM_LABELS,
  RELEASE_SCOPES,
  SCOPE_LABELS,
  evaluatePrivacyGate,
  type LinkedReleaseView,
  type PrivacyGate,
  type PrivacyItem,
  type PrivacyState,
  type ReleaseOption,
  type ReleaseScope,
} from "@/lib/photo-release-rules";
import { ExpiryWarning, LinkedReleaseList, ReleaseLinker } from "./AssetReleases";
import { sendJson } from "./releaseApi";

export function gateFor(
  state: PrivacyState,
  aiPeople: boolean,
  releases: LinkedReleaseView[],
  today: string,
): PrivacyGate {
  return evaluatePrivacyGate({ state, aiPeople, releases, today });
}

function who(state: PrivacyState, item: PrivacyItem): string | null {
  const a = state[item];
  if (!a) return null;
  return `${a.checked_by} · ${a.checked_at.slice(0, 16).replace("T", " ")}`;
}

/**
 * Review card privacy checklist. Each tick is saved immediately (append-only, who + when);
 * the parent disables Approve from the same gate the server enforces.
 */
export function PrivacyChecklist({
  assetId,
  state,
  aiPeople,
  releases,
  options,
  today,
  onState,
  onReleasesChanged,
  canManageReleases = true,
}: {
  assetId: string;
  state: PrivacyState;
  aiPeople: boolean;
  releases: LinkedReleaseView[];
  options: ReleaseOption[];
  today: string;
  onState: (next: PrivacyState) => void;
  onReleasesChanged: () => void;
  /**
   * Link and unlink releases here (Approvers and Admins). Someone asked to review one file answers
   * the checklist but cannot link releases; an Approver links them.
   */
  canManageReleases?: boolean;
}) {
  const [saving, setSaving] = useState<PrivacyItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uses, setUses] = useState<ReleaseScope[]>(state.scope_matches?.intended_uses ?? []);
  const gate = gateFor(state, aiPeople, releases, today);
  const people = gate.people.value;

  async function save(item: PrivacyItem, checked: boolean, intended?: ReleaseScope[]) {
    setSaving(item);
    setError(null);
    try {
      const data = await sendJson(`/api/assets/${assetId}/privacy-checks`, "POST", {
        item,
        checked,
        ...(item === "scope_matches" ? { intended_uses: intended ?? uses } : {}),
      });
      onState((data.state ?? {}) as PrivacyState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSaving(null);
    }
  }

  function toggleUse(use: ReleaseScope) {
    const next = uses.includes(use) ? uses.filter((u) => u !== use) : [...uses, use];
    const ordered = RELEASE_SCOPES.filter((u) => next.includes(u));
    setUses(ordered);
    if (state.scope_matches?.checked) void save("scope_matches", false, ordered);
  }

  const tick = (item: Exclude<PrivacyItem, "contains_people">, hint?: string) => {
    const checked = Boolean(state[item]?.checked);
    const disabled = saving !== null || (item === "scope_matches" && !checked && uses.length === 0);
    const by = who(state, item);
    return (
      <label className="flex items-start gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => void save(item, e.target.checked)}
          className="mt-0.5 h-4 w-4"
        />
        <span className="min-w-0">
          <span className="font-medium text-ink">{PRIVACY_ITEM_LABELS[item]}</span>
          {hint ? <span className="block text-xs text-ink-muted">{hint}</span> : null}
          {by && checked ? <span className="block text-[11px] text-ink-faint">Ticked by {by} UTC</span> : null}
        </span>
      </label>
    );
  };

  return (
    <section
      className="space-y-3 rounded-lg border border-border bg-subtle/50 p-3"
      aria-label={`Privacy checklist for ${assetId}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          {gate.canApprove ? (
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden />
          ) : (
            <ShieldAlert className="h-4 w-4 text-ink-muted" aria-hidden />
          )}
          Privacy checklist
        </h3>
        <span className={`badge ${gate.canApprove ? "text-success" : ""}`}>
          {gate.canApprove ? "Ready to approve" : `${gate.blockers.length} to do`}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-sm font-medium text-ink">{PRIVACY_ITEM_LABELS.contains_people}?</span>
        <div className="segmented" role="radiogroup" aria-label={PRIVACY_ITEM_LABELS.contains_people}>
          {[
            { value: true, label: "Yes" },
            { value: false, label: "No" },
          ].map((opt) => (
            <button
              key={opt.label}
              type="button"
              role="radio"
              aria-checked={people === opt.value && gate.people.source === "approver"}
              disabled={saving !== null}
              onClick={() => void save("contains_people", opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {gate.people.source === "ai" ? (
          <span className="text-xs text-ink-muted">People AI tags found, so this is treated as yes until you answer.</span>
        ) : gate.people.source === "approver" ? (
          <span className="text-[11px] text-ink-faint">Answered by {who(state, "contains_people")} UTC</span>
        ) : (
          <span className="text-xs text-ink-muted">Required. Residents, patients, staff, or family.</span>
        )}
      </div>

      {people === true ? (
        <div className="space-y-3">
          <div className="space-y-2">
            <LinkedReleaseList
              assetId={assetId}
              releases={releases}
              today={today}
              canManage={canManageReleases}
              onChanged={onReleasesChanged}
              compact
            />
            <ExpiryWarning releases={releases} today={today} />
            {canManageReleases ? (
              <ReleaseLinker
                assetId={assetId}
                options={options}
                linkedIds={releases.map((r) => r.id)}
                onChanged={onReleasesChanged}
                returnTo="review"
              />
            ) : releases.length === 0 ? (
              <p className="text-xs text-ink-muted">No release is linked yet. Ask the person who sent you this file to link one.</p>
            ) : null}
          </div>
          {tick("release_on_file", "An active, linked release with its signed form covers everyone identifiable.")}
          {tick("no_phi_visible", PHI_HELPER)}
          <fieldset className="space-y-1.5">
            <legend className="text-xs font-medium text-ink-muted">Intended use</legend>
            <div className="flex flex-wrap gap-3">
              {RELEASE_SCOPES.map((use) => (
                <label key={use} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={uses.includes(use)}
                    onChange={() => toggleUse(use)}
                    disabled={saving !== null}
                    className="h-4 w-4"
                  />
                  {SCOPE_LABELS[use]}
                </label>
              ))}
            </div>
          </fieldset>
          {tick("scope_matches", "The linked releases allow every intended use above.")}
        </div>
      ) : people === false ? (
        <div className="space-y-2">
          <p className="text-xs text-ink-muted">No release needed. The PHI check is optional but recorded if ticked.</p>
          {tick("no_phi_visible", PHI_HELPER)}
        </div>
      ) : null}

      {gate.blockers.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-muted" id={`privacy-blockers-${assetId}`}>
          {gate.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
