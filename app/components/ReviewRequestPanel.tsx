"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { showToast } from "@/app/components/ui/ToastHost";
import { announceAssetStatus } from "@/app/components/assetStatusEvents";
import { Check, MessageSquare, Send, Undo2, UserCheck } from "lucide-react";
import { PrivacyChecklist, gateFor } from "@/app/components/releases/PrivacyChecklist";
import type { LinkedReleaseView, PrivacyState } from "@/lib/photo-release-rules";
import { REJECTION_REASON_MAX } from "@/lib/rejection-reason";
import { FILE_NAME_MAX, FILE_NAME_REQUIRED, splitFilename } from "@/lib/file-rename-rules";
import {
  REVIEW_COMMENT_MAX,
  REVIEW_MESSAGE_MAX,
  REVIEW_REQUEST_OUTCOME_WORD,
  REVIEW_REQUEST_STATUS_WORD,
  type ReviewRequestRow,
} from "@/lib/review-request-rules";

type Candidate = { id: string; email: string; role: string };

export type ReviewChecklist = {
  state: PrivacyState;
  aiPeople: boolean;
  releases: LinkedReleaseView[];
  today: string;
  /** Approve waits for the checklist (photo releases on and the checklist required). */
  required: boolean;
};

function when(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; error?: string; blockers?: string[] }> {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { error?: string; blockers?: string[] };
    return res.ok ? { ok: true } : { ok: false, error: data.error ?? "Something went wrong. Try again.", blockers: data.blockers };
  } catch {
    return { ok: false, error: "Something went wrong. Try again." };
  }
}

