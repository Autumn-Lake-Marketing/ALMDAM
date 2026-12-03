"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CopyTextButton } from "@/app/components/requests/CopyTextButton";
import { DELIVERABLE_KINDS, DELIVERABLE_KIND_LABELS, INTENDED_USES, INTENDED_USE_LABELS } from "@/lib/asset-request-rules";

export function AssetRequestForm({
  mode,
  facilities = [],
  presetFacilityName = null,
  token,
  initialTitle = "",
  releasesOn = false,
}: {
  mode: "staff" | "public";
  facilities?: readonly { id: string; name: string }[];
  presetFacilityName?: string | null;
  token?: string;
  initialTitle?: string;
  releasesOn?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusPath, setStatusPath] = useState<string | null>(null);
  const [gaveEmail, setGaveEmail] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    const kinds = fd.getAll("deliverable_kinds").map(String);
    fd.delete("deliverable_kinds");
    fd.set("deliverable_kinds", kinds.join(","));
    const intended = INTENDED_USES.filter((item) => fd.get(`use_${item}`) === "on");
    for (const item of INTENDED_USES) fd.delete(`use_${item}`);
    fd.set("intended_uses", intended.join(","));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(mode === "public" ? `/api/r/${token}` : "/api/requests", {
        method: "POST",
        body: fd,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; href?: string; statusPath?: string };
      if (!res.ok || !data.statusPath && mode === "public") {
        if (!res.ok) {
          setError(data.error ?? "Could not submit this request.");
          setBusy(false);
          return;
        }
      }
      if (mode === "public" && data.statusPath) {
        setGaveEmail(Boolean(String(fd.get("requester_email") ?? "").trim()));
        setStatusPath(data.statusPath);
        setBusy(false);
        return;
      }
      if (data.href) {
        router.push(data.href);
        return;
      }
      setError(data.error ?? "Could not submit this request.");
      setBusy(false);
    } catch {
      setError("Could not submit this request.");
      setBusy(false);
    }
  }

  if (statusPath) {
    const absolute = typeof window !== "undefined" ? `${window.location.origin}${statusPath}` : statusPath;
    return (
      <div className="card card-section space-y-3">
        <h2 className="text-lg font-semibold text-ink">Request received</h2>
        <p className="text-sm text-ink-muted">
          {gaveEmail
            ? "We'll update this page. No email is sent — bookmark the link."
            : "Bookmark this page to check the status."}
        </p>
        <p className="break-all text-sm font-medium text-ink">{absolute}</p>
        <CopyTextButton text={absolute} label="Copy status link" />
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="card card-section space-y-4">
      <label className="block text-sm">
        <span className="field-label">What you need</span>
        <input
          name="title"
          required
          maxLength={160}
          defaultValue={initialTitle.slice(0, 160)}
          className="field mt-1 w-full"
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Type</span>
        <select name="deliverable_kinds" required multiple className="field mt-1 w-full" size={DELIVERABLE_KINDS.length}>
          {DELIVERABLE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {DELIVERABLE_KIND_LABELS[kind]}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-ink-muted">Choose at least one. Hold Ctrl or Command to select more than one.</span>
      </label>
      <label className="block text-sm">
        <span className="field-label">Details</span>
        <textarea name="details" maxLength={4000} rows={4} className="field mt-1 w-full" />
      </label>
      {mode === "staff" ? (
        <label className="block text-sm">
          <span className="field-label">Facility</span>
          <select name="facility_id" className="field mt-1 w-full" defaultValue="">
            <option value="">No facility</option>
            {facilities.map((facility) => (
              <option key={facility.id} value={facility.id}>
                {facility.name}
              </option>
            ))}
          </select>
        </label>
      ) : presetFacilityName ? (
        <p className="text-sm text-ink-muted">Facility: {presetFacilityName}</p>
      ) : null}
      <label className="block text-sm">
        <span className="field-label">Due date</span>
        <input type="date" name="due_on" className="field mt-1 w-full max-w-xs" />
      </label>
      <label className="block text-sm">
        <span className="field-label">Reference file (optional)</span>
        <input type="file" name="example" accept="image/jpeg,image/png,image/webp,application/pdf" className="mt-1 block w-full text-sm" />
        <span className="mt-1 block text-ink-muted">
          Attach something that shows what you want — a past flyer, a screenshot or a rough sketch. Only staff can see it.
        </span>
      </label>
      {releasesOn ? (
        <fieldset className="text-sm">
          <legend className="field-label">Will this include identifiable residents?</legend>
          <div className="mt-2 flex flex-wrap gap-4">
            {[
              ["no", "No"],
              ["yes", "Yes"],
              ["unsure", "Not sure"],
            ].map(([value, label]) => (
              <label key={value} className="flex items-center gap-2">
                <input type="radio" name="identifiable_residents" value={value} defaultChecked={value === "no"} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <input type="hidden" name="identifiable_residents" value="no" />
      )}
      <fieldset className="text-sm">
        <legend className="field-label">Intended use</legend>
        <div className="mt-2 flex flex-wrap gap-4">
          {INTENDED_USES.map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input type="checkbox" name={`use_${value}`} />
              {INTENDED_USE_LABELS[value]}
            </label>
          ))}
        </div>
      </fieldset>
      {mode === "public" ? (
        <>
          <label className="block text-sm">
            <span className="field-label">Your name (optional)</span>
            <input name="requester_name" maxLength={120} autoComplete="name" className="field mt-1 w-full" />
          </label>
          <label className="block text-sm">
            <span className="field-label">Email (optional)</span>
            <input type="email" name="requester_email" autoComplete="email" className="field mt-1 w-full" />
            <span className="mt-1 block text-ink-muted">Used only to remind you to check this page. No email is sent.</span>
          </label>
          <label className="absolute -left-[9999px] h-px w-px overflow-hidden" aria-hidden="true">
            Company website
            <input name="company_website" tabIndex={-1} autoComplete="off" />
          </label>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? "Sending…" : "Submit request"}
      </button>
    </form>
  );
}
