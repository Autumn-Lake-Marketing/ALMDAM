"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/app/components/ui/Modal";
import { GUEST_ACCESS_LEVEL_LABEL, GUEST_ACCESS_MESSAGE_MAX } from "@/lib/guest-access-request-rules";
import type { GuestShareLevel } from "@/lib/guest-share-rules";

type Outcome = { asked: number; skipped: { id: string; reason: string }[]; href: string | null };

/**
 * A Guest asks to see files clean, or clean with downloads (batch 10-28, item 3), from a file's page
 * (one file) or the Library's selection bar (several). One request goes to the people who answer
 * requests; the Guest gets a bell notice with the answer and can follow it under My requests.
 */
export function GuestAccessDialog({
  assetIds,
  names,
  defaultLevel = "viewer",
  onClose,
  onSent,
}: {
  assetIds: readonly string[];
  /** File names by id, to explain skipped files. */
  names?: ReadonlyMap<string, string>;
  defaultLevel?: GuestShareLevel;
  onClose: () => void;
  /** Called once the request is saved (for example to clear a selection). */
  onSent?: () => void;
}) {
  const router = useRouter();
  const [level, setLevel] = useState<GuestShareLevel>(defaultLevel);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const groupId = useId();
  const count = assetIds.length;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/requests/guest-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ asset_ids: assetIds, level, message: message.trim() || null }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        ok?: string[];
        failed?: { id: string; reason: string }[];
        href?: string | null;
      };
      if (!res.ok) {
        setError(data.error ?? "Could not send your request.");
        return;
      }
      setOutcome({ asked: data.ok?.length ?? 0, skipped: data.failed ?? [], href: data.href ?? null });
      if ((data.ok?.length ?? 0) > 0) {
        onSent?.();
        router.refresh();
      }
    } catch {
      setError("Could not send your request.");
    } finally {
      setBusy(false);
    }
  }

  const noun = count === 1 ? "this file" : `these ${count} files`;
  return (
    <Modal
      title="Request access"
      description={`Ask an approver to let you see ${noun} without the watermark.`}
      onClose={onClose}
    >
      {outcome ? (
        <div className="space-y-3 text-sm">
          <p role="status" className={outcome.asked > 0 ? "text-success" : "text-ink"}>
            {outcome.asked > 0
              ? `Sent. You asked for ${outcome.asked === 1 ? "1 file" : `${outcome.asked} files`}. You'll get a notice when an approver answers.`
              : "Nothing was sent."}
          </p>
          {outcome.skipped.length > 0 ? (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-ink-muted">
              {outcome.skipped.map((row) => (
                <li key={row.id}>
                  <span className="font-medium text-ink">{names?.get(row.id) ?? (count === 1 ? "This file" : "A file")}</span>: {row.reason}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            {outcome.href ? (
              <Link href={outcome.href} className="btn btn-secondary btn-sm">
                See my request
              </Link>
            ) : null}
            <button type="button" className="btn btn-primary btn-sm" onClick={onClose} data-autofocus>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <fieldset aria-labelledby={groupId} className="space-y-2">
            <legend id={groupId} className="field-label">
              What do you need?
            </legend>
            {(["viewer", "full"] as const).map((value) => (
              <label key={value} className="flex cursor-pointer items-start gap-2 rounded-lg border border-border px-3 py-2 has-[:checked]:border-primary has-[:checked]:bg-primary-tint">
                <input
                  type="radio"
                  name="guest-access-level"
                  value={value}
                  checked={level === value}
                  onChange={() => setLevel(value)}
                  className="mt-0.5"
                  data-autofocus={level === value ? true : undefined}
                />
                <span>
                  <span className="block font-medium text-ink">{GUEST_ACCESS_LEVEL_LABEL[value]}</span>
                  <span className="block text-xs text-ink-muted">
                    {value === "viewer" ? "No watermark. No downloads." : "No watermark, and you can download it."}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="block">
            <span className="field-label">Message (optional)</span>
            <textarea
              className="field mt-1 w-full"
              rows={3}
              maxLength={GUEST_ACCESS_MESSAGE_MAX}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="What you need it for, or a deadline."
            />
          </label>
          <p className="text-xs text-ink-muted">Restricted and expired files stay watermarked even if your request is approved.</p>
          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || count === 0}>
              {busy ? "Sending…" : count === 1 ? "Send request" : `Request ${count} files`}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
