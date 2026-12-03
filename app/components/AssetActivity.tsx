"use client";

import { useState } from "react";
import Link from "next/link";
import { LocalTime } from "@/app/components/LocalTime";
import { activityActionLabel } from "@/lib/activity-labels";
import { AiBadge } from "@/app/components/AiBadge";

type ActivityRow = {
  id: string;
  occurred_at: string;
  actor_email: string | null;
  actor_kind?: "user" | "ai" | "service";
  action: string;
  summary: string;
};

export function AssetActivity({ assetId, initial }: { assetId: string; initial: ActivityRow[] }) {
  const [rows, setRows] = useState(initial);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(initial.length >= 100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadMore() {
    const next = page + 1;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/activity?asset=${encodeURIComponent(assetId)}&page=${next}`);
      const data = (await res.json().catch(() => ({}))) as { rows?: ActivityRow[]; hasMore?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not load more activity.");
        return;
      }
      setRows((current) => [...current, ...(data.rows ?? [])]);
      setPage(next);
      setHasMore(data.hasMore === true);
    } catch {
      setError("Could not load more activity.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card overflow-hidden" aria-labelledby="asset-activity">
      <div className="card-header">
        <h2 id="asset-activity" className="section-title">
          Activity
        </h2>
      </div>
      {rows.length === 0 ? (
        <p className="card-section text-sm text-ink-muted">No activity recorded for this asset yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap text-ink-muted">
                    <LocalTime value={row.occurred_at} />
                  </td>
                  <td className="whitespace-nowrap">
                    {row.actor_email ?? "—"}
                    {row.actor_kind === "ai" ? <AiBadge /> : null}
                  </td>
                  <td>{activityActionLabel(row.action, row.summary)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error ? <p className="card-section text-sm text-danger">{error}</p> : null}
      {hasMore ? (
        <div className="card-section">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void loadMore()}>
            {busy ? "Loading…" : "Load more"}
          </button>
        </div>
      ) : null}
      <p className="card-section pt-0 text-xs text-ink-muted">
        <Link href="/activity" className="link">
          Open activity
        </Link>
      </p>
    </section>
  );
}
