"use client";

import { useActionState, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { APP_ROLES, type AppRole } from "@/lib/auth-rules";
import { SETTINGS, settingsFormId, type SettingsSectionId } from "@/lib/settings-registry";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { FormResult } from "@/app/components/ui/SubmitButton";
import { Switch } from "@/app/components/ui/Switch";
import { updateFeatureFlags } from "./actions";
import { confirmLeaveSettings, setSettingsFormDirty } from "./settings-dirty";
import { useRouter } from "next/navigation";

type DraftValue = {
  flags: Record<string, boolean>;
  bypass: AppRole;
  setFlag: (id: string, value: boolean) => void;
  setBypass: (role: AppRole) => void;
  formId: string;
  dirty: boolean;
  pending: boolean;
  discard: () => void;
};

const DraftContext = createContext<DraftValue | null>(null);

function useDraft(): DraftValue {
  const value = useContext(DraftContext);
  if (!value) throw new Error("Setting controls must sit inside a settings section.");
  return value;
}

export function SettingsDraft({
  section,
  flags,
  bypass,
  children,
}: {
  section: SettingsSectionId;
  flags: Record<string, boolean>;
  bypass: AppRole;
  children: ReactNode;
}) {
  const formId = settingsFormId(section);
  const [state, formAction, pending] = useActionState(updateFeatureFlags, null);
  const [draftFlags, setDraftFlags] = useState(flags);
  const [draftBypass, setDraftBypass] = useState(bypass);
  const leaving = useRef(false);
  const router = useRouter();

  const flagChanges = useMemo(() => {
    return SETTINGS.filter(
      (entry) => entry.section === section && entry.kind === "flag" && draftFlags[entry.id] !== flags[entry.id],
    );
  }, [draftFlags, flags, section]);
  const bypassEntry = SETTINGS.find((entry) => entry.id === "asset_expiry_bypass_role" && entry.section === section);
  const bypassChanged = Boolean(bypassEntry) && draftBypass !== bypass;
  const dirty = flagChanges.length > 0 || bypassChanged;

  useEffect(() => {
    setSettingsFormDirty(dirty);
    return () => setSettingsFormDirty(false);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = "";
    }
    function onClick(event: MouseEvent) {
      if (leaving.current) return;
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      // A new tab does not leave this page.
      if (anchor.target === "_blank" || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      // Hold the click, ask in ALMDAM's own dialog (item 5), then go there if the person agrees.
      event.preventDefault();
      event.stopPropagation();
      void confirmLeaveSettings().then((ok) => {
        if (!ok) return;
        leaving.current = true;
        router.push(`${url.pathname}${url.search}${url.hash}`);
      });
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, router]);

  const discard = () => {
    setDraftFlags(flags);
    setDraftBypass(bypass);
  };

  return (
    <DraftContext.Provider
      value={{
        flags: draftFlags,
        bypass: draftBypass,
        formId,
        dirty,
        pending,
        discard,
        setFlag: (id, value) => setDraftFlags((current) => ({ ...current, [id]: value })),
        setBypass: setDraftBypass,
      }}
    >
      {children}
      <form
        id={formId}
        action={formAction}
        onSubmit={() => {
          leaving.current = true;
        }}
      >
        <input type="hidden" name="_section" value={section} />
        {dirty ? (
          <div className="sticky bottom-0 z-20 mt-4 border-t border-border bg-surface/95 px-1 py-3 backdrop-blur">
            <p className="text-sm font-medium text-ink">Unsaved changes</p>
            <ul className="mt-1 space-y-1 text-sm text-ink-muted">
              {flagChanges.map((entry) => {
                const on = draftFlags[entry.id] === true;
                return (
                  <li key={entry.id}>
                    {entry.label} → {on ? "On" : entry.offNote ? `Off: ${entry.offNote}` : "Off"}
                  </li>
                );
              })}
              {bypassChanged && bypassEntry ? (
                <li>
                  {bypassEntry.label} → {draftBypass[0].toUpperCase() + draftBypass.slice(1)}
                </li>
              ) : null}
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <SaveActions placement="bottom" />
              <FormResult state={state} />
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border px-1 pt-3">
            <SaveActions placement="bottom" />
            <p className="text-sm text-ink-muted">No unsaved changes.</p>
            <FormResult state={state} />
          </div>
        )}
      </form>
    </DraftContext.Provider>
  );
}

/**
 * Discard and Save changes for a settings section. The top copy (next to the section title) and
 * the bottom copy (end of the form) submit the same form through `form=`, read the same draft,
 * and share the action's pending state, so they are always enabled, disabled, and busy together.
 */
export function SaveActions({ placement }: { placement: "top" | "bottom" }) {
  const draft = useDraft();
  const { dirty, pending } = draft;
  return (
    <div className="flex flex-wrap items-center gap-2" data-settings-save={placement}>
      {dirty ? (
        <button type="button" className="btn btn-ghost" onClick={draft.discard} disabled={pending}>
          Discard
        </button>
      ) : null}
      <button
        type="submit"
        form={draft.formId}
        className="btn btn-primary"
        disabled={!dirty || pending}
        aria-busy={pending}
        title={dirty ? undefined : "No unsaved changes"}
      >
        {pending ? <span className="btn-spinner" aria-hidden /> : null}
        {pending ? "Saving…" : "Save changes"}
      </button>
    </div>
  );
}

export function SettingControl({
  id,
  kind,
  label,
  description,
  helpId,
  parentFlagId,
  parentLabel,
  readOnly,
  note,
}: {
  id: string;
  kind: "flag" | "string" | "boolean";
  label: string;
  description: string;
  helpId: string;
  parentFlagId?: string;
  parentLabel?: string;
  readOnly?: boolean;
  note?: string;
}) {
  const draft = useDraft();
  const parentOff = parentFlagId ? draft.flags[parentFlagId] === false : false;
  const locked = Boolean(readOnly) || parentOff;
  const labelId = `setting-label-${id}`;
  const descriptionId = `setting-help-${id}`;
  const describedBy = description ? descriptionId : undefined;
  const checked = draft.flags[id] === true;

  return (
    <div className={`flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between ${locked ? "opacity-70" : ""}`}>
      <div className="min-w-0">
        <p id={labelId} className="flex items-center gap-1 font-medium text-ink">
          {label}
          <InfoTip id={helpId} label={`About ${label}`} />
        </p>
        {description ? (
          <p id={descriptionId} className="mt-0.5 text-sm text-ink-muted">
            {description}
          </p>
        ) : null}
        {parentOff && parentLabel && !readOnly ? (
          <p className="field-hint mt-1">Turn on {parentLabel} first.</p>
        ) : null}
        {note ? <p className="field-hint mt-1">{note}</p> : null}
      </div>
      {kind === "string" && id === "asset_expiry_bypass_role" ? (
        <>
          {locked ? <input type="hidden" name={id} value={draft.bypass} form={draft.formId} /> : null}
          <label className="shrink-0">
            <span className="sr-only">{label}</span>
            <select
              name={locked ? undefined : id}
              form={draft.formId}
              className="field w-full sm:w-40"
              value={draft.bypass}
              disabled={locked}
              onChange={(event) => draft.setBypass(event.target.value as AppRole)}
              aria-describedby={describedBy}
            >
              {APP_ROLES.filter((role) => role !== "guest").map((role) => (
                <option key={role} value={role}>
                  {role[0].toUpperCase() + role.slice(1)}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <Switch
          name={id}
          form={draft.formId}
          checked={checked}
          disabled={locked}
          onChange={(value) => {
            if (!locked) draft.setFlag(id, value);
          }}
          labelledBy={labelId}
          describedBy={describedBy}
        />
      )}
    </div>
  );
}
