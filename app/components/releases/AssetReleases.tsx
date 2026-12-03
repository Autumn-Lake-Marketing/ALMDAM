"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, FileSignature, Link2Off, Plus } from "lucide-react";
import {
  expiryWarningDays,
  formatScopes,
  type LinkedReleaseView,
  type ReleaseOption,
} from "@/lib/photo-release-rules";

export type { LinkedReleaseView, ReleaseOption };
import { ReleaseStatusPill, formatDay, subjectSummary } from "./ReleaseStatusPill";
import { linkRelease, unlinkRelease } from "./releaseApi";

export function earliestWarning(releases: LinkedReleaseView[], today: string): { days: number; on: string } | null {
  let best: { days: number; on: string } | null = null;
  for (const r of releases) {
    const days = expiryWarningDays(r, today);
    if (days !== null && r.expires_on && (!best || days < best.days)) best = { days, on: r.expires_on };
  }
  return best;
}

export function ExpiryWarning({ releases, today }: { releases: LinkedReleaseView[]; today: string }) {
  const warn = earliestWarning(releases, today);
  if (!warn) return null;
  return (
    <p className="alert alert-warning flex items-start gap-2">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span>
        A linked photo release expires {warn.days === 1 ? "tomorrow" : `in ${warn.days} days`} ({formatDay(warn.on)}).
        The asset becomes Restricted that day unless a current release is linked.
      </span>
    </p>
  );
}

export function LinkedReleaseList({
  assetId,
  releases,
  today,
  canManage,
  onChanged,
  compact = false,
}: {
  assetId: string;
  releases: LinkedReleaseView[];
  today: string;
  canManage: boolean;
  onChanged: () => void;
  compact?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function unlink(id: string) {
    setBusy(id);
    setError(null);
    try {
      await unlinkRelease(id, assetId);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not unlink.");
    } finally {
      setBusy(null);
    }
  }

  if (releases.length === 0) {
    return <p className="text-sm text-ink-muted">No photo releases linked.</p>;
  }
  return (
    <div className="space-y-2">
      <ul className={compact ? "flex flex-wrap gap-2" : "divide-y divide-border rounded-lg border border-border"}>
        {releases.map((r) => {
          const who = r.subjects ? subjectSummary(r.subjects) : `${r.subject_count} ${r.subject_count === 1 ? "person" : "people"}`;
          return (
            <li
              key={r.id}
              className={
                compact
                  ? "flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs"
                  : "flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"
              }
            >
              {canManage ? (
                <Link href={`/releases/${r.id}`} className="font-medium text-ink hover:underline">
                  {who}
                </Link>
              ) : (
                <span className="font-medium text-ink">{who}</span>
              )}
              <ReleaseStatusPill release={r} status={r.status} today={today} />
              <span className="text-ink-muted">{formatScopes(r.scopes)}</span>
              <span className="text-ink-muted tabular-nums">
                {r.expires_on
                  ? `${r.status === "expired" ? "expired" : "expires"} ${formatDay(r.expires_on)}`
                  : "no expiry"}
              </span>
              {!r.has_form ? <span className="badge">No signed form</span> : null}
              {canManage ? (
                <button
                  type="button"
                  onClick={() => void unlink(r.id)}
                  disabled={busy === r.id}
                  className="btn btn-ghost btn-xs ml-auto"
                  aria-label={`Unlink release for ${who}`}
                  title="Unlink"
                >
                  <Link2Off aria-hidden />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ReleaseLinker({
  assetId,
  options,
  linkedIds,
  onChanged,
  returnTo,
}: {
  assetId: string;
  options: ReleaseOption[];
  linkedIds: string[];
  onChanged: () => void;
  returnTo: "review" | "asset";
}) {
  const available = options.filter((o) => !linkedIds.includes(o.id));
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function link() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      await linkRelease(choice, assetId);
      setChoice("");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="sr-only" htmlFor={`release-pick-${assetId}`}>
          Link a photo release
        </label>
        <select
          id={`release-pick-${assetId}`}
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          className="field min-w-0 max-w-full flex-1 sm:max-w-sm"
        >
          <option value="">{available.length ? "Link an active release…" : "No other active releases"}</option>
          {available.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label} · {formatScopes(o.scopes)}
              {o.expires_on ? ` · expires ${formatDay(o.expires_on)}` : ""}
              {o.has_form ? "" : " · no form"}
            </option>
          ))}
        </select>
        <button type="button" onClick={link} disabled={!choice || busy} className="btn btn-secondary btn-sm">
          <FileSignature aria-hidden />
          Link
        </button>
        <Link href={`/releases/new?asset=${assetId}&return=${returnTo}`} className="btn btn-ghost btn-sm">
          <Plus aria-hidden />
          New release
        </Link>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
