"use client";

import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import type { WarmStatus } from "@/lib/media-warm-rules";

type Answer = {
  status: WarmStatus | null;
  next?: string;
  error?: string;
  created?: boolean;
  scope?: "full" | "changes";
  download_sizes_changed?: boolean;
};

function line(status: WarmStatus): string {
  const files = `${status.files.done.toLocaleString()} of ${status.files.total.toLocaleString()} files`;
  const kits = status.kits.total > 0 ? `, ${status.kits.done} of ${status.kits.total} Branding kits` : "";
  const sizes = `${status.objects.written.toLocaleString()} sizes made, ${status.objects.already_there.toLocaleString()} already there`;
  const failed = status.objects.failed > 0 ? `, ${status.objects.failed.toLocaleString()} could not be made` : "";
  return `${files}${kits}. ${sizes}${failed}.`;
}

/** What the start just did, in a line. */
function startNote(body: Answer, full: boolean): string | null {
  if (body.created === false) {
    return full ? "A run was already going, so no full re-check was started. Stop it first, then choose Re-check every file." : "A run was already going; it carries on.";
  }
  if (body.scope === "changes" && body.download_sizes_changed) return "A download size was added or changed, so every file is checked.";
  if (body.scope === "changes") {
    const listed = (body.status?.files.total ?? 0) + (body.status?.kits.total ?? 0);
    return listed === 0 ? "Nothing changed since the last finished run, so there was nothing to make." : "Only files and kits that changed since the last finished run.";
  }
  if (body.scope === "full") return "Every file and Branding kit.";
  return null;
}

function state(status: WarmStatus | null): string {
  if (!status) return "Not run yet.";
  if (status.status === "done") return "Done.";
  if (status.status === "stopped") return "Stopped.";
  const eta = status.eta_minutes != null ? ` About ${status.eta_minutes} min left.` : "";
  return `Running (${status.lanes_working} of ${status.lanes} lanes working).${eta}`;
}

/**
 * Settings → Integrations → "Make every size ahead of time": start, continue, or stop the image
 * engine warm-up (POST /api/admin/media-warm) and see its counts. Polls every 15 s while running.
 * Start makes only new and changed sizes; "Re-check every file" (asks first) is the full re-warm.
 */
export function MediaWarmPanel({ initial, unavailable }: { initial: WarmStatus | null; unavailable: string | null }) {
  const [status, setStatus] = useState<WarmStatus | null>(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(unavailable);

  const [note, setNote] = useState<string | null>(null);

  const send = useCallback(async (action: "start" | "continue" | "status" | "stop", full = false) => {
    setBusy(action !== "status");
    try {
      const res = await fetch("/api/admin/media-warm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(full ? { action, full: true } : { action }),
      });
      const body = (await res.json().catch(() => ({}))) as Answer;
      if (!res.ok) {
        setMessage(body.error ?? "Could not reach the warm-up. Try again.");
        return;
      }
      setStatus(body.status ?? null);
      setMessage(null);
      if (action === "start") setNote(startNote(body, full));
    } catch {
      setMessage("Could not reach the warm-up. Try again.");
    } finally {
      setBusy(false);
    }
  }, []);

  const startFull = useCallback(async () => {
    const ok = await confirmDialog({
      title: "Re-check every file?",
      body: "This looks at every file and every Branding kit, not only the ones that changed. It takes longer and uses more Vercel time. Sizes already made are still skipped.",
      confirmLabel: "Re-check every file",
    });
    if (ok) await send("start", true);
  }, [send]);

  const running = status?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void send("status"), 15_000);
    return () => window.clearInterval(timer);
  }, [running, send]);

  return (
    <div className="px-5 py-4" aria-live="polite">
      <p className="font-medium text-ink">Make every size ahead of time</p>
      <p className="mt-0.5 text-sm text-ink-muted">
        The image engine makes every preview, download size, and watermark now and keeps it in R2. Start makes sizes only for files and Branding kits that changed since the last finished run. Sizes already made are skipped.
      </p>
      <p className="mt-2 text-sm text-ink">{state(status)}</p>
      {note ? <p className="field-hint mt-1">{note}</p> : null}
      {status ? <p className="field-hint mt-1">{line(status)}</p> : null}
      {message ? <p className="field-hint mt-1 text-danger">{message}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {!running ? (
          <>
            <button type="button" className="btn btn-primary" disabled={busy || Boolean(unavailable)} onClick={() => void send("start")}>
              Start
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy || Boolean(unavailable)} onClick={() => void startFull()}>
              Re-check every file
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void send("continue")}>
              Continue now
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void send("stop")}>
              Stop
            </button>
          </>
        )}
      </div>
    </div>
  );
}
