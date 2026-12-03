"use client";

import type { Facility } from "@/lib/assets";
import { FacilityMultiSelect } from "@/app/components/FacilityPicker";
import { ENRICHMENT_FIELDS, type EnrichmentDraft } from "@/app/components/reviewEnrichment";
import { TagInput } from "@/app/components/TagInput";

export function EnrichmentFields({
  facilities,
  draft,
  onChange,
  facilityEmptyLabel,
  facilityOptions,
}: {
  facilities: Facility[];
  draft: EnrichmentDraft;
  onChange: (next: EnrichmentDraft) => void;
  facilityEmptyLabel: string;
  /** Extra options such as Unassigned for the bulk bar. */
  facilityOptions?: Facility[];
}) {
  const options = facilityOptions ?? facilities;
  return (
    <div className="flex flex-wrap gap-2">
      {ENRICHMENT_FIELDS.map((field) => {
        if (field.key === "facility") {
          return (
            <label key={field.key} className="min-w-[10rem] flex-1 text-sm">
              <span className="field-label">{field.label}</span>
              <FacilityMultiSelect
                facilities={options}
                value={draft.facilityIds}
                onChange={(facilityIds) => onChange({ ...draft, facilityIds })}
                placeholder={facilityEmptyLabel}
              />
            </label>
          );
        }
        return (
          <label key={field.key} className="min-w-[12rem] flex-[2] text-sm">
            <span className="field-label">{field.label}</span>
            <TagInput
              tags={draft.tags}
              input={draft.tagInput}
              onChange={(tags, tagInput) => onChange({ ...draft, tags, tagInput })}
            />
          </label>
        );
      })}
    </div>
  );
}
