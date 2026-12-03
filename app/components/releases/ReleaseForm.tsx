"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Facility } from "@/lib/assets";
import type { PhotoRelease } from "@/lib/photo-releases";
import {
  RELEASE_SCOPES,
  SCOPE_LABELS,
  SUBJECT_TYPES,
  SUBJECT_TYPE_LABELS,
  type ReleaseScope,
  type SubjectType,
} from "@/lib/photo-release-rules";
import { sendJson, uploadReleaseFormFile } from "./releaseApi";

type SubjectDraft = {
  key: number;
  full_name: string;
  subject_type: SubjectType;
  is_minor: boolean;
  guardian_name: string;
};

let nextKey = 1;

function blankSubject(): SubjectDraft {
  return { key: nextKey++, full_name: "", subject_type: "resident", is_minor: false, guardian_name: "" };
}

export function ReleaseForm({
  facilities,
  initial,
  today,
  linkAssetId,
  returnTo,
}: {
  facilities: Facility[];
  initial?: PhotoRelease | null;
  today: string;
  linkAssetId?: string | null;
  returnTo?: string | null;
}) {
  const router = useRouter();
  const editing = Boolean(initial);
  const [subjects, setSubjects] = useState<SubjectDraft[]>(() =>
    initial && initial.subjects.length > 0
      ? initial.subjects.map((s) => ({
          key: nextKey++,
          full_name: s.full_name,
          subject_type: s.subject_type,
          is_minor: s.is_minor,
          guardian_name: s.guardian_name ?? "",
        }))
      : [blankSubject()],
  );
  const [facilityId, setFacilityId] = useState(initial?.facility_id ?? "");
  const [signedOn, setSignedOn] = useState(initial?.signed_on ?? "");
  const [expiresOn, setExpiresOn] = useState(initial?.expires_on ?? "");
  const [scopes, setScopes] = useState<ReleaseScope[]>(initial?.scopes ?? []);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function patchSubject(key: number, patch: Partial<SubjectDraft>) {
    setSubjects((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function toggleScope(scope: ReleaseScope) {
    setScopes((cur) => (cur.includes(scope) ? cur.filter((s) => s !== scope) : [...cur, scope]));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const payload = {
      subjects: subjects.map((s) => ({
        full_name: s.full_name,
        subject_type: s.subject_type,
        is_minor: s.is_minor,
        guardian_name: s.is_minor ? s.guardian_name : null,
      })),
      facility_id: facilityId || null,
      signed_on: signedOn,
      expires_on: expiresOn || null,
      scopes,
      notes,
      ...(linkAssetId && !editing ? { link_asset_id: linkAssetId } : {}),
    };
    try {
      if (editing && initial) {
        await sendJson(`/api/releases/${initial.id}`, "PATCH", payload);
        router.push(`/releases/${initial.id}`);
        router.refresh();
        return;
      }
      const data = await sendJson("/api/releases", "POST", payload);
      const id = String(data.id);
      let uploadFailed = false;
      if (file) {
        try {
          await uploadReleaseFormFile(id, file);
        } catch {
          uploadFailed = true;
        }
      }
      router.push(uploadFailed ? `/releases/${id}?upload=failed` : (returnTo ?? `/releases/${id}`));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the release.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <section className="card card-section space-y-4" aria-labelledby="release-people">
        <div>
          <h2 id="release-people" className="section-title">
            People pictured
          </h2>
          <p className="field-hint">Everyone this signed form covers. Minors need the parent or guardian who signed.</p>
        </div>
        <ul className="space-y-3">
          {subjects.map((s, i) => (
            <li key={s.key} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto]">
              <label className="block text-sm">
                <span className="field-label">Full name</span>
                <input
                  value={s.full_name}
                  onChange={(e) => patchSubject(s.key, { full_name: e.target.value })}
                  className="field mt-1 w-full"
                  maxLength={200}
                  required={i === 0}
                  autoComplete="off"
                />
              </label>
              <label className="block text-sm">
                <span className="field-label">Who</span>
                <select
                  value={s.subject_type}
                  onChange={(e) => patchSubject(s.key, { subject_type: e.target.value as SubjectType })}
                  className="field mt-1 w-full"
                >
                  {SUBJECT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {SUBJECT_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-end gap-3">
                <label className="flex h-9 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={s.is_minor}
                    onChange={(e) => patchSubject(s.key, { is_minor: e.target.checked })}
                    className="h-4 w-4"
                  />
                  Minor
                </label>
                {subjects.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setSubjects((list) => list.filter((x) => x.key !== s.key))}
                    className="btn btn-ghost btn-sm"
                    aria-label={`Remove person ${i + 1}`}
                  >
                    <Trash2 aria-hidden />
                  </button>
                ) : null}
              </div>
              {s.is_minor ? (
                <label className="block text-sm sm:col-span-3">
                  <span className="field-label">Parent or guardian who signed</span>
                  <input
                    value={s.guardian_name}
                    onChange={(e) => patchSubject(s.key, { guardian_name: e.target.value })}
                    className="field mt-1 w-full"
                    maxLength={200}
                    required
                    autoComplete="off"
                  />
                </label>
              ) : null}
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => setSubjects((list) => [...list, blankSubject()])}
          className="btn btn-secondary btn-sm"
        >
          <Plus aria-hidden />
          Add person
        </button>
      </section>

      <section className="card card-section grid gap-4 sm:grid-cols-3" aria-label="Release details">
        <label className="block text-sm">
          <span className="field-label">Facility</span>
          <select value={facilityId} onChange={(e) => setFacilityId(e.target.value)} className="field mt-1 w-full">
            <option value="">No facility</option>
            {facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="field-label">Signed date</span>
          <input
            type="date"
            value={signedOn}
            max={today}
            onChange={(e) => setSignedOn(e.target.value)}
            className="field mt-1 w-full"
            required
          />
        </label>
        <label className="block text-sm">
          <span className="field-label">Expiry date (optional)</span>
          <input
            type="date"
            value={expiresOn}
            min={signedOn || undefined}
            onChange={(e) => setExpiresOn(e.target.value)}
            className="field mt-1 w-full"
          />
          <span className="field-hint mt-1 block">Leave empty for no expiry. Not valid from this date on.</span>
        </label>
        <fieldset className="sm:col-span-3">
          <legend className="field-label">Scope of use the person agreed to</legend>
          <div className="mt-2 flex flex-wrap gap-4">
            {RELEASE_SCOPES.map((scope) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={scopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                  className="h-4 w-4"
                />
                {SCOPE_LABELS[scope]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block text-sm sm:col-span-3">
          <span className="field-label">Notes (optional)</span>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            maxLength={2000}
            className="field mt-1 w-full"
            placeholder="Form version, who collected it, limits on use. No medical details."
          />
        </label>
        {!editing ? (
          <label className="block text-sm sm:col-span-3">
            <span className="field-label">Signed form (PDF, JPEG, PNG, or WebP, up to 4 MB)</span>
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="field mt-1 w-full"
            />
            <span className="field-hint mt-1 block">
              Stored privately. Only approvers and admins can open it, through a link that expires after a minute.
            </span>
          </label>
        ) : null}
      </section>

      {error ? (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {busy ? "Saving…" : editing ? "Save release" : "Create release"}
        </button>
        <button type="button" onClick={() => router.back()} className="btn btn-secondary">
          Cancel
        </button>
      </div>
    </form>
  );
}
