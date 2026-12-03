"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, Lock, UserPlus, Users, X } from "lucide-react";
import type { CollectionAccessState, CollectionPersonOption } from "@/lib/collection-access";
import { PersonSearch } from "@/app/components/PersonSearch";
import { GUEST_SHARE_LINE } from "@/lib/guest-share-rules";
import {
  COLLECTION_ACCESS_NOT_READY,
  COLLECTION_GUEST_LEVEL_HINT,
  COLLECTION_LEVEL_HINT,
  COLLECTION_LEVEL_LABEL,
  VISIBILITY_LABEL,
  type CollectionLevel,
  type CollectionVisibility,
} from "@/lib/collection-access-rules";
import { ROLE_WORD } from "@/lib/access-grant-rules";

type Notice = { ok: boolean; text: string } | null;

/**
 * Collections → Edit → Access (admins): who can see this collection, the people and facilities
 * added to it (Viewer or Full access), and who can open it right now. Every change is saved at
 * once, logged, and applies on that person's next click.
 */
export function CollectionAccessPanel({
  collectionId,
  state,
  facilities,
}: {
  collectionId: string;
  state: CollectionAccessState;
  facilities: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [picked, setPicked] = useState<CollectionPersonOption | null>(null);
  const [level, setLevel] = useState<CollectionLevel>("viewer");
  const [facilityId, setFacilityId] = useState("");
  // Bumped after a person is added, so the search box starts empty again.
  const [searchKey, setSearchKey] = useState(0);
  const headingId = useId();
  const personLabelId = useId();
  const added = state.members.map((member) => member.userId);
  const facilityOptions = facilities.filter((facility) => !state.facilities.some((row) => row.facilityId === facility.id));

  async function save(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/collections/${collectionId}/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: data.error ?? "Could not save that change." });
        return false;
      }
      setNotice({ ok: true, text: data.message ?? "Saved" });
      router.refresh();
      return true;
    } catch {
      setNotice({ ok: false, text: "Could not save that change." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const everyoneCount = state.general.count;
  const facilityPeople = state.facilities.reduce((sum, row) => sum + row.people, 0);

  return (
    <section className="card max-w-2xl space-y-5 p-5" aria-labelledby={headingId}>
      <div className="space-y-1">
        <h2 id={headingId} className="flex items-center gap-2 text-base font-semibold text-ink">
          <Lock className="h-4 w-4 text-ink-muted" aria-hidden />
          Who can see this
        </h2>
        <p className="text-sm text-ink-muted">
          Admins always see every collection. People you add here can open it even without View Collections. Share and
          gallery links for people outside ALMDAM work the same either way.
        </p>
      </div>

      {!state.ready ? (
        <p className="alert alert-warning px-3 py-1.5 text-sm" role="status">
          {COLLECTION_ACCESS_NOT_READY}
        </p>
      ) : null}

      <fieldset className="space-y-2" disabled={busy || !state.ready}>
        <legend className="field-label">Who can see this</legend>
        {(["everyone", "members"] as const satisfies readonly CollectionVisibility[]).map((value) => (
          <label key={value} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name={`visibility-${collectionId}`}
              value={value}
              checked={state.visibility === value}
              onChange={() => void save({ action: "visibility", visibility: value })}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium text-ink">{VISIBILITY_LABEL[value]}</span>
              <span className="block text-xs text-ink-muted">
                {value === "everyone"
                  ? "Everyone who has View Collections, plus the people and facilities added below."
                  : "Only the people and facilities added below, plus admins."}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Users className="h-4 w-4 text-ink-muted" aria-hidden />
          People added
        </h3>
        {state.members.length === 0 ? (
          <p className="text-sm text-ink-muted">Nobody has been added yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {state.members.map((member) => (
              <li key={member.userId} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{member.displayName ?? member.email}</span>
                  <span className="block truncate text-xs text-ink-muted">
                    {member.displayName ? `${member.email} · ` : ""}
                    {ROLE_WORD[member.role]}
                    {member.active ? "" : " · Deactivated"}
                  </span>
                  {member.role === "guest" && member.counts ? (
                    <span className="block text-xs text-ink-muted">
                      {GUEST_SHARE_LINE}. {COLLECTION_GUEST_LEVEL_HINT[member.level]}
                    </span>
                  ) : null}
                  {member.counts ? null : (
                    <span className="block text-xs text-ink-muted">This account is deactivated, so this gives nothing.</span>
                  )}
                </span>
                <label className="sr-only" htmlFor={`level-${member.userId}`}>
                  Access for {member.displayName ?? member.email}
                </label>
                <select
                  id={`level-${member.userId}`}
                  className="field w-36"
                  value={member.level}
                  disabled={busy || !state.ready || !member.counts}
                  onChange={(e) => void save({ action: "person", user_id: member.userId, level: e.target.value })}
                >
                  <option value="viewer">{COLLECTION_LEVEL_LABEL.viewer}</option>
                  <option value="full">{COLLECTION_LEVEL_LABEL.full}</option>
                </select>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy || !state.ready}
                  onClick={() => void save({ action: "person", user_id: member.userId, level: "none" })}
                >
                  <X aria-hidden />
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2 rounded-lg border border-border bg-subtle/60 p-3">
          <p id={personLabelId} className="field-label flex items-center gap-1.5">
            <UserPlus className="h-4 w-4 text-ink-muted" aria-hidden />
            Add a person
          </p>
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-[14rem] flex-1">
              <PersonSearch
                key={searchKey}
                searchUrl={(q) => `/api/collections/${collectionId}/access/people?q=${encodeURIComponent(q)}`}
                labelledBy={personLabelId}
                picked={picked}
                exclude={added}
                disabled={busy || !state.ready}
                onPick={setPicked}
              />
            </div>
            <label className="sr-only" htmlFor={`new-level-${collectionId}`}>
              Access for the new person
            </label>
            <select
              id={`new-level-${collectionId}`}
              className="field w-36"
              value={level}
              disabled={busy || !state.ready}
              onChange={(e) => setLevel(e.target.value === "full" ? "full" : "viewer")}
            >
              <option value="viewer">{COLLECTION_LEVEL_LABEL.viewer}</option>
              <option value="full">{COLLECTION_LEVEL_LABEL.full}</option>
            </select>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !state.ready || !picked}
              onClick={async () => {
                if (!picked) return;
                if (await save({ action: "person", user_id: picked.id, level })) {
                  setPicked(null);
                  setSearchKey((n) => n + 1);
                }
              }}
            >
              Add
            </button>
          </div>
          {picked?.role === "guest" ? (
            <p className="field-hint">
              {GUEST_SHARE_LINE}. {COLLECTION_LEVEL_LABEL.viewer}: {COLLECTION_GUEST_LEVEL_HINT.viewer}{" "}
              {COLLECTION_LEVEL_LABEL.full}: {COLLECTION_GUEST_LEVEL_HINT.full} Everything else stays watermarked.
            </p>
          ) : (
            <p className="field-hint">
              {COLLECTION_LEVEL_LABEL.viewer}: {COLLECTION_LEVEL_HINT.viewer} {COLLECTION_LEVEL_LABEL.full}:{" "}
              {COLLECTION_LEVEL_HINT.full} Guests: {COLLECTION_GUEST_LEVEL_HINT.viewer.toLowerCase()} with Viewer, downloads
              with Full access.
            </p>
          )}
        </div>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Building2 className="h-4 w-4 text-ink-muted" aria-hidden />
          Facilities added
        </h3>
        <p className="text-sm text-ink-muted">
          Everyone whose profile facility is one of these can open the collection as a Viewer. Admins set a person&apos;s
          facility in Admin, Access.
        </p>
        {state.facilities.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {state.facilities.map((row) => (
              <li key={row.facilityId} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{row.name}</span>
                  <span className="block text-xs text-ink-muted">
                    {row.people} {row.people === 1 ? "person" : "people"} · {COLLECTION_LEVEL_LABEL.viewer}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={busy || !state.ready}
                  onClick={() => void save({ action: "facility", facility_id: row.facilityId, level: "none" })}
                >
                  <X aria-hidden />
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`facility-${collectionId}`}>
            Facility to add
          </label>
          <select
            id={`facility-${collectionId}`}
            className="field min-w-[14rem] flex-1"
            value={facilityId}
            disabled={busy || !state.ready || facilityOptions.length === 0}
            onChange={(e) => setFacilityId(e.target.value)}
          >
            <option value="">Choose a facility</option>
            {facilityOptions.map((facility) => (
              <option key={facility.id} value={facility.id}>
                {facility.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !state.ready || !facilityId}
            onClick={async () => {
              if (await save({ action: "facility", facility_id: facilityId, level: "viewer" })) setFacilityId("");
            }}
          >
            Add facility
          </button>
        </div>
      </div>

      <div className="space-y-2 border-t border-border pt-4 text-sm">
        <h3 className="text-sm font-semibold text-ink">Who can open it now</h3>
        <ul className="list-inside list-disc space-y-1 text-ink">
          <li>
            Admins ({state.admins}): every collection, with full access.
          </li>
          {state.visibility === "everyone" ? (
            <li>
              Everyone with View Collections ({everyoneCount} {everyoneCount === 1 ? "person" : "people"}).
              {state.general.names.length > 0 ? (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-ink-muted">Show names</summary>
                  <p className="mt-1 text-xs text-ink-muted">
                    {state.general.names.join(", ")}
                    {everyoneCount > state.general.names.length ? `, and ${everyoneCount - state.general.names.length} more` : ""}
                  </p>
                </details>
              ) : null}
            </li>
          ) : (
            <li>Nobody else through View Collections: this collection is limited to the people and facilities added.</li>
          )}
          <li>
            People added: {state.members.filter((member) => member.counts && member.level === "full").length} with Full access,{" "}
            {state.members.filter((member) => member.counts && member.level === "viewer").length} as Viewer.
          </li>
          {state.facilities.length > 0 ? (
            <li>
              Facilities: {facilityPeople} {facilityPeople === 1 ? "person" : "people"} at {state.facilities.length}{" "}
              {state.facilities.length === 1 ? "facility" : "facilities"}, as Viewer.
            </li>
          ) : null}
        </ul>
      </div>

      {state.events.length > 0 ? (
        <details className="border-t border-border pt-4 text-sm">
          <summary className="cursor-pointer font-semibold text-ink">Recent changes</summary>
          <ul className="mt-2 space-y-1">
            {state.events.map((event, index) => (
              <li key={`${event.at}-${index}`} className="text-ink-muted">
                <span className="text-ink">{event.words}</span> · {event.actor} · {new Date(event.at).toLocaleString()}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-muted">Every change is also in Activity.</p>
        </details>
      ) : null}

      <p aria-live="polite" className={notice ? (notice.ok ? "text-sm text-success" : "text-sm text-danger") : "sr-only"}>
        {notice?.text ?? ""}
      </p>
    </section>
  );
}
