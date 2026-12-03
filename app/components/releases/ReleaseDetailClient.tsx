"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Ban, FileText, Link2Off, Pencil, Trash2, Upload } from "lucide-react";
import type { Facility } from "@/lib/assets";
import type { PhotoRelease, ReleaseAsset as StoredReleaseAsset } from "@/lib/photo-releases";
import type { WithMedia } from "@/lib/media";
import { SUBJECT_TYPE_LABELS, formatScopes } from "@/lib/photo-release-rules";
import { AssetImage } from "@/app/components/AssetPreview";
import { AssetPicker } from "@/app/components/AssetPicker";
import { StatusPill } from "@/app/components/ui/StatusPill";
import type { AssetStatus } from "@/lib/assets";
import { ReleaseForm } from "./ReleaseForm";
import { ReleaseStatusPill, formatDay } from "./ReleaseStatusPill";

type ReleaseAsset = WithMedia<StoredReleaseAsset>;
import { linkRelease, sendJson, unlinkRelease, uploadReleaseFormFile } from "./releaseApi";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";

function formatBytes(n: number | null): string {
  if (n == null) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function ReleaseDetailClient({
  release,
  assets,
  facilities,
  today,
  isAdmin,
  uploadFailed,
}: {
  release: PhotoRelease;
  assets: ReleaseAsset[];
  facilities: Facility[];
  today: string;
  isAdmin: boolean;
  uploadFailed: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(uploadFailed ? "The release was saved, but the signed form did not upload. Try again below." : null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [reason, setReason] = useState("");
  const revoked = release.status === "revoked";
  const linkable = release.status === "active";

  function refresh() {
    startTransition(() => router.refresh());
  }

  async function run(work: () => Promise<string | null>) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const message = await work();
      if (message) setNote(message);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function onFormFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await run(async () => {
      await uploadReleaseFormFile(release.id, file);
      return "Signed form saved.";
    });
  }

  async function revoke() {
    await run(async () => {
      const data = await sendJson(`/api/releases/${release.id}/revoke`, "POST", { reason });
      setRevokeOpen(false);
      const n = Number(data.restricted ?? 0);
      return `Release revoked. ${n} linked ${n === 1 ? "asset was" : "assets were"} restricted.`;
    });
  }

  async function remove() {
    const ok = await confirmDialog({
      title: "Delete this release?",
      body: "The release and its signed form are deleted. This cannot be undone.",
      confirmLabel: "Delete release",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await sendJson(`/api/releases/${release.id}`, "DELETE");
      router.push("/releases");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete.");
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          Editing details. Moving the expiry date into the past restricts linked assets right away.
        </p>
        <ReleaseForm facilities={facilities} initial={release} today={today} />
        <button type="button" onClick={() => setEditing(false)} className="link text-sm">
          Stop editing
        </button>
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0 space-y-6">
        {error ? (
          <p role="alert" className="alert alert-danger">
            {error}
          </p>
        ) : null}
        {note ? (
          <p role="status" className="alert alert-success">
            {note}
          </p>
        ) : null}

        <section className="card" aria-labelledby="release-people-heading">
          <div className="card-header">
            <h2 id="release-people-heading" className="section-title">
              People pictured
            </h2>
            <span className="badge">{release.subjects.length}</span>
          </div>
          <ul className="divide-y divide-border">
            {release.subjects.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 px-5 py-3 text-sm">
                <span className="font-medium text-ink">{s.full_name}</span>
                <span className="badge">{SUBJECT_TYPE_LABELS[s.subject_type] ?? s.subject_type}</span>
                {s.is_minor ? (
                  <span className="badge">Minor · signed by {s.guardian_name}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        <section className="card" aria-labelledby="release-assets-heading">
          <div className="card-header">
            <h2 id="release-assets-heading" className="section-title">
              Linked assets
            </h2>
            <span className="badge">{assets.length}</span>
          </div>
          {assets.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">No assets linked yet.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 xl:grid-cols-4">
              {assets.map((a) => (
                <li key={a.id} className="overflow-hidden rounded-lg border border-border bg-surface">
                  <Link href={`/assets/${a.id}`} className="relative block">
                    <AssetImage
                      src={a.media.grid}
                      alt={a.filename}
                      className="aspect-[4/3] w-full"
                    />
                    <StatusPill status={a.status as AssetStatus} className="absolute left-2 top-2 shadow-card" />
                  </Link>
                  <div className="flex items-center gap-1 border-t border-border px-2 py-1.5">
                    <span className="min-w-0 flex-1 truncate text-xs" title={a.filename}>
                      {a.filename}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(async () => {
                        await unlinkRelease(release.id, a.id);
                        return "Unlinked.";
                      })}
                      className="btn btn-ghost btn-xs"
                      aria-label={`Unlink ${a.filename}`}
                      title="Unlink"
                    >
                      <Link2Off aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {linkable ? (
            <div className="border-t border-border p-4">
              <AssetPicker
                label="Link an asset (any status)"
                status="any"
                excludeIds={assets.map((a) => a.id)}
                onPick={(picked) =>
                  run(async () => {
                    await linkRelease(release.id, picked.id);
                    return `Linked ${picked.filename}.`;
                  })
                }
              />
            </div>
          ) : (
            <p className="border-t border-border px-5 py-3 text-sm text-ink-muted">
              This release is {release.status}; it cannot be linked to more assets.
            </p>
          )}
        </section>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-[var(--header-h)] lg:self-start">
        <section className="card card-section space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ReleaseStatusPill release={release} status={release.status} today={today} />
            {!revoked ? (
              <button type="button" onClick={() => setEditing(true)} className="btn btn-secondary btn-sm">
                <Pencil aria-hidden />
                Edit
              </button>
            ) : null}
          </div>
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-ink-muted">Facility</dt>
            <dd>{release.facility_name ?? "—"}</dd>
            <dt className="text-ink-muted">Signed</dt>
            <dd className="tabular-nums">{formatDay(release.signed_on)}</dd>
            <dt className="text-ink-muted">Expires</dt>
            <dd className="tabular-nums">{release.expires_on ? formatDay(release.expires_on) : "No expiry"}</dd>
            <dt className="text-ink-muted">Scope of use</dt>
            <dd>{formatScopes(release.scopes)}</dd>
            {release.notes ? (
              <>
                <dt className="text-ink-muted">Notes</dt>
                <dd className="whitespace-pre-wrap">{release.notes}</dd>
              </>
            ) : null}
            <dt className="text-ink-muted">Created</dt>
            <dd>
              <span className="tabular-nums">{formatDay(release.created_at)}</span> · {release.created_by}
            </dd>
            <dt className="text-ink-muted">Updated</dt>
            <dd className="tabular-nums">{formatDay(release.updated_at)}</dd>
          </dl>
          {revoked ? (
            <div className="alert alert-danger space-y-1">
              <p>
                <span className="font-semibold">Revoked</span> {formatDay(release.revoked_at)} by {release.revoked_by}
              </p>
              <p className="whitespace-pre-wrap">{release.revoke_reason}</p>
            </div>
          ) : null}
        </section>

        <section className="card card-section space-y-3" aria-labelledby="release-form-heading">
          <h2 id="release-form-heading" className="section-title flex items-center gap-2">
            <FileText className="h-4 w-4 text-ink-muted" aria-hidden />
            Signed form
          </h2>
          {release.has_form ? (
            <>
              <p className="text-sm">
                <span className="font-medium text-ink">{release.form_filename}</span>
                <span className="block text-xs text-ink-muted">
                  {formatBytes(release.form_size_bytes)} · uploaded {formatDay(release.form_uploaded_at)} by{" "}
                  {release.form_uploaded_by}
                </span>
              </p>
              <a
                href={`/api/releases/${release.id}/form`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                Open signed form
              </a>
              <p className="field-hint">Opens a private link that expires after one minute.</p>
            </>
          ) : (
            <p className="alert alert-warning">
              No signed form on file. Review cannot count this release as “on file” until it is uploaded.
            </p>
          )}
          {!revoked ? (
            <label className={`btn btn-secondary btn-sm cursor-pointer ${busy ? "pointer-events-none opacity-60" : ""}`}>
              <Upload aria-hidden />
              {release.has_form ? "Replace signed form" : "Upload signed form"}
              <input
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={onFormFile}
                className="sr-only"
                disabled={busy}
              />
            </label>
          ) : null}
        </section>

        {!revoked ? (
          <section className="card card-section space-y-3" aria-labelledby="release-revoke-heading">
            <h2 id="release-revoke-heading" className="section-title">
              Revoke
            </h2>
            <p className="text-sm text-ink-muted">
              Every linked asset becomes Restricted right away: no downloads and no share links. Revoking stops future
              use in the library. It does not recall printed or already-published copies.
            </p>
            {revokeOpen ? (
              <div className="space-y-2">
                <label className="block text-sm">
                  <span className="field-label">Reason (required)</span>
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    rows={3}
                    maxLength={2000}
                    autoFocus
                    className="field mt-1 w-full"
                    placeholder="e.g. Resident withdrew consent by phone on Oct 3."
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={revoke}
                    disabled={busy || !reason.trim()}
                    className="btn btn-danger-solid btn-sm"
                  >
                    <Ban aria-hidden />
                    Revoke release
                  </button>
                  <button type="button" onClick={() => setRevokeOpen(false)} className="btn btn-secondary btn-sm">
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setRevokeOpen(true)} className="btn btn-danger btn-sm">
                <Ban aria-hidden />
                Revoke…
              </button>
            )}
          </section>
        ) : null}

        {isAdmin && release.linked_asset_count === 0 ? (
          <section className="card card-section space-y-2">
            <button type="button" onClick={remove} disabled={busy} className="btn btn-ghost btn-sm text-danger">
              <Trash2 aria-hidden />
              Delete release
            </button>
            <p className="field-hint">Only for releases that were never linked to an asset. Otherwise revoke.</p>
          </section>
        ) : null}
        {isPending ? <p className="text-sm text-ink-muted">Refreshing…</p> : null}
      </aside>
    </div>
  );
}
