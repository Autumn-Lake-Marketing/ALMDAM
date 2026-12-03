"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { AppRole } from "@/lib/auth-rules";
import {
  expiryCountdownLabel,
  extendExpiryIso,
  isAutoExpired,
  type ExpiryAction,
} from "@/lib/asset-expiry-rules";

type ExpiryProps = {
  assetId: string;
  expiresAt: string | null;
  expiryAction: ExpiryAction;
  expiredAt: string | null;
  restrictionReason: string | null;
  status: string;
  role: AppRole;
  canEdit: boolean;
};

/** The Compliance tab's Expiry card. */
export function AssetExpiryCard(props: ExpiryProps) {
  return (
    <section className="card card-section space-y-3" aria-labelledby="asset-expiry">
      <h2 id="asset-expiry" className="section-title">
        Expiry
      </h2>
      <ExpiryEditor {...props} />
    </section>
  );
}

/**
 * The expiry date and what happens then, with Save, Clear, and (admins) Extend. Shared by the
 * Compliance tab's card and the file page's Set expiry pop-up (item 10), which passes `onSaved` to
 * close itself and `autoFocus` so the date field takes focus when it opens.
 */
export function ExpiryEditor({
  assetId,
  expiresAt,
  expiryAction,
  expiredAt,
  restrictionReason,
  status,
  role,
  canEdit,
  onSaved,
  autoFocus = false,
}: ExpiryProps & { onSaved?: () => void; autoFocus?: boolean }) {
  const router = useRouter();
  const [date, setDate] = useState(expiresAt ? expiresAt.slice(0, 10) : "");
  const [action, setAction] = useState<ExpiryAction>(expiryAction);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const expired = isAutoExpired({ status, restrictionReason, expiredAt });
  const admin = role === "admin";
  const locked = !canEdit || (expired && !admin);
  const countdown = !expired && expiresAt ? expiryCountdownLabel(expiresAt) : null;

  async function save(next: { expires_at: string | null; expiry_action: ExpiryAction }) {
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/assets/${assetId}/expiry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(body.error ?? "Could not save the expiry date.");
      return;
    }
    router.refresh();
    onSaved?.();
  }

  return (
    <div className="space-y-3">
      {expired ? <p className="text-sm font-medium text-ink">Expired</p> : null}
      {countdown ? <p className="alert alert-warning">{countdown}</p> : null}
      {expiresAt && !expired ? (
        <p className="text-sm text-ink-muted">
          Expires on <span className="tabular-nums">{expiresAt.slice(0, 10)}</span>
          {expiryAction === "archive" ? " · then archive" : " · then restrict"}
        </p>
      ) : null}
      {locked ? (
        <p className="text-sm text-ink-muted">An admin can extend this date or clear it.</p>
      ) : (
        <>
          <label className="block text-sm">
            <span className="field-label">Expires on</span>
            <input
              type="date"
              className="field"
              value={date}
              disabled={busy}
              autoFocus={autoFocus}
              onChange={(event) => setDate(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="field-label">When it expires</span>
            <select
              className="field"
              value={action}
              disabled={busy}
              onChange={(event) => setAction(event.target.value === "archive" ? "archive" : "restrict")}
            >
              <option value="restrict">Restrict</option>
              <option value="archive">Archive</option>
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={busy || !date}
              onClick={() => void save({ expires_at: date, expiry_action: action })}
            >
              Save expiry
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy || !expiresAt}
              onClick={() => void save({ expires_at: null, expiry_action: action })}
            >
              Clear
            </button>
          </div>
          {admin ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void save({ expires_at: extendExpiryIso(expiresAt, 30).slice(0, 10), expiry_action: action })}
              >
                Extend +30 days
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void save({ expires_at: extendExpiryIso(expiresAt, 90).slice(0, 10), expiry_action: action })}
              >
                Extend +90 days
              </button>
            </div>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ExpiryBadges({
  expiresAt,
  restrictionReason,
  status,
  showExpired = true,
}: {
  expiresAt?: string | null;
  restrictionReason?: string | null;
  status: string;
  showExpired?: boolean;
}) {
  const expired = restrictionReason === "asset_expired";
  const countdown = !expired && status !== "archived" ? expiryCountdownLabel(expiresAt) : null;
  if ((!expired || !showExpired) && !countdown) return null;
  return (
    <>
      {expired && showExpired ? <span className="badge">Expired</span> : null}
      {countdown ? <span className="badge">{countdown}</span> : null}
    </>
  );
}
