"use client";

import { useActionState } from "react";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { confirmBeforeSubmit } from "@/app/components/ui/ConfirmDialog";
import { REGION_NAME_MAX, REGIONS_MIGRATION, type Region } from "@/lib/region-rules";
import { addRegionAction, removeRegionAction, renameRegionAction } from "./region-actions";

/**
 * Settings → Library → Regions: the admin's own list, offered next to Facilities on upload links,
 * the public upload form, and Upload. Same feel as Allowed domains. The actions check admin on
 * the server.
 */
export function RegionsPanel({ regions, ready }: { regions: Region[]; ready: boolean }) {
  if (!ready) {
    return (
      <p className="text-sm text-ink-muted">
        Regions are not in the database yet. Apply the {REGIONS_MIGRATION} migration to add, rename, and remove regions.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-muted">
        Uploads can be given one or more regions next to their facilities: on an upload link, on the public upload
        form, and on Upload. Removing a region takes it off every link and file; the files stay.
      </p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {regions.length === 0 ? <li className="px-3 py-2.5 text-sm text-ink-muted">No regions yet.</li> : null}
        {regions.map((region) => (
          <RegionRow key={`${region.id}:${region.name}`} region={region} />
        ))}
      </ul>
      <AddRegion />
    </div>
  );
}

function RegionRow({ region }: { region: Region }) {
  const [renamed, rename] = useActionState(renameRegionAction, null);
  const [removed, remove] = useActionState(removeRegionAction, null);
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
      <form action={rename} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={region.id} />
        <label className="min-w-0 flex-1">
          <span className="sr-only">Name of {region.name}</span>
          <input name="name" defaultValue={region.name} maxLength={REGION_NAME_MAX} required className="field w-full" />
        </label>
        <SubmitButton idle="Rename" pending="Saving…" className="btn btn-secondary btn-xs" />
        <FormResult state={renamed} />
      </form>
      <form
        action={remove}
        onSubmit={(event) =>
          confirmBeforeSubmit(event, {
            title: `Remove the region “${region.name}”?`,
            body: "It is taken off every upload link and file that has it. The files stay.",
            confirmLabel: "Remove region",
            tone: "danger",
          })
        }
      >
        <input type="hidden" name="id" value={region.id} />
        <SubmitButton idle="Remove" pending="Removing…" className="btn btn-ghost btn-xs" />
        <FormResult state={removed} />
      </form>
    </li>
  );
}

function AddRegion() {
  const [state, add] = useActionState(addRegionAction, null);
  return (
    <form action={add} className="flex flex-wrap items-center gap-2">
      <label className="min-w-0 flex-1">
        <span className="sr-only">New region</span>
        <input name="name" placeholder="North Jersey" maxLength={REGION_NAME_MAX} required className="field w-full" />
      </label>
      <SubmitButton idle="Add region" pending="Saving…" />
      <FormResult state={state} />
    </form>
  );
}
