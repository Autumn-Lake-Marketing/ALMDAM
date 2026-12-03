"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import { AccessEnds, AccessExpiryPicker, expiresField, NEVER_EXPIRES, type AccessExpiryValue } from "@/app/components/ui/AccessExpiryPicker";
import type { GuestAccessFileView } from "@/lib/guest-access-request-rules";

/**
 * A guest's access request on the request page (batch 10-28, item 3): every file with what the guest
 * asked for, Approve or Deny per file, or Approve all / Deny all for the files still waiting. Each
 * answer is saved at once (POST /api/requests/[id]/files); approving shares the file with the guest,
 * for as long as "Access lasts" says (Never by default; Oct 29, 2026, item 5).
 */
export function GuestAccessReview({
  requestId,
  guest,
  files,
  editable,
}: {
  requestId: string;
  guest: string;
  files: GuestAccessFileView[];
  /** People who work the queue; everyone else sees the answers only. */
  editable: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [expiry, setExpiry] = useState<AccessExpiryValue>(NEVER_EXPIRES);
  const pending = files.filter((file) => file.decision === "pending");

  async function send(body: Record<string, unknown>) {
    const approving = body.all === "approve" || (Array.isArray(body.decisions) && body.decisions.some((d: { decision?: string }) => d.decision === "approve"));
    const expires = expiresField(expiry);
    if (approving && !expires) {
      setMessage({ ok: false, text: "Choose the last day of access, or pick another length." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/requests/${requestId}/files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...(note.trim() ? { reason: note.trim() } : {}), ...(approving ? { expires } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        approved?: string[];
        denied?: string[];
        failed?: { id: string; reason: string }[];
      };
      if (!res.ok) {
        setMessage({ ok: false, text: data.error ?? "Could not save that answer." });
        return;
      }
      const failed = data.failed ?? [];
      const names = new Map(files.map((file) => [file.assetId, file.filename]));
      const parts = [
        data.approved?.length ? `${data.approved.length} approved` : "",
        data.denied?.length ? `${data.denied.length} denied` : "",
      ].filter(Boolean);
      setMessage(
        failed.length > 0
          ? { ok: false, text: `${parts.join(", ") || "Nothing changed"}. Not shared: ${failed.map((row) => `${names.get(row.id) ?? "a file"} (${row.reason})`).join("; ")}` }
          : { ok: true, text: `Saved: ${parts.join(", ")}.` },
      );
      router.refresh();
    } catch {
      setMessage({ ok: false, text: "Could not save that answer." });
    } finally {
      setBusy(false);
    }
  }

  async function all(decision: "approve" | "deny") {
    const n = pending.length;
    const ok = await confirmDialog({
      title: decision === "approve" ? `Approve ${n === 1 ? "this file" : `all ${n} files`}?` : `Deny ${n === 1 ? "this file" : `all ${n} files`}?`,
      body:
        decision === "approve"
          ? `${guest} will see ${n === 1 ? "it" : "them"} without a watermark, with downloads where they asked for them, ${expiry.choice === "never" ? "with no end date" : "until the end you chose"}. Restricted and expired files stay watermarked.`
          : `${guest} keeps seeing ${n === 1 ? "it" : "them"} with a watermark. They get a notice with your note, if you wrote one.`,
      confirmLabel: decision === "approve" ? "Approve" : "Deny",
      tone: decision === "approve" ? "primary" : "danger",
    });
    if (ok) await send({ all: decision });
  }

  return (
    <section className="card card-section space-y-4" aria-labelledby="guest-access-heading">
      <div>
        <h2 id="guest-access-heading" className="section-title">
          Files asked for
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          {editable
            ? `${guest} is a guest: they see every file with a watermark and can't download. Approving a file lets them see it clean, and download it if they asked for that. Restricted and expired files stay watermarked even after you approve.`
            : "Approved files show without the watermark for you, with downloads where you asked for them. Restricted and expired files stay watermarked even when approved."}
        </p>
      </div>
      {editable && pending.length > 0 ? (
        <div className="space-y-1">
          <AccessExpiryPicker value={expiry} onChange={setExpiry} disabled={busy} />
          <p className="text-xs text-ink-muted">Applies to every file you approve here. After that, the file goes back to the watermark for {guest}.</p>
        </div>
      ) : null}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {files.map((file) => (
          <li key={file.assetId} className="flex flex-wrap items-center gap-3 px-3 py-3 sm:flex-nowrap">
            <Link href={`/assets/${file.assetId}`} className="block h-14 w-14 shrink-0 overflow-hidden rounded-md bg-subtle">
              {file.thumb ? (
                // eslint-disable-next-line @next/next/no-img-element -- signed picture from the server
                <img src={file.thumb} alt="" className="h-full w-full object-cover" loading="lazy" />
              ) : null}
            </Link>
            <div className="min-w-0 flex-1">
              <Link href={`/assets/${file.assetId}`} className="block truncate text-sm font-medium text-ink hover:underline">
                {file.filename}
              </Link>
              <p className="text-xs text-ink-muted">
                Asked: {file.asked}
                {file.current ? ` · ${file.current}` : ""}
              </p>
              {file.note ? <p className="mt-0.5 text-xs font-medium text-primary-strong">{file.note}</p> : null}
              {file.access === "live" ? (
                <p className="mt-0.5 text-xs text-ink-muted">
                  Access: {file.accessEnds ? <AccessEnds expiresAt={file.accessEnds} lower /> : "no end date"}
                </p>
              ) : file.access === "ended" ? (
                <p className="mt-0.5 text-xs text-ink-muted">Access ended. The file is watermarked again.</p>
              ) : null}
            </div>
            {file.decision === "pending" ? (
              editable ? (
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    className="btn btn-success btn-sm"
                    disabled={busy}
                    onClick={() => void send({ decisions: [{ asset_id: file.assetId, decision: "approve" }] })}
                  >
                    <Check aria-hidden />
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void send({ decisions: [{ asset_id: file.assetId, decision: "deny" }] })}
                  >
                    <X aria-hidden />
                    Deny
                  </button>
                </div>
              ) : (
                <span className="badge shrink-0">Waiting</span>
              )
            ) : (
              <span className={`badge shrink-0 ${file.decision === "approved" ? "text-success" : "text-danger"}`}>
                {file.decided ?? (file.decision === "approved" ? "Approved" : "Denied")}
              </span>
            )}
          </li>
        ))}
      </ul>
      {editable && pending.length > 0 ? (
        <div className="space-y-3 border-t border-border pt-4">
          <label className="block text-sm">
            <span className="field-label">Note to {guest} (optional)</span>
            <textarea
              className="field mt-1 w-full"
              rows={2}
              maxLength={2000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Shown with the answer, for example why a file was denied."
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-success btn-sm" disabled={busy} onClick={() => void all("approve")}>
              {pending.length === 1 ? "Approve" : `Approve all ${pending.length}`}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void all("deny")}>
              {pending.length === 1 ? "Deny" : `Deny all ${pending.length}`}
            </button>
          </div>
        </div>
      ) : null}
      {message ? (
        <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-success" : "text-danger"}`}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
