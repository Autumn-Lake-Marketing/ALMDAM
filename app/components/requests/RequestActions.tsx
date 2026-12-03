"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FulfilDialog } from "@/app/components/requests/FulfilDialog";

export function RequestActions({
  requestId,
  status,
  assignee,
  assignees,
  due,
  notes,
  closed,
  requestType,
  collections,
  passwordEnabled,
  loginEnabled,
  shareLinksOn,
  requesterEmail = null,
}: {
  requestId: string;
  status: string;
  assignee: string | null;
  assignees: readonly { email: string }[];
  due: string | null;
  notes: string | null;
  closed: boolean;
  requestType: "asset" | "access";
  collections: readonly { id: string; name: string }[];
  passwordEnabled: boolean;
  loginEnabled: boolean;
  shareLinksOn: boolean;
  requesterEmail?: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decline, setDecline] = useState("");

  async function save(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/requests/${requestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not update this request.");
        setBusy(false);
        return;
      }
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not update this request.");
      setBusy(false);
    }
  }

  const known = assignees.some((person) => person.email === assignee);
  const options = known || !assignee ? assignees : [{ email: assignee }, ...assignees];

  return (
    <div className="space-y-4">
      <div id="fulfil">
        {closed ? null : requestType === "access" ? (
          <FulfilDialog
            mode="access"
            requestId={requestId}
            collections={collections}
            passwordEnabled={passwordEnabled}
            loginEnabled={loginEnabled}
            requesterEmail={requesterEmail}
            shareLinksOn={shareLinksOn}
          />
        ) : shareLinksOn ? (
          <FulfilDialog
            requestId={requestId}
            collections={collections}
            passwordEnabled={passwordEnabled}
            loginEnabled={loginEnabled}
          />
        ) : (
          <p className="text-sm text-ink-muted">Share links are turned off, so this request cannot be fulfilled with a link.</p>
        )}
      </div>
      <form
        className="card overflow-hidden"
        onSubmit={(event) => {
          event.preventDefault();
          const fd = new FormData(event.currentTarget);
          void save({
            status: String(fd.get("status") ?? ""),
            assignee_email: String(fd.get("assignee_email") ?? ""),
            due_on: String(fd.get("due_on") ?? ""),
            internal_notes: String(fd.get("internal_notes") ?? ""),
          });
        }}
      >
        <div className="card-header">
          <h2 className="section-title">Who is on this</h2>
        </div>
        <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
        <label className="text-sm">
          <span className="field-label">Status</span>
          <select name="status" defaultValue={status} className="field mt-1 w-full" disabled={closed || busy}>
            <option value="new">New</option>
            <option value="in_progress">In progress</option>
            {status === "fulfilled" ? <option value="fulfilled">Fulfilled</option> : null}
            {status === "declined" ? <option value="declined">Declined</option> : null}
          </select>
        </label>
        <label className="text-sm">
          <span className="field-label">Assignee</span>
          <select name="assignee_email" defaultValue={assignee ?? ""} className="field mt-1 w-full" disabled={closed || busy}>
            <option value="">Unassigned</option>
            {options.map((person) => (
              <option key={person.email} value={person.email}>
                {person.email}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="field-label">Due date</span>
          <input type="date" name="due_on" defaultValue={due ?? ""} className="field mt-1 w-full" disabled={closed || busy} />
        </label>
        <label className="text-sm sm:col-span-2">
          <span className="field-label">Internal notes</span>
          <textarea
            name="internal_notes"
            defaultValue={notes ?? ""}
            rows={3}
            maxLength={4000}
            className="field mt-1 w-full"
            disabled={closed || busy}
          />
          <span className="mt-1 block text-ink-muted">Staff only. Not shown to the requester.</span>
        </label>
        {closed ? null : (
          <div className="sm:col-span-2">
            <button type="submit" className="btn btn-secondary btn-sm w-full sm:w-auto" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        )}
        </div>
      </form>
      {closed ? null : (
        <div className="card overflow-hidden">
          <div className="card-header">
            <h2 className="section-title">Decline</h2>
          </div>
          <div className="space-y-3 p-4 sm:p-5">
          <label className="block text-sm">
            <span className="field-label">Reason</span>
            <textarea
              value={decline}
              onChange={(event) => setDecline(event.target.value)}
              rows={2}
              maxLength={2000}
              className="field mt-1 w-full"
            />
          </label>
          <button
            type="button"
            className="btn btn-danger btn-sm w-full sm:w-auto"
            disabled={busy || !decline.trim()}
            onClick={() => void save({ status: "declined", decline_reason: decline.trim() })}
          >
            Decline
          </button>
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
