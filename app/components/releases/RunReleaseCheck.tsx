"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { sendJson } from "./releaseApi";

export function RunReleaseCheck() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setNote(null);
    try {
      const data = await sendJson("/api/releases/enforce", "POST");
      const n = Number(data.restricted ?? 0);
      setNote(n === 0 ? "Nothing to restrict." : `Restricted ${n} ${n === 1 ? "asset" : "assets"}.`);
      router.refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Check failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex items-center gap-2">
      {note ? (
        <span role="status" className="text-sm text-ink-muted">
          {note}
        </span>
      ) : null}
      <button type="button" onClick={run} disabled={busy} className="btn btn-secondary">
        <RefreshCw aria-hidden />
        {busy ? "Checking…" : "Run check now"}
      </button>
    </span>
  );
}
