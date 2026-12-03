"use client";

import { confirmLeaveIfUploading } from "@/app/components/UploadManager";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { dropboxOauthHref } from "@/app/components/dropboxImport";
import {
  dropboxJobPercent,
  dropboxJobStatusLine,
  dropboxJobsSummary,
  parseImportResponse,
  type DropboxJobKind,
  type DropboxJobState,
  type DropboxJobsSummary,
} from "@/lib/dropbox-import-rules";

type Job = {
  id: string;
  kind?: DropboxJobKind;
  batch_id?: string | null;
  filename: string;
  size_bytes: number;
  bytes_done: number;
  percent: number;
  status: DropboxJobState;
  error: string | null;
  asset_id: string | null;
};

const OPEN_POLL_MS = 4000;
const IDLE_POLL_MS = 60_000;

/**
 * Dropbox imports, every size: each picked file is one row with its own progress, landing in
 * Review as it finishes. Polls while any file is open; failed files get Retry (with a fresh
 * Dropbox link), and files skipped as already in ALMDAM get Import anyway. Safe to leave the
 * page: the import keeps going on the server.
 */
export function DropboxJobsPanel({
  refreshKey = 0,
  batchId = null,
  reviewHref = "/review",
  onSummary,
}: {
  refreshKey?: number;
  /** Only this pick's files (the Upload page's "sent" view); every recent import otherwise. */
  batchId?: string | null;
  /** Where Go to Review goes (null without the Review queue: no link). */
  reviewHref?: string | null;
  /** Told the shown files' summary whenever it changes. */
  onSummary?: (summary: DropboxJobsSummary) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/dropbox/r2-jobs", { credentials: "include", cache: "no-store" });
      if (!res.ok) return;
      const parsed = parseImportResponse<{ jobs?: Job[] }>(res.status, await res.text(), "");
      if (parsed.ok) setJobs(parsed.data.jobs ?? []);
    } catch {
      // Offline for a moment; the next poll tries again.
    }
  }, []);

  // The sent view follows its own pick only; the jobs list answers newest first.
  const shown = useMemo(() => (batchId ? jobs.filter((job) => job.batch_id === batchId) : jobs), [jobs, batchId]);
  const open = shown.some((job) => job.status === "queued" || job.status === "running");

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await load();
      if (!cancelled) timer = setTimeout(tick, open ? OPEN_POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [load, open, refreshKey]);

  /** One retry. False when Dropbox needs connecting again (the page is leaving for that). */
  async function retryOne(id: string, allowDuplicate = false): Promise<boolean> {
    const res = await fetch(`/api/dropbox/r2-jobs/${id}/retry`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(allowDuplicate ? { allow_duplicate: true } : {}),
    }).catch(() => null);
    if (!res) {
      setError("ALMDAM could not be reached. Try again in a moment.");
      return true;
    }
    const parsed = parseImportResponse<{ ok?: boolean }>(res.status, await res.text().catch(() => ""), "Could not retry.");
    if (!parsed.ok && parsed.code === "dropbox_auth") {
      void confirmLeaveIfUploading().then((ok) => {
        if (ok) window.location.href = dropboxOauthHref("/upload");
      });
      return false;
    }
    if (!parsed.ok) setError(parsed.error);
    return true;
  }

  async function retry(id: string, allowDuplicate = false) {
    setBusy(id);
    setError(null);
    try {
      await retryOne(id, allowDuplicate);
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function retryAllFailed(ids: string[]) {
    setBusy("all");
    setError(null);
    try {
      for (const id of ids) {
        if (!(await retryOne(id))) return;
      }
      await load();
    } finally {
      setBusy(null);
    }
  }

  // The newest pick first; its summary is the headline.
  const latestBatch = shown[0]?.batch_id ?? null;
  const latest = useMemo(() => (latestBatch ? shown.filter((job) => job.batch_id === latestBatch) : shown), [shown, latestBatch]);
  const summary = useMemo(() => dropboxJobsSummary(latest), [latest]);
  const failedIds = shown.filter((job) => job.status === "failed").map((job) => job.id);
  const anyDone = shown.some((job) => job.status === "done");
  useEffect(() => {
    onSummary?.(summary);
  }, [summary, onSummary]);

  if (shown.length === 0) return null;
  return (
    <section className="mt-3 rounded-lg border border-border bg-subtle/60 p-3" aria-label="Dropbox imports">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-ink">From Dropbox</p>
          <p className="mt-0.5 text-xs text-ink-muted" role="status" aria-live="polite">
            {summary.text}. {open ? "Files import a few at a time. You can leave this page." : "Finished files wait for review."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {failedIds.length > 1 ? (
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy !== null}
              onClick={() => void retryAllFailed(failedIds)}
            >
              {busy === "all" ? "Retrying…" : `Retry ${failedIds.length} failed`}
            </button>
          ) : null}
          {anyDone && reviewHref && !batchId ? (
            <Link href={reviewHref} className="link text-xs">
              Go to Review
            </Link>
          ) : null}
        </div>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
      <ul className="mt-2 max-h-96 space-y-2 overflow-y-auto pr-1">
        {shown.map((job) => {
          const failed = job.status === "failed";
          const skipped = job.status === "skipped";
          const pct = dropboxJobPercent(job);
          return (
            <li key={job.id} className="rounded-md border border-border bg-surface px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate font-medium text-ink" title={job.filename}>
                  {job.filename}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {(job.status === "done" || skipped) && job.asset_id ? (
                    <Link href={`/assets/${job.asset_id}`} className="link">
                      Open
                    </Link>
                  ) : null}
                  {skipped ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={busy !== null}
                      onClick={() => void retry(job.id, true)}
                    >
                      {busy === job.id ? "Starting…" : "Import anyway"}
                    </button>
                  ) : null}
                  {failed ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      disabled={busy !== null}
                      onClick={() => void retry(job.id)}
                    >
                      {busy === job.id ? "Retrying…" : "Retry"}
                    </button>
                  ) : null}
                </span>
              </div>
              <div
                className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-subtle"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-label={`${job.filename} ${pct}%`}
              >
                <div
                  className={failed ? "h-full bg-danger" : skipped ? "h-full bg-border-strong" : "h-full bg-primary"}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <p className={failed ? "mt-1 text-danger" : "mt-1 text-ink-muted"}>{dropboxJobStatusLine(job)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
