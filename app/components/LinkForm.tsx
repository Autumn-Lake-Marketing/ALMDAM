"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { FacilityMultiSelect, RegionMultiSelect } from "@/app/components/FacilityPicker";
import { TagChipPick } from "@/app/components/TagChipPick";
import { TagInput } from "@/app/components/TagInput";
import { tagFieldValue, tagsWithTyped } from "@/lib/tag-input-rules";
import type { Facility } from "@/lib/assets";

const field = "field mt-1 w-full";

const MIME_OPTIONS = [
  { id: "image", label: "Images" },
  { id: "video", label: "Videos" },
  { id: "application", label: "Documents / other" },
  { id: "text", label: "Text" },
] as const;

export type LinkFormValues = {
  name: string;
  active: boolean;
  expires_at: string | null;
  instructions: string | null;
  auto_tags: string[];
  require_name: boolean;
  require_email: boolean;
  require_creator: boolean;
  auto_approve: boolean;
  shared_gallery: boolean;
  allowed_mime_prefixes: string[];
  max_file_size_bytes: number | null;
  max_file_count: number | null;
  preset_tags: string[];
  access_mode: "open" | "password" | "invite_only";
  has_password: boolean;
  invite_emails: string[];
  facilityIds: string[];
  /** Regions (Settings → Library → Regions); missing reads as none. */
  regionIds?: string[];
  collectionIds: string[];
  core: boolean;
};

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function bytesToMb(bytes: number | null): string {
  if (bytes == null) return "";
  return String(Math.round(bytes / (1024 * 1024)));
}

