"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Lock } from "lucide-react";

const field = "field mt-1 w-full";

export function LinkAccessGate({
  token,
  mode,
  endpoint = "/api/links/access",
}: {
  token: string;
  mode: "password" | "invite_only";
  endpoint?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const payload =
      mode === "password"
        ? { token, password: String(fd.get("password") ?? "") }
        : { token, email: String(fd.get("email") ?? "") };

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (res.status === 410) {
        router.refresh();
        return;
      }
      if (!res.ok) {
        setBusy(false);
        setError(data.error ?? "Could not unlock this link.");
        return;
      }
      router.refresh();
    } catch {
      setBusy(false);
      setError("Could not unlock this link.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-4 p-6">
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Lock className="h-4 w-4 shrink-0" aria-hidden />
        {mode === "password" ? "This link is password protected." : "This link is limited to invited email addresses."}
      </p>
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}
      {mode === "password" ? (
        <label className="block text-sm">
          <span className="field-label">Password</span>
          <input type="password" name="password" required autoComplete="current-password" className={field} />
        </label>
      ) : (
        <label className="block text-sm">
          <span className="field-label">Email</span>
          <input type="email" name="email" required autoComplete="email" className={field} />
        </label>
      )}
      <button type="submit" disabled={busy} className="btn btn-primary w-full">
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}
