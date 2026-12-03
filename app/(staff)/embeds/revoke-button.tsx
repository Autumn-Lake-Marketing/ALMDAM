"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";

export function RevokeEmbedButton({ id }: { id: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    const ok = await confirmDialog({
      title: "Revoke this embed?",
      body: "It stops serving at once, including after the asset is approved again. This cannot be undone.",
      confirmLabel: "Revoke embed",
      tone: "danger",
    });
    if (!ok) return;
    setPending(true);
    setError(null);
    const response = await fetch(`/api/embeds/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revoke: true }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      setError(body.error ?? "Could not revoke.");
      setPending(false);
      return;
    }
    router.refresh();
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => void onClick()}>
        {pending ? "Revoking…" : "Revoke"}
      </button>
      {error ? <span className="text-sm text-danger">{error}</span> : null}
    </span>
  );
}
