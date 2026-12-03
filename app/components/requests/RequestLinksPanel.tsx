"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CopyTextButton } from "@/app/components/requests/CopyTextButton";
import { requestLinkStatus } from "@/lib/asset-request-rules";

export function RequestLinksPanel({
  links,
  facilities,
}: {
  links: readonly {
    id: string;
    token: string;
    name: string;
    facility_name: string | null;
    access_mode: string;
    expires_at: string | null;
    active: boolean;
    created_at: string;
  }[];
  facilities: readonly { id: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"open" | "password">("open");

  async function onCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fd = new FormData(event.currentTarget);
    const expires = String(fd.get("expires_at") ?? "").trim();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/request-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: String(fd.get("name") ?? ""),
          facility_id: String(fd.get("facility_id") ?? ""),
          access_mode: mode,
          password: mode === "password" ? String(fd.get("password") ?? "") : "",
          expires_at: expires ? new Date(expires).toISOString() : null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not create the link.");
        setBusy(false);
        return;
      }
      event.currentTarget.reset();
      setMode("open");
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not create the link.");
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/request-links", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, revoke: true }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setError(data.error ?? "Could not revoke the link.");
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not revoke the link.");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={onCreate} className="card card-section grid gap-4 sm:grid-cols-2">
        <label className="text-sm sm:col-span-2">
          <span className="field-label">Name</span>
          <input name="name" required maxLength={120} className="field mt-1 w-full" />
        </label>
        <label className="text-sm">
          <span className="field-label">Preset facility</span>
          <select name="facility_id" className="field mt-1 w-full" defaultValue="">
            <option value="">None</option>
            {facilities.map((facility) => (
              <option key={facility.id} value={facility.id}>
                {facility.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="field-label">Expiry</span>
          <input type="datetime-local" name="expires_at" className="field mt-1 w-full" />
        </label>
        <fieldset className="text-sm">
          <legend className="field-label">Access</legend>
          <div className="mt-2 flex gap-4">
            <label className="flex items-center gap-2">
              <input type="radio" checked={mode === "open"} onChange={() => setMode("open")} />
              Open
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" checked={mode === "password"} onChange={() => setMode("password")} />
              Password
            </label>
          </div>
        </fieldset>
        {mode === "password" ? (
          <label className="text-sm">
            <span className="field-label">Password</span>
            <input name="password" type="password" required minLength={8} autoComplete="new-password" className="field mt-1 w-full" />
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger sm:col-span-2">
            {error}
          </p>
        ) : null}
        <div>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? "Saving…" : "Create link"}
          </button>
        </div>
      </form>
      {links.length === 0 ? (
        <p className="text-sm text-ink-muted">No request links yet.</p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Facility</th>
                <th scope="col">Access</th>
                <th scope="col">Status</th>
                <th scope="col">Link</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {links.map((link) => {
                const status = requestLinkStatus(link);
                const path = `/r/${link.token}`;
                return (
                  <tr key={link.id}>
                    <td>{link.name}</td>
                    <td>{link.facility_name ?? "—"}</td>
                    <td className="capitalize">{link.access_mode}</td>
                    <td className="capitalize">{status}</td>
                    <td>
                      <div className="flex items-center gap-2">
                        <span className="max-w-[12rem] truncate text-ink-muted">{path}</span>
                        <CopyTextButton text={path} />
                      </div>
                    </td>
                    <td>
                      {status === "revoked" ? null : (
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void revoke(link.id)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
