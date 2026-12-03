"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function AccessRequestForm({ assetId }: { assetId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request_type: "access",
          target_asset_id: assetId,
          reason: String(fd.get("reason") ?? ""),
          due_on: String(fd.get("due_on") ?? ""),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; href?: string };
      if (!res.ok || !data.href) {
        setError(data.error ?? "Could not submit this request.");
        setBusy(false);
        return;
      }
      router.push(data.href);
    } catch {
      setError("Could not submit this request.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card card-section space-y-4">
      <p className="text-sm text-ink-muted">
        This asks an admin to extend or clear the restriction. Downloads stay off until they do.
      </p>
      <label className="block text-sm">
        <span className="field-label">Reason</span>
        <textarea name="reason" required maxLength={4000} rows={4} className="field mt-1 w-full" />
      </label>
      <label className="block text-sm">
        <span className="field-label">Due date</span>
        <input type="date" name="due_on" className="field mt-1 w-full max-w-xs" />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Sending…" : "Request access"}
      </button>
    </form>
  );
}