function Thread({ request }: { request: ReviewRequestRow }) {
  if (!request.message && request.comments.length === 0) return null;
  return (
    <ol className="space-y-2 text-sm">
      {request.message ? (
        <li className="rounded-md bg-subtle px-3 py-2">
          <span className="block text-xs text-ink-muted">
            {request.requested_by_email} · {when(request.created_at)}
          </span>
          <span className="whitespace-pre-wrap text-ink">{request.message}</span>
        </li>
      ) : null}
      {request.comments.map((comment) => (
        <li key={comment.id} className="rounded-md bg-subtle px-3 py-2">
          <span className="block text-xs text-ink-muted">
            {comment.author_email} · {when(comment.created_at)}
          </span>
          <span className="whitespace-pre-wrap text-ink">{comment.body}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The Review card on a file's page (decisions of Oct 25, 2026, items 7 and 9). It shows only what
 * the person may do (lib/file-action-rules.ts), and every button calls a route that checks again:
 *
 * - Approve and Send back: Approvers and Admins with the Review queue use PATCH /api/review/[id];
 *   someone asked to review this file uses their request (POST /api/review-requests/[id]). Both run
 *   the same gates (privacy checklist, photo releases, PHI flags).
 * - Feedback: the person asked writes back to whoever asked (and they can reply).
 * - Ask someone to review: Approvers and Admins pick a person; that person gets a bell notice with
 *   a Review button that opens just this file.
 */
export function ReviewRequestPanel({
  assetId,
  me,
  canApprove,
  canReject,
  canAsk,
  canManage,
  viaRequest,
  myRequest,
  requests,
  candidates,
  checklist,
  phiOpen,
  ready,
  filename = "",
  canRename = false,
}: {
  assetId: string;
  me: string;
  canApprove: boolean;
  canReject: boolean;
  /** May ask someone to review (Approver or Admin with the Review queue, file waiting for review). */
  canAsk: boolean;
  /** May withdraw, mark done, and reply on any request (Approver or Admin with the Review queue). */
  canManage: boolean;
  /** Decisions go through this person's own request (they do not have the Review queue). */
  viaRequest: boolean;
  /** The open request asking this person to review this file. */
  myRequest: ReviewRequestRow | null;
  requests: ReviewRequestRow[];
  candidates: Candidate[];
  checklist: ReviewChecklist | null;
  /** An open privacy (PHI) flag: Approve needs "I checked the flagged areas". */
  phiOpen: boolean;
  /** The review request tables exist. */
  ready: boolean;
  /** The file's current name (with its extension). */
  filename?: string;
  /** May rename the file here before deciding (Edit tags; Oct 27, 2026, item 11). */
  canRename?: boolean;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [privacy, setPrivacy] = useState<PrivacyState>(checklist?.state ?? {});
  const [phiChecked, setPhiChecked] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState("");
  const [person, setPerson] = useState("");
  const [message, setMessage] = useState("");
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Rename before deciding (item 11), as on Review: the extension stays the one the file has.
  const { base: savedBase, ext } = splitFilename(filename);
  const [typedName, setTypedName] = useState(savedBase);
  const renaming = canRename && typedName.trim() !== savedBase.trim();
  const nameMissing = canRename && !typedName.trim();

  const decide = canApprove || canReject;
  const gate = checklist ? gateFor(privacy, checklist.aiPeople, checklist.releases, checklist.today) : null;
  const checklistBlocks = Boolean(checklist?.required && gate && !gate.canApprove);
  const phiBlocks = phiOpen && !phiChecked;
  const others = requests.filter((request) => request.id !== myRequest?.id);
  const visible = canManage ? requests : others;

  if (!decide && !canAsk && !myRequest && visible.length === 0) return null;

  async function run(
    work: () => Promise<{ ok: boolean; error?: string; blockers?: string[] }>,
    done: string,
    /** A decision: shown at once (the header too) and taken back if it does not save (item 7). */
    optimistic?: string,
  ) {
    setBusy(true);
    setError(null);
    setNotice(optimistic ? done : null);
    if (optimistic) announceAssetStatus(assetId, optimistic);
    const result = await work();
    setBusy(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong. Try again.";
      setError(message);
      if (optimistic) {
        setNotice(null);
        announceAssetStatus(assetId, null);
        showToast({ text: `Not saved: ${message}`, tone: "danger" });
      }
      return false;
    }
    setNotice(done);
    startTransition(() => router.refresh());
    return true;
  }

  /** Saves only the new name (PATCH /api/assets/[id], Edit tags). */
  const saveName = () => send(`/api/assets/${assetId}`, "PATCH", { filename: typedName.trim() });

  const decision = (action: "approve" | "reject") =>
    run(
      async () => {
        if (nameMissing) return { ok: false, error: FILE_NAME_REQUIRED };
        if (viaRequest && myRequest) {
          // A reviewer's own request does not carry a name: save it first, then decide.
          if (renaming) {
            const saved = await saveName();
            if (!saved.ok) return saved;
          }
          return send(`/api/review-requests/${myRequest.id}`, "POST", {
            action,
            ...(action === "reject" ? { reason } : { phi_checked: phiChecked }),
          });
        }
        // Saved with the decision, in the same request (as on Review).
        return send(`/api/review/${assetId}`, "PATCH", {
          action,
          ...(renaming ? { filename: typedName.trim() } : {}),
          ...(action === "reject" ? { rejection_reason: reason } : { phi_checked: phiChecked }),
        });
      },
      action === "approve" ? (renaming ? "Renamed and approved." : "Approved.") : renaming ? "Renamed and sent back." : "Sent back.",
      action === "approve" ? "approved" : "rejected",
    );

  return (
    <section className="card mx-auto w-full max-w-[1400px] space-y-4 p-4 sm:p-5" aria-labelledby="review-card-heading" data-review-card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="review-card-heading" className="section-title flex items-center gap-2">
          <UserCheck className="h-4 w-4" aria-hidden />
          {myRequest ? "You were asked to review this file" : "Review"}
        </h2>
        {myRequest ? (
          <span className="text-sm text-ink-muted">
            Asked by {myRequest.requested_by_email} · {when(myRequest.created_at)}
          </span>
        ) : null}
      </div>

      {myRequest ? <Thread request={myRequest} /> : null}

      {decide ? (
        <div className="space-y-3">
          {canRename ? (
            <div className="text-sm">
              <label htmlFor={`review-card-name-${assetId}`} className="field-label">
                File name
              </label>
              <div className="mt-1 flex flex-wrap items-stretch gap-2">
                <div className="flex min-w-[14rem] flex-1 items-stretch">
                  <input
                    id={`review-card-name-${assetId}`}
                    type="text"
                    value={typedName}
                    maxLength={FILE_NAME_MAX}
                    onChange={(event) => setTypedName(event.target.value)}
                    aria-invalid={nameMissing || undefined}
                    aria-describedby={`review-card-name-hint-${assetId}`}
                    className={`field min-w-0 flex-1 ${ext ? "rounded-r-none" : ""}`}
                  />
                  {ext ? (
                    <span className="flex items-center rounded-r-md border border-l-0 border-border-strong bg-subtle px-2 text-ink-muted" title="The file type stays the same">
                      {ext}
                    </span>
                  ) : null}
                </div>
                {renaming ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm self-center"
                    disabled={busy || nameMissing}
                    onClick={() => void run(saveName, "Name saved.")}
                  >
                    Save name
                  </button>
                ) : null}
              </div>
              <p id={`review-card-name-hint-${assetId}`} className={`mt-1 text-xs ${nameMissing ? "text-danger" : "text-ink-muted"}`}>
                {nameMissing ? FILE_NAME_REQUIRED : renaming ? "The new name is saved when you approve or send it back." : "The name people see in the Library."}
              </p>
            </div>
          ) : null}
          {checklist ? (
            <PrivacyChecklist
              assetId={assetId}
              state={privacy}
              aiPeople={checklist.aiPeople}
              releases={checklist.releases}
              options={[]}
              today={checklist.today}
              onState={setPrivacy}
              onReleasesChanged={() => startTransition(() => router.refresh())}
              canManageReleases={!viaRequest}
            />
          ) : null}
          {phiOpen ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={phiChecked} onChange={(event) => setPhiChecked(event.target.checked)} />
              <span>I checked the flagged areas (possible private health information)</span>
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {canApprove ? (
              <button
                type="button"
                className="btn btn-success btn-sm"
                disabled={busy || checklistBlocks || phiBlocks || nameMissing}
                title={phiBlocks ? "Check the flagged areas first" : checklistBlocks ? "Complete the privacy checklist first" : undefined}
                onClick={() => void decision("approve")}
              >
                <Check aria-hidden />
                Approve
              </button>
            ) : null}
            {canReject ? (
              <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => setRejectOpen((open) => !open)}>
                <Undo2 aria-hidden />
                Send back
              </button>
            ) : null}
          </div>
          {rejectOpen ? (
            <div className="space-y-2 rounded-lg border border-status-rejected-ring/40 bg-status-rejected-bg/50 p-3">
              <label className="block text-sm">
                <span className="font-medium text-status-rejected-fg">What should be fixed? (required)</span>
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  maxLength={REJECTION_REASON_MAX}
                  rows={3}
                  className="field mt-1 w-full"
                />
              </label>
              <button
                type="button"
                className="btn btn-danger-solid btn-sm"
                disabled={busy || !reason.trim() || nameMissing}
                onClick={() => void decision("reject").then((ok) => ok && setRejectOpen(false))}
              >
                Send back
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {myRequest ? (
        <div className="space-y-2">
          <label className="block text-sm">
            <span className="font-medium text-ink">Feedback to {myRequest.requested_by_email}</span>
            <textarea
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              maxLength={REVIEW_COMMENT_MAX}
              rows={2}
              className="field mt-1 w-full"
              placeholder="Questions or changes, without approving or sending it back"
            />
          </label>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy || !feedback.trim()}
            onClick={() =>
              void run(() => send(`/api/review-requests/${myRequest.id}`, "POST", { action: "comment", text: feedback }), "Feedback sent.").then(
                (ok) => ok && setFeedback(""),
              )
            }
          >
            <MessageSquare aria-hidden />
            Send feedback
          </button>
        </div>
      ) : null}

      {visible.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Review requests</h3>
          <ul className="space-y-3">
            {visible.map((request) => (
              <li key={request.id} className="space-y-2 rounded-lg border border-border p-3" data-review-request={request.status}>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium text-ink">{request.reviewer_email}</span>
                  <span className="badge">
                    {request.status === "open"
                      ? REVIEW_REQUEST_STATUS_WORD.open
                      : request.outcome
                        ? REVIEW_REQUEST_OUTCOME_WORD[request.outcome]
                        : REVIEW_REQUEST_STATUS_WORD[request.status]}
                  </span>
                  <span className="text-xs text-ink-muted">
                    Asked by {request.requested_by_email === me ? "you" : request.requested_by_email} · {when(request.created_at)}
                  </span>
                </p>
                <Thread request={request} />
                {request.status === "open" && canManage ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="min-w-[14rem] flex-1 text-sm">
                      <span className="sr-only">Reply to {request.reviewer_email}</span>
                      <input
                        className="field h-9 w-full"
                        value={replies[request.id] ?? ""}
                        maxLength={REVIEW_COMMENT_MAX}
                        placeholder={`Reply to ${request.reviewer_email}`}
                        onChange={(event) => setReplies((current) => ({ ...current, [request.id]: event.target.value }))}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy || !(replies[request.id] ?? "").trim()}
                      onClick={() =>
                        void run(
                          () => send(`/api/review-requests/${request.id}`, "POST", { action: "comment", text: replies[request.id] }),
                          "Reply sent.",
                        ).then((ok) => ok && setReplies((current) => ({ ...current, [request.id]: "" })))
                      }
                    >
                      Reply
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void run(() => send(`/api/review-requests/${request.id}`, "POST", { action: "done" }), "Marked done.")}
                    >
                      Mark done
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => void run(() => send(`/api/review-requests/${request.id}`, "POST", { action: "withdraw" }), "Withdrawn.")}
                    >
                      Withdraw
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {canAsk ? (
        <form
          className="space-y-2 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => send("/api/review-requests", "POST", { asset_id: assetId, reviewer_user_id: person, message }),
              "Asked. They get a notice with a Review button.",
            ).then((ok) => {
              if (ok) {
                setPerson("");
                setMessage("");
              }
            });
          }}
        >
          <h3 className="text-sm font-semibold text-ink">Ask someone to review this file</h3>
          {!ready ? (
            <p className="text-xs text-ink-muted">Review requests are not in the database yet. Apply 20261025120200_review_requests.sql.</p>
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="field-label">Person</span>
              <select className="field mt-1 h-9 min-w-[16rem]" value={person} onChange={(event) => setPerson(event.target.value)} disabled={!ready}>
                <option value="">Choose a person</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.email} ({candidate.role})
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-[16rem] flex-1 text-sm">
              <span className="field-label">Message (optional)</span>
              <input
                className="field mt-1 h-9 w-full"
                value={message}
                maxLength={REVIEW_MESSAGE_MAX}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="What should they look at?"
              />
            </label>
            <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !person || !ready}>
              <Send aria-hidden />
              Ask to review
            </button>
          </div>
          <p className="field-hint">They can open only this file, approve it, send it back, or send you feedback, until the request closes.</p>
        </form>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
