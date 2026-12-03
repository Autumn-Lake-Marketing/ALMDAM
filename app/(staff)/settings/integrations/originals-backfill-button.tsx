"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Copies the next batch of older Supabase originals into R2 (admin route). */
export function OriginalsBackfillButton({ remaining }: { remaining: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage("Copying… this can take a few minutes.");
    try {
      const res = await fetch("/api/admin/originals-backfill", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        copied?: number;
        alreadyInR2?: number;
        failed?: unknown[];
        remaining?: number;
      };
      if (!res.ok) {
        setMessage(data.error ?? "The copy did not run. Try again.");
        return;
      }
      const failed = Array.isArray(data.failed) ? data.failed.length : 0;
      setMessage(
        `Copied ${(data.copied ?? 0) + (data.alreadyInR2 ?? 0)}. ${failed ? `${failed} could not be copied. ` : ""}${data.remaining ?? 0} left.`,
      );
      router.refresh();
    } catch {
      setMessage("The connection dropped. Try again; nothing is copied twice.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">Copy older originals to R2</p>
        <p className="text-xs text-ink-muted">
          {remaining} {remaining === 1 ? "file" : "files"} uploaded before R2 still sit in Supabase. Each run copies a batch;
          the Supabase copies stay until a later cleanup.
        </p>
        {message ? (
          <p className="mt-1 text-xs text-ink-muted" role="status">
            {message}
          </p>
        ) : null}
      </div>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run()}>
        {busy ? "Copying…" : "Copy older originals"}
      </button>
    </div>
  );
}