export function LinkForm({
  facilities,
  regions = [],
  collections = [],
  existingTags = [],
  initial,
  linkId,
}: {
  facilities: Facility[];
  /** The admin-kept Region list. The field shows only when there is one (or the link has some). */
  regions?: Facility[];
  collections?: { id: string; name: string }[];
  existingTags?: string[];
  initial?: LinkFormValues;
  linkId?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facilityIds, setFacilityIds] = useState<string[]>(initial?.facilityIds ?? []);
  const [regionIds, setRegionIds] = useState<string[]>(initial?.regionIds ?? []);
  const [collectionIds, setCollectionIds] = useState<string[]>(initial?.collectionIds ?? []);
  const [mimes, setMimes] = useState<string[]>(initial?.allowed_mime_prefixes ?? []);
  const [autoTags, setAutoTags] = useState<string[]>(initial?.auto_tags ?? []);
  const [autoInput, setAutoInput] = useState("");
  const [presetTags, setPresetTags] = useState<string[]>(initial?.preset_tags ?? []);
  const [presetInput, setPresetInput] = useState("");
  const [accessMode, setAccessMode] = useState<"open" | "password" | "invite_only">(
    initial?.access_mode ?? "open",
  );
  const [advancedOpen, setAdvancedOpen] = useState(
    Boolean(
      initial &&
        (initial.require_name ||
          initial.require_email ||
          initial.require_creator ||
          initial.auto_approve ||
          initial.shared_gallery ||
          initial.allowed_mime_prefixes.length > 0 ||
          initial.max_file_size_bytes != null ||
          initial.max_file_count != null ||
          initial.preset_tags.length > 0 ||
          initial.access_mode !== "open" ||
          initial.has_password ||
          initial.invite_emails.length > 0 ||
          initial.collectionIds.length > 0 ||
          initial.core),
    ),
  );

  function toggleMime(id: string) {
    setMimes((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  function togglePreset(tag: string) {
    setPresetTags((cur) =>
      cur.some((t) => t.toLowerCase() === tag.toLowerCase())
        ? cur.filter((t) => t.toLowerCase() !== tag.toLowerCase())
        : [...cur, tag],
    );
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = String(fd.get("name") ?? "").trim();
    if (!name) {
      setError("Name is required.");
      return;
    }
    const expiresRaw = String(fd.get("expires_at") ?? "").trim();
    const sizeMb = String(fd.get("max_file_size_mb") ?? "").trim();
    const countRaw = String(fd.get("max_file_count") ?? "").trim();
    const password = String(fd.get("password") ?? "");
    const payload: Record<string, unknown> = {
      name,
      active: fd.get("active") === "on",
      expires_at: expiresRaw ? new Date(expiresRaw).toISOString() : null,
      instructions: String(fd.get("instructions") ?? "").trim() || null,
      // Chips plus a tag still being typed (nothing typed is lost); the route splits on commas.
      auto_tags: tagFieldValue(autoTags, autoInput),
      facility_ids: facilityIds,
      region_ids: regionIds,
      collection_ids: collectionIds,
      core: fd.get("core") === "on",
      require_name: fd.get("require_name") === "on",
      require_email: fd.get("require_email") === "on",
      require_creator: fd.get("require_creator") === "on",
      auto_approve: fd.get("auto_approve") === "on",
      shared_gallery: fd.get("shared_gallery") === "on",
      allowed_mime_prefixes: mimes,
      max_file_size_mb: sizeMb ? Number(sizeMb) : null,
      max_file_count: countRaw ? Number(countRaw) : null,
      // A preset tag still being typed is kept (nothing typed is lost).
      preset_tags: tagsWithTyped(presetTags, presetInput),
      access_mode: accessMode,
      invite_emails:
        accessMode === "invite_only"
          ? String(fd.get("invite_emails") ?? "")
          : (initial?.invite_emails ?? []),
    };
    if (password.trim()) payload.password = password;

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(linkId ? `/api/links/${linkId}` : "/api/links", {
        method: linkId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not save link.");
      router.push("/admin/links");
      router.refresh();
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Could not save link.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-5 p-5 sm:p-6">
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}

      <label className="block text-sm">
        <span className="field-label">Name</span>
        <input type="text" name="name" required defaultValue={initial?.name ?? ""} className={field} />
      </label>

      <label className="block text-sm">
        <span className="field-label">Expiry (optional)</span>
        <input
          type="datetime-local"
          name="expires_at"
          defaultValue={toLocalInput(initial?.expires_at ?? null)}
          className={field}
        />
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="active" defaultChecked={initial?.active ?? true} />
        Active
      </label>

      <label className="block text-sm">
        <span className="field-label">Instructions (shown on the public page)</span>
        <textarea name="instructions" rows={3} defaultValue={initial?.instructions ?? ""} className={field} />
      </label>

      <label className="block text-sm">
        <span className="field-label">Auto facilities</span>
        <FacilityMultiSelect
          facilities={facilities}
          value={facilityIds}
          onChange={setFacilityIds}
          placeholder="None"
        />
      </label>

      {regions.length > 0 || regionIds.length > 0 ? (
        <label className="block text-sm">
          <span className="field-label">Auto regions</span>
          <RegionMultiSelect regions={regions} value={regionIds} onChange={setRegionIds} placeholder="None" />
          <span className="field-hint mt-1 block">Every upload through this link gets these regions. Admins keep the list in Settings → Library.</span>
        </label>
      ) : null}

      <label className="block text-sm">
        <span className="field-label">Auto tags</span>
        <TagInput
          tags={autoTags}
          input={autoInput}
          onChange={(tags, input) => {
            setAutoTags(tags);
            setAutoInput(input);
          }}
        />
        <span className="field-hint mt-1 block">
          Applied to every upload. For a visitor pick-from-list, open Advanced → Preset tags.
        </span>
      </label>

      <details
        className="group rounded-lg border border-border bg-subtle/60 p-4"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-ink">
          Advanced
          <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="mt-4 space-y-5 border-t border-border pt-4">
          <fieldset className="text-sm">
            <legend className="field-label">Access</legend>
            <div className="mt-2 space-y-2">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="access_mode"
                  value="open"
                  checked={accessMode === "open"}
                  onChange={() => setAccessMode("open")}
                />
                Open (anyone with the URL)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="access_mode"
                  value="password"
                  checked={accessMode === "password"}
                  onChange={() => setAccessMode("password")}
                />
                Password
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="access_mode"
                  value="invite_only"
                  checked={accessMode === "invite_only"}
                  onChange={() => setAccessMode("invite_only")}
                />
                Invite-only (email allowlist)
              </label>
            </div>
          </fieldset>

          {accessMode === "password" && (
            <label className="block text-sm">
              <span className="field-label">
                {initial?.has_password ? "New password (leave blank to keep current)" : "Password"}
              </span>
              <input
                type="password"
                name="password"
                autoComplete="new-password"
                required={!initial?.has_password}
                className={field}
              />
            </label>
          )}

          {accessMode === "invite_only" && (
            <label className="block text-sm">
              <span className="field-label">Allowed emails (one per line or comma-separated)</span>
              <textarea
                name="invite_emails"
                rows={4}
                defaultValue={(initial?.invite_emails ?? []).join("\n")}
                placeholder="name@example.com"
                className={field}
              />
            </label>
          )}

          <fieldset className="rounded-lg border border-border bg-surface p-3">
            <legend className="eyebrow px-1">Preset tags</legend>
            <p className="field-hint">
              Type a tag and press Enter, or pick from the library list below. Visitors see these as
              optional chips under Advanced options on the public drop — not applied unless they choose them.
            </p>
            <TagInput
              tags={presetTags}
              input={presetInput}
              ariaLabel="Preset tags"
              onChange={(tags, input) => {
                setPresetTags(tags);
                setPresetInput(input);
              }}
            />
            <TagChipPick options={existingTags} value={presetTags} onToggle={togglePreset} />
          </fieldset>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="require_name" defaultChecked={initial?.require_name ?? false} />
            Require name
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="require_email" defaultChecked={initial?.require_email ?? false} />
            Require email
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="require_creator" defaultChecked={initial?.require_creator ?? false} className="mt-0.5" />
            <span>
              Require who made this
              <span className="mt-0.5 block text-ink-muted">
                Visitors always see &ldquo;Who made this?&rdquo;. Off: it is optional, and a blank answer credits the person sending the files.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="auto_approve" defaultChecked={initial?.auto_approve ?? false} className="mt-0.5" />
            <span>
              Auto-approve uploads
              <span className="mt-0.5 block text-ink-muted">
                While the photo-release checklist is on, these uploads stay in Review instead.
              </span>
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="shared_gallery" defaultChecked={initial?.shared_gallery ?? false} />
            Shared gallery (visitors see this link&apos;s uploads)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="core" defaultChecked={initial?.core ?? false} />
            Branding (each drop becomes a Branding kit)
          </label>

          <label className="block text-sm">
            <span className="field-label">Collections</span>
            <FacilityMultiSelect
              facilities={collections}
              value={collectionIds}
              onChange={setCollectionIds}
              placeholder="None"
            />
            <span className="field-hint mt-1 block">
              New uploads attach to all selected collections.
            </span>
          </label>

          <fieldset className="text-sm">
            <legend className="field-label">Allowed file types (none = any)</legend>
            <div className="mt-2 flex flex-wrap gap-3">
              {MIME_OPTIONS.map((opt) => (
                <label key={opt.id} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={mimes.includes(opt.id)}
                    onChange={() => toggleMime(opt.id)}
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="block text-sm">
            <span className="field-label">Max file size (MB, blank = up to 100 GB)</span>
            <input
              type="number"
              name="max_file_size_mb"
              min={1}
              max={102400}
              step={1}
              defaultValue={bytesToMb(initial?.max_file_size_bytes ?? null)}
              className={field}
            />
          </label>

          <label className="block text-sm">
            <span className="field-label">Max files per upload (blank = 50)</span>
            <input
              type="number"
              name="max_file_count"
              min={1}
              step={1}
              defaultValue={initial?.max_file_count ?? ""}
              className={field}
            />
          </label>

        </div>
      </details>

      <div className="flex justify-end gap-2 border-t border-border pt-4">
        <Link href="/admin/links" className="btn btn-secondary">
          Cancel
        </Link>
        <button type="submit" disabled={busy} className="btn btn-primary">
          {busy ? "Saving…" : linkId ? "Save link" : "Create link"}
        </button>
      </div>
    </form>
  );
}
