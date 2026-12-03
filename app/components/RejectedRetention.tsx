"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  PURGED_REJECTED_LABEL,
  daysUntilRejectedDelete,
  parseKeepRejected,
  parsePurgedAt,
  rejectedDeleteLabel,
} from "@/lib/rejected-purge";

/**
 * Countdown and Keep for a rejected file. Shown only while auto-delete is on.
 * A file whose copies are already gone always says so.
 */
export function RejectedRetentionNotice({
  asset,
  enabled,
}: {
  asset: {
    id: string;
    status: string;
    rejected_at?: string | null;
    keep_rejected?: boolean;
    purged_at?: string | null;
  };
  enabled: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(parseKeepRejected(asset.keep_rejected));
  const [error, setError] = useState<string | null>(null);

  if (parsePurgedAt(asset.purged_at)) {
    return <p className="text-sm font-medium text-ink">{PURGED_REJECTED_LABEL}</p>;
  }
  if (!enabled || asset.status !== "rejected") return null;
  const days = daysUntilRejectedDelete(asset.rejected_at ?? null, new Date());
  if (days == null) return null;

  async function toggleKeep() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/assets/${asset.id}/keep-rejected`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keep: !kept }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not update this file.");
        setBusy(false);
        return;
      }
      setKept((current) => !current);
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not update this file.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p className="text-ink-muted">{kept ? "Kept. This file will not be deleted." : rejectedDeleteLabel(days)}</p>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void toggleKeep()}>
        {kept ? "Undo keep" : "Keep"}
      </button>
      {error ? (
        <span role="alert" className="text-danger">
          {error}
        </span>
      ) : null}
    </div>
  );
}
