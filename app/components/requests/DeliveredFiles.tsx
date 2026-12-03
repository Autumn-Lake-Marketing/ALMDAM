"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CopyTextButton } from "@/app/components/requests/CopyTextButton";
import { RequestStatusChip } from "@/app/components/requests/RequestStatusChip";
import { requestDeliveryLabel, type RequestStatus } from "@/lib/asset-request-rules";

export function RestrictionLifted() {
  return (
    <section className="card card-section space-y-1">
      <h2 className="text-sm font-medium text-ink">Restriction lifted</h2>
      <p className="text-sm text-ink-muted">The file is available to everyone again.</p>
    </section>
  );
}

export function RequestStatusText({
  status,
  shareToken,
  shareActive,
}: {
  status: RequestStatus;
  shareToken?: string | null;
  shareActive?: boolean | null;
}) {
  const delivery = requestDeliveryLabel({ status, shareToken, shareActive });
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <RequestStatusChip status={status} label={delivery.label} />
      {delivery.filesHref ? (
        <a
          href={delivery.filesHref}
          className="btn btn-ghost btn-sm relative z-10"
          target="_blank"
          rel="noreferrer"
          onClick={(event) => event.stopPropagation()}
        >
          Open files
        </a>
      ) : delivery.turnedOff ? (
        <span className="text-xs text-ink-muted">Link off</span>
      ) : null}
    </span>
  );
}

export function DeliveredFiles({
  shareUrl,
  collectionId,
  linkId,
  active,
  canRevoke,
  description = "Anyone with this link can open the files.",
}: {
  shareUrl: string;
  collectionId: string | null;
  linkId: string | null;
  active: boolean;
  canRevoke: boolean;
  description?: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    if (!collectionId || !linkId) return;
    setError(null);
    setPending(true);
    const res = await fetch(`/api/libraries/${collectionId}/shares`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: linkId }),
    });
    setPending(false);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Could not turn off this link.");
      return;
    }
    router.refresh();
  }

  return (
    <section id="delivered" className="card card-section space-y-2">
      <h2 className="text-sm font-medium text-ink">Delivered files</h2>
      {active ? (
        <>
          <p className="text-sm text-ink-muted">{description}</p>
          <p className="break-all text-sm">
            <a href={shareUrl} className="underline">
              {shareUrl}
            </a>
          </p>
          <div className="flex flex-wrap gap-2">
            <CopyTextButton text={shareUrl} label="Copy link" />
            {canRevoke && collectionId && linkId ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={pending} onClick={() => void revoke()}>
                {pending ? "Turning off…" : "Revoke"}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-sm text-ink-muted">This link is turned off. People with the old link cannot open the files.</p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}
