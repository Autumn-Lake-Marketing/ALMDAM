"use client";

import { useMemo, useState } from "react";
import type { PlannedFile } from "@/lib/core-import";

type ListedFile = { name: string; path: string; relPath: string; size: number | null };
type PlanFile = PlannedFile;
type Plan = {
  kitCount: number;
  fileCount: number;
  skipped: { relPath: string; reason: string }[];
  other: { relPath: string; kitName: string; label: string }[];
  kits: { name: string; files: { relPath: string; label: string; layout: string }[] }[];
  files: PlanFile[];
};
type FileResult = { relPath: string; status: string; detail: string };

const CHUNK = 10;

async function readError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  return data.error ?? "Something went wrong.";
}

export function CoreImportClient({ dropboxOn }: { dropboxOn: boolean }) {
  const [path, setPath] = useState("");
  const [folders, setFolders] = useState<{ name: string; path: string }[]>([]);
  const [listed, setListed] = useState<ListedFile[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [results, setResults] = useState<FileResult[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);

  const totals = useMemo(() => {
    const count = (status: string) => results.filter((row) => row.status === status).length;
    return { uploaded: count("uploaded"), attached: count("attached"), duplicate: count("duplicate"), failed: count("failed") };
  }, [results]);

  async function refreshSession() {
    const res = await fetch("/api/dropbox/session");
    if (!res.ok) {
      setConnected(false);
      return false;
    }
    const data = (await res.json()) as { connected?: boolean };
    setConnected(Boolean(data.connected));
    return Boolean(data.connected);
  }

  async function listFolder(nextPath: string, recursive: boolean) {
    setBusy(recursive ? "Listing files…" : "Opening folder…");
    setError(null);
    try {
      const res = await fetch("/api/admin/core-import/list", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: nextPath, recursive }),
      });
      if (res.status === 401) {
        setConnected(false);
        setError(await readError(res));
        return;
      }
      if (!res.ok) {
        setError(await readError(res));
        return;
      }
      const data = (await res.json()) as {
        files: ListedFile[];
        folders: { name: string; path: string }[];
        truncated?: boolean;
      };
      setConnected(true);
      setPath(nextPath);
      setTruncated(Boolean(data.truncated));
      if (recursive) {
        setListed(data.files);
        setPlan(null);
        setResults([]);
      } else {
        setFolders(data.folders);
      }
    } catch {
      setError("Could not list that Dropbox folder.");
    } finally {
      setBusy(null);
    }
  }

  async function preview() {
    setBusy("Planning import…");
    setError(null);
    setResults([]);
    setProgress(null);
    try {
      let files = listed;
      if (files.length === 0) {
        const res = await fetch("/api/admin/core-import/list", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, recursive: true }),
        });
        if (!res.ok) {
          setError(await readError(res));
          return;
        }
        const data = (await res.json()) as { files: ListedFile[]; truncated?: boolean };
        files = data.files;
        setListed(files);
        setTruncated(Boolean(data.truncated));
      }
      const res = await fetch("/api/admin/core-import/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: files.map((file) => file.relPath) }),
      });
      if (!res.ok) {
        setError(await readError(res));
        return;
      }
      const next = (await res.json()) as Plan;
      setPlan(next);
      await checkCopies(next.files);
    } catch {
      setError("Could not preview that import.");
    } finally {
      setBusy(null);
    }
  }

  async function checkCopies(files: PlanFile[]) {
    const id = batchId ?? crypto.randomUUID();
    setBatchId(id);
    const found: FileResult[] = [];
    for (let i = 0; i < files.length; i += CHUNK) {
      const slice = files.slice(i, i + CHUNK);
      setProgress(`Checking copies, ${Math.min(i + slice.length, files.length)} of ${files.length}`);
      const res = await fetch("/api/admin/core-import/chunk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: path, uploadBatchId: id, dryRun: true, files: slice }),
      });
      if (!res.ok) {
        setError(await readError(res));
        break;
      }
      const data = (await res.json()) as { results: FileResult[] };
      found.push(...data.results);
      setResults([...found]);
    }
    setProgress(null);
  }

  async function runImport() {
    if (!plan) return;
    const id = batchId ?? crypto.randomUUID();
    setBatchId(id);
    setBusy("Importing…");
    setError(null);
    const found: FileResult[] = [];
    try {
      for (let i = 0; i < plan.files.length; i += CHUNK) {
        const slice = plan.files.slice(i, i + CHUNK);
        setProgress(`Imported ${i} of ${plan.files.length}`);
        const res = await fetch("/api/admin/core-import/chunk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ root: path, uploadBatchId: id, dryRun: false, files: slice }),
        });
        if (!res.ok) {
          setError(await readError(res));
          break;
        }
        const data = (await res.json()) as { results: FileResult[] };
        found.push(...data.results);
        setResults([...found]);
      }
      setProgress(null);
    } catch {
      setError("The import stopped. Run it again to continue. Files already added are skipped.");
    } finally {
      setBusy(null);
    }
  }

  if (!dropboxOn) {
    return <p className="text-sm text-ink-muted">Dropbox import is turned off in Settings.</p>;
  }

  return (
    <div className="space-y-4">
      {connected === false ? (
        <a className="btn btn-primary" href="/api/dropbox/oauth?return_to=/admin/branding-import">
          Connect Dropbox
        </a>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshSession()}>
          {connected ? "Dropbox connected" : "Check Dropbox connection"}
        </button>
      )}

      <label className="block text-sm">
        <span className="field-label">Dropbox folder</span>
        <input
          className="field mt-1 w-full"
          value={path}
          placeholder="/ALMDAM-Core-Import"
          onChange={(event) => setPath(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => void listFolder(path, false)}>
          Browse
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(busy)} onClick={() => void listFolder(path, true)}>
          List files
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(busy)} onClick={() => void preview()}>
          Preview import
        </button>
      </div>

      {folders.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {folders.map((folder) => (
            <li key={folder.path}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void listFolder(folder.path, false)}>
                {folder.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {truncated ? <p className="text-sm text-ink-muted">The listing stopped at 4,000 items. Split the folder and import the rest.</p> : null}
      {listed.length > 0 ? <p className="text-sm text-ink-muted">{listed.length} files in this folder.</p> : null}

      {plan ? (
        <section className="card card-section space-y-3">
          <h2 className="section-title">Preview</h2>
          <p className="text-sm text-ink">
            {plan.kitCount} kits · {plan.fileCount} files to add · {plan.skipped.length} skipped
          </p>
          <ul className="space-y-2 text-sm">
            {plan.kits.map((kit) => (
              <li key={kit.name}>
                <span className="font-medium text-ink">{kit.name}</span>
                <span className="text-ink-muted"> · {kit.files.length} files</span>
              </li>
            ))}
          </ul>
          {plan.skipped.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-sm text-ink-muted">Skipped and why</summary>
              <ul className="mt-2 space-y-1 text-sm text-ink-muted">
                {plan.skipped.map((item) => (
                  <li key={item.relPath}>
                    {item.relPath} — {item.reason}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {plan.other.length > 0 ? (
            <div>
              <p className="text-sm font-medium text-ink">Layout “Other”</p>
              <ul className="mt-1 space-y-1 text-sm text-ink-muted">
                {plan.other.map((item) => (
                  <li key={item.relPath}>
                    {item.kitName} · {item.label}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => void runImport()}>
            Import
          </button>
        </section>
      ) : null}

      {progress ? <p className="text-sm text-ink-muted">{progress}</p> : null}
      {results.length > 0 ? (
        <p className="text-sm text-ink">
          {totals.uploaded} new, {totals.attached} added to a kit, {totals.duplicate} already in a kit, {totals.failed} failed.
        </p>
      ) : null}
      {results.some((row) => row.status === "failed") ? (
        <ul className="space-y-1 text-sm text-danger">
          {results
            .filter((row) => row.status === "failed")
            .map((row) => (
              <li key={row.relPath}>
                {row.relPath}: {row.detail}
              </li>
            ))}
        </ul>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {busy ? <p className="text-sm text-ink-muted">{busy}</p> : null}
    </div>
  );
}
