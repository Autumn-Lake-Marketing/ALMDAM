"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Contact, Copy, Download, FileText, IdCard, ImagePlus, Mail, Mails, X } from "lucide-react";
import { showToast } from "@/app/components/ui/ToastHost";
import {
  buildTemplate,
  signatureClipboardHtml,
  signaturePlainText,
  type BuiltTemplate,
  type TemplateArt,
  type TemplateLogo,
} from "@/lib/brand-template-html";
import {
  CORPORATE_CHOICE,
  EMPTY_PERSON,
  ENVELOPE_STYLES,
  FACILITY_CONTACT_FIELDS,
  TEMPLATE_ITEMS,
  plainLabel,
  templateFilename,
  templateItem,
  type EnvelopeStyle,
  type FacilityContactField,
  type PersonFields,
  type TemplateItemId,
} from "@/lib/brand-template-rules";
import type { FacilityPrintDetails } from "@/lib/facility-details-rules";

export type StudioFacility = {
  id: string;
  name: string;
  needsReview: boolean;
  linked: boolean;
};

type Context = {
  facility: FacilityPrintDetails | null;
  place: string;
  needsReview: boolean;
  missing: string[];
  /** Office, fax, and website a business card starts with. */
  defaults: Record<FacilityContactField, string>;
  logo: TemplateLogo | null;
  logoChoices: { id: string; label: string }[];
  logoId: string | null;
  logoProblem: string | null;
};

const ITEM_ICON: Record<TemplateItemId, typeof FileText> = {
  letterhead: FileText,
  "business-card": Contact,
  envelope: Mails,
  "email-signature": Mail,
  "name-tag": IdCard,
};

type Download = { format: "pdf" | "png"; marks?: boolean; side?: "front" | "back" };

function downloadKey(d: Download): string {
  return [d.format, d.marks ? "marks" : "", d.side ?? ""].join(":");
}

function isFacilityField(id: string): id is FacilityContactField {
  return FACILITY_CONTACT_FIELDS.some((f) => f === id);
}

const field = "field mt-1 w-full";

/** Shrinks a chosen photo in the browser (longest side 900 px, JPEG) so the download request stays small. */
async function shrinkPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function saveBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** Template markup in a shadow root, so app styles never touch it. Fonts come from the page's @font-face. */
function TemplatePreview({ built, busy }: { built: BuiltTemplate; busy: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const css =
      built.kind === "print"
        ? `:host{display:block}.sheet{background:#fff;box-shadow:0 1px 2px rgb(0 0 0/.12),0 8px 24px rgb(0 0 0/.12);line-height:0}.sheet svg{display:block;width:100%;height:auto}`
        : `:host{display:block}.sheet{background:#fff;padding:16px;overflow-x:auto;box-shadow:0 1px 2px rgb(0 0 0/.12),0 8px 24px rgb(0 0 0/.12)}`;
    const pages =
      built.kind === "print"
        ? built.pages.length > 1
          ? built.pages.map((p) => `<figure><figcaption>${p.label}</figcaption><div class="sheet">${p.svg}</div></figure>`).join("")
          : `<div class="sheet">${built.svg}</div>`
        : `<div class="sheet">${built.html}</div>`;
    const multi = `figure{margin:0 0 20px}figure:last-child{margin-bottom:0}figcaption{font:600 12px/16px system-ui,sans-serif;color:#6b6659;margin:0 0 6px}`;
    root.innerHTML = `<style>${css}${multi}</style>${pages}`;
  }, [built]);
  const maxWidth = built.kind === "print" ? (built.widthPt > 400 ? "40rem" : "36rem") : "100%";
  return (
    <div className="relative mx-auto" style={{ maxWidth }} aria-busy={busy}>
      <div ref={hostRef} />
      {busy ? (
        <div className="absolute inset-0 flex items-center justify-center bg-surface/60">
          <span className="btn-spinner" aria-hidden />
          <span className="sr-only">Updating preview</span>
        </div>
      ) : null}
    </div>
  );
}

function FacilityCombobox({
  options,
  value,
  onChange,
}: {
  options: { id: string; name: string; hint?: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const selected = options.find((o) => o.id === value) ?? null;
  const q = query.trim().toLowerCase();
  const filtered = q ? options.filter((o) => o.name.toLowerCase().includes(q)) : options;

  function choose(id: string) {
    onChange(id);
    setQuery("");
    setOpen(false);
  }

  return (
    <div className="relative mt-1">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && filtered[active] ? `${listId}-${filtered[active].id}` : undefined}
        aria-label="Facility"
        className="field w-full"
        placeholder={selected ? selected.name : "Search facilities"}
        value={open ? query : (selected?.name ?? "")}
        autoComplete="off"
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(filtered.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const pick = filtered[active];
            if (pick) choose(pick.id);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open ? (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-border bg-surface py-1 text-sm shadow-pop"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-ink-muted">No match</li>
          ) : (
            filtered.map((o, i) => (
              <li
                key={o.id}
                id={`${listId}-${o.id}`}
                role="option"
                aria-selected={o.id === value}
                className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 ${
                  i === active ? "bg-subtle" : ""
                } ${o.id === value ? "font-semibold text-ink" : "text-ink"}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(o.id);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="truncate">{o.name}</span>
                {o.hint ? <span className="shrink-0 text-xs text-ink-muted">{o.hint}</span> : null}
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

export function BrandTemplateStudio({
  facilities,
  previewArt,
  emailArt,
  initialItem,
  initialFacility,
  isAdmin,
}: {
  facilities: StudioFacility[];
  previewArt: TemplateArt;
  emailArt: TemplateArt;
  initialItem: TemplateItemId;
  initialFacility: string;
  isAdmin: boolean;
}) {
  const [itemId, setItemId] = useState<TemplateItemId>(initialItem);
  const item = templateItem(itemId) ?? TEMPLATE_ITEMS[0];
  const [facilityId, setFacilityId] = useState(initialFacility);
  const [logoId, setLogoId] = useState<string>("");
  const [person, setPerson] = useState<PersonFields>(EMPTY_PERSON);
  const [photo, setPhoto] = useState<string | null>(null);
  const [awards, setAwards] = useState(true);
  const [envelopeStyle, setEnvelopeStyle] = useState<EnvelopeStyle>("sand");
  // Office, fax, and website typed over the facility's own, for the facility they were typed for.
  const [contactEdits, setContactEdits] = useState<{ facility: string; values: Partial<Record<FacilityContactField, string>> }>({
    facility: "",
    values: {},
  });
  const [result, setResult] = useState<{ key: string; context: Context | null; error: string | null }>({
    key: "",
    context: null,
    error: null,
  });
  const [downloading, setDownloading] = useState<string | null>(null);

  // Envelopes start on the Corporate design until a facility is picked.
  const facilityChoice =
    facilityId === CORPORATE_CHOICE && !item.corporate ? "" : facilityId || (item.envelopeStyles ? CORPORATE_CHOICE : "");

  const options = useMemo(() => {
    const list = facilities.map((f) => ({
      id: f.id,
      name: f.name,
      hint: !f.linked ? "No logo linked" : f.needsReview ? "Not checked yet" : undefined,
    }));
    return item.corporate ? [{ id: CORPORATE_CHOICE, name: "Corporate (Autumn Lake Healthcare)" }, ...list] : list;
  }, [facilities, item.corporate]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("item", itemId);
    if (facilityChoice) params.set("facility", facilityChoice);
    else params.delete("facility");
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [itemId, facilityChoice]);

  const style = item.envelopeStyles ? envelopeStyle : null;
  const requestKey = facilityChoice ? `${itemId}|${facilityChoice}|${logoId}|${style ?? ""}` : "";
  // The last answer stays on screen (dimmed) while the next one loads.
  const context = requestKey ? result.context : null;
  const error = requestKey && result.key === requestKey ? result.error : null;
  const loading = Boolean(requestKey) && result.key !== requestKey;

  useEffect(() => {
    if (!requestKey) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ item: itemId, facility: facilityChoice });
    if (logoId) params.set("logo", logoId);
    if (style) params.set("style", style);
    fetch(`/api/brand-templates/context?${params.toString()}`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as Partial<Context> & { error?: string };
        if (!res.ok) throw new Error(data.error || "The preview could not be loaded.");
        setResult({ key: requestKey, context: data as Context, error: null });
      })
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setResult({ key: requestKey, context: null, error: e instanceof Error ? e.message : "The preview could not be loaded." });
      });
    return () => controller.abort();
  }, [requestKey, itemId, facilityChoice, logoId, style]);

  const defaults = context?.defaults ?? null;
  /** What the card prints: the person's fields, with the facility's office, fax, and website unless typed over. */
  const filled: PersonFields = useMemo(() => {
    const edits = contactEdits.facility === facilityChoice ? contactEdits.values : {};
    const out = { ...person };
    for (const key of FACILITY_CONTACT_FIELDS) out[key] = edits[key] ?? defaults?.[key] ?? "";
    return out;
  }, [person, contactEdits, facilityChoice, defaults]);

  function setField(id: keyof PersonFields, value: string) {
    if (isFacilityField(id)) {
      setContactEdits((prev) => ({
        facility: facilityChoice,
        values: { ...(prev.facility === facilityChoice ? prev.values : {}), [id]: value },
      }));
    } else {
      setPerson((prev) => ({ ...prev, [id]: value }));
    }
  }

  const previewPerson: PersonFields = useMemo(() => {
    if (item.fields.length === 0) return EMPTY_PERSON;
    const uses = (id: keyof PersonFields) => item.fields.some((f) => f.id === id);
    const keep = (id: keyof PersonFields) => (uses(id) ? filled[id] : "");
    return {
      name: filled.name || "Your Name",
      title: uses("title") ? filled.title || "Your Title" : "",
      phone: keep("phone"),
      office: keep("office"),
      fax: keep("fax"),
      email: keep("email"),
      website: keep("website"),
    };
  }, [item, filled]);

  const built = useMemo(() => {
    if (!context) return null;
    return buildTemplate({
      item: itemId,
      facility: context.facility,
      logo: context.logo,
      person: previewPerson,
      photo: item.photo ? photo : null,
      art: previewArt,
      options: { awards, emailFont: "email", placeholders: true, envelopeStyle },
    });
  }, [context, itemId, previewPerson, item.photo, photo, previewArt, awards, envelopeStyle]);

  const missingRequired = item.fields
    .filter((f) => f.required && !filled[f.id].trim())
    .map((f) => plainLabel(f));
  const canDownload = Boolean(context?.logo) && missingRequired.length === 0 && !loading;

  async function download(choice: Download) {
    if (!context) return;
    const { format } = choice;
    setDownloading(downloadKey(choice));
    try {
      const res = await fetch("/api/brand-templates/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          item: itemId,
          facility: facilityChoice,
          logo: context.logoId,
          person: filled,
          photo: item.photo ? photo : null,
          awards,
          format,
          marks: choice.marks === true,
          side: choice.side,
          style: style ?? undefined,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || "The file could not be made.");
      }
      const variant = choice.side ?? (choice.marks ? "print" : style === "orange" ? "orange" : null);
      saveBlob(await res.blob(), templateFilename(itemId, context.place, filled, format, variant));
    } catch (e) {
      showToast({ text: e instanceof Error ? e.message : "The file could not be made.", tone: "danger" });
    } finally {
      setDownloading(null);
    }
  }

  function signatureForEmail(): BuiltTemplate | null {
    if (!context) return null;
    return buildTemplate({
      item: "email-signature",
      facility: context.facility,
      logo: context.logo,
      person,
      photo: null,
      art: emailArt,
      options: { awards, emailFont: "email" },
    });
  }

  async function copySignature() {
    const sig = signatureForEmail();
    if (!sig || sig.kind !== "email" || !context) return;
    const html = signatureClipboardHtml(sig);
    const text = signaturePlainText(person, context.place === "Corporate" ? "Autumn Lake Healthcare" : `Autumn Lake Healthcare ${context.place}`);
    try {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("no clipboard");
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
    } catch {
      const holder = document.createElement("div");
      holder.contentEditable = "true";
      holder.style.position = "fixed";
      holder.style.left = "-9999px";
      holder.innerHTML = sig.html;
      document.body.appendChild(holder);
      const range = document.createRange();
      range.selectNodeContents(holder);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const ok = document.execCommand("copy");
      selection?.removeAllRanges();
      holder.remove();
      if (!ok) {
        showToast({ text: "Copy did not work in this browser. Use Download HTML instead.", tone: "danger" });
        return;
      }
    }
    showToast({ text: "Signature copied. Paste it into your Outlook or Gmail signature settings." });
  }

  function downloadHtml() {
    const sig = signatureForEmail();
    if (!sig || !context) return;
    saveBlob(new Blob([signatureClipboardHtml(sig)], { type: "text/html" }), templateFilename("email-signature", context.place, person, "htm"));
  }

  const selectedFacility = facilities.find((f) => f.id === facilityChoice) ?? null;

  function downloadButton(choice: Download, label: string, opts: { title?: string; primary?: boolean } = {}) {
    const { title, primary } = opts;
    const busy = downloading === downloadKey(choice);
    return (
      <button
        key={downloadKey(choice)}
        type="button"
        className={`btn ${primary ? "btn-primary" : "btn-secondary"}`}
        title={title}
        disabled={!canDownload || downloading !== null}
        onClick={() => download(choice)}
      >
        {busy ? <span className="btn-spinner" aria-hidden /> : <Download aria-hidden />}
        {label}
      </button>
    );
  }

  const placeName = context?.place === "Corporate" ? "Corporate" : (context?.place ?? "");
  // Facility contact details that are not on file: shown as grey placeholders in the card preview.
  const notOnFile = item.sides && defaults ? (["office", "fax"] as const).filter((key) => !defaults[key] && !filled[key].trim()) : [];
  const ItemIcon = ITEM_ICON[itemId];

  return (
    <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-5">
        <section className="card space-y-3 p-4">
          <h2 className="field-label">1. Item</h2>
          <div role="radiogroup" aria-label="Item" className="grid gap-2">
            {TEMPLATE_ITEMS.map((option) => {
              const Icon = ITEM_ICON[option.id];
              const checked = option.id === itemId;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  onClick={() => {
                    setItemId(option.id);
                    setLogoId("");
                  }}
                  className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                    checked ? "border-primary bg-primary-tint" : "border-border hover:bg-subtle"
                  }`}
                >
                  <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${checked ? "text-primary-strong" : "text-ink-muted"}`} aria-hidden />
                  <span>
                    <span className="block text-sm font-semibold text-ink">{option.label}</span>
                    <span className="block text-xs text-ink-muted">{option.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="card space-y-3 p-4">
          <label className="block text-sm">
            <span className="field-label">2. Facility</span>
            <FacilityCombobox
              options={options}
              value={facilityChoice}
              onChange={(id) => {
                setFacilityId(id);
                setLogoId("");
              }}
            />
          </label>
          {item.corporate ? null : <p className="field-hint">Letterheads are made per facility.</p>}
          {item.envelopeStyles && facilityChoice === CORPORATE_CHOICE ? (
            <p className="field-hint">The Corporate envelope is the designer&apos;s own. Pick a facility to swap in its logo and return address.</p>
          ) : null}
          {context && context.logoChoices.length > 1 ? (
            <label className="block text-sm">
              <span className="field-label">Logo file</span>
              <select className={field} value={logoId || context.logoId || ""} onChange={(e) => setLogoId(e.target.value)}>
                {context.logoChoices.map((choice, i) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.label}
                    {i === 0 ? " (best match)" : ""}
                  </option>
                ))}
              </select>
              <span className="field-hint">From the facility&apos;s Branding kit. The best match is picked for you.</span>
            </label>
          ) : null}
          {item.envelopeStyles ? (
            <fieldset className="text-sm">
              <legend className="field-label">Design</legend>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {ENVELOPE_STYLES.map((option) => (
                  <label
                    key={option.id}
                    className={`flex cursor-pointer flex-col rounded-lg border p-2.5 ${
                      envelopeStyle === option.id ? "border-primary bg-primary-tint" : "border-border hover:bg-subtle"
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold text-ink">
                      <input
                        type="radio"
                        name="envelope-style"
                        value={option.id}
                        checked={envelopeStyle === option.id}
                        onChange={() => setEnvelopeStyle(option.id)}
                      />
                      {option.label}
                    </span>
                    <span className="mt-0.5 text-xs text-ink-muted">{option.description}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
        </section>

        {item.fields.length > 0 || item.photo || item.id === "email-signature" ? (
          <section className="card space-y-3 p-4">
            <h2 className="field-label">3. Your details</h2>
            {item.fields.map((spec) => {
              const fromFacility = spec.facilityDefault && isFacilityField(spec.id) ? (defaults?.[spec.id] ?? "") : null;
              return (
                <label key={spec.id} className="block text-sm">
                  <span className="field-label">
                    {spec.label}
                    {spec.required ? null : <span className="font-normal text-ink-muted"> (optional)</span>}
                  </span>
                  <input
                    type={spec.type === "url" ? "text" : spec.type}
                    inputMode={spec.type === "url" ? "url" : undefined}
                    className={field}
                    value={filled[spec.id]}
                    maxLength={spec.maxLength}
                    placeholder={spec.placeholder}
                    autoComplete={
                      spec.id === "name"
                        ? "name"
                        : spec.id === "email"
                          ? "email"
                          : spec.id === "phone"
                            ? "tel"
                            : spec.id === "title"
                              ? "organization-title"
                              : "off"
                    }
                    onChange={(e) => setField(spec.id, e.target.value)}
                  />
                  {fromFacility === null ? null : (
                    <span className="field-hint">
                      {fromFacility
                        ? `From ${placeName || "the facility"}'s details. Change it for this card only, or clear it to leave it off.`
                        : `Not on file for ${placeName || "this facility"}. Left off unless you type one.`}
                    </span>
                  )}
                </label>
              );
            })}
            {item.photo ? (
              <div className="text-sm">
                <span className="field-label">
                  Photo <span className="font-normal text-ink-muted">(optional)</span>
                </span>
                <div className="mt-1 flex items-center gap-2">
                  <label className="btn btn-secondary btn-sm cursor-pointer">
                    <ImagePlus aria-hidden />
                    {photo ? "Change photo" : "Add a photo"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        try {
                          setPhoto(await shrinkPhoto(file));
                        } catch {
                          showToast({ text: "That photo could not be read. Use a JPEG, PNG, or WebP.", tone: "danger" });
                        }
                      }}
                    />
                  </label>
                  {photo ? (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPhoto(null)}>
                      <X aria-hidden />
                      Remove
                    </button>
                  ) : null}
                </div>
                <p className="field-hint mt-1">The photo stays in your browser until you download. It is not saved.</p>
              </div>
            ) : null}
            {item.id === "email-signature" ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={awards} onChange={(e) => setAwards(e.target.checked)} />
                Show the awards and partners row
              </label>
            ) : null}
          </section>
        ) : null}
      </div>

      <section className="min-w-0 space-y-4" aria-label="Preview">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
            <ItemIcon className="h-4 w-4 text-ink-muted" aria-hidden />
            {item.label}
            {context ? <span className="font-normal text-ink-muted">· {context.place}</span> : null}
          </h2>
          {context ? (
            <div className="flex flex-wrap gap-2">
              {item.id === "email-signature" ? (
                <>
                  <button type="button" className="btn btn-primary" disabled={!canDownload} onClick={copySignature}>
                    <Copy aria-hidden />
                    Copy signature
                  </button>
                  {downloadButton({ format: "png" }, "PNG")}
                  <button type="button" className="btn btn-secondary" disabled={!canDownload} onClick={downloadHtml}>
                    <Download aria-hidden />
                    HTML
                  </button>
                </>
              ) : item.sides ? (
                <>
                  {item.printMarks
                    ? downloadButton({ format: "pdf", marks: true }, "Print PDF", {
                        title: "Both sides with 0.125 in bleed and crop marks, for the printer",
                        primary: true,
                      })
                    : null}
                  {downloadButton({ format: "pdf" }, "PDF", { title: "Both sides at 3.5 × 2 in, no marks" })}
                  {item.sides.map((side) => downloadButton({ format: "png", side: side.id }, `PNG ${side.label.toLowerCase()}`))}
                </>
              ) : (
                <>
                  {downloadButton({ format: "pdf" }, "Download PDF", { primary: true })}
                  {downloadButton({ format: "png" }, "PNG")}
                </>
              )}
            </div>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="alert alert-danger">
            {error}
          </p>
        ) : null}
        {context?.logoProblem ? (
          <p role="alert" className="alert alert-warning">
            {context.logoProblem}
          </p>
        ) : null}
        {context && (item.id === "letterhead" || item.id === "envelope" || item.id === "business-card") && (context.needsReview || context.missing.length > 0) ? (
          <p className="alert alert-warning text-sm">
            {context.missing.length > 0
              ? `This facility has no ${context.missing.join(" or ")} on file yet, so it is left off. `
              : null}
            {context.needsReview ? "This facility's address and website have not been checked yet. " : null}
            {isAdmin && selectedFacility ? (
              <Link className="link" href={`/admin/facilities/${selectedFacility.id}`}>
                Edit facility details
              </Link>
            ) : (
              "Ask an admin to check them before printing."
            )}
          </p>
        ) : null}
        {context && notOnFile.length > 0 ? (
          <p className="text-sm text-ink-muted">
            <span className="mr-1.5 inline-block rounded border border-border px-1.5 text-xs font-medium text-ink-muted">placeholder</span>
            {placeName === "Corporate" ? "Corporate has" : `${placeName} has`} no {notOnFile.map((k) => (k === "office" ? "office phone" : "fax")).join(" or ")} on file.
            The grey lines in the preview are placeholders and are left off the download unless you type a number.
            {isAdmin && selectedFacility ? (
              <>
                {" "}
                <Link className="link" href={`/admin/facilities/${selectedFacility.id}`}>
                  Add it to facility details
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        {missingRequired.length > 0 && context ? (
          <p className="text-sm text-ink-muted">Enter the {missingRequired.join(" and ")} to download.</p>
        ) : null}

        {built ? (
          <div className="rounded-xl border border-border bg-subtle p-4 sm:p-8">
            <TemplatePreview built={built} busy={loading} />
          </div>
        ) : (
          <div className="empty-state">
            {loading ? <span className="btn-spinner" aria-hidden /> : null}
            <p className="text-sm text-ink-muted">
              {loading ? "Loading the preview…" : "Pick a facility to see the preview."}
            </p>
          </div>
        )}
        {item.id === "email-signature" && built ? (
          <p className="field-hint">
            Copy signature puts it on your clipboard. In Outlook, open Settings → Signatures and paste. In Gmail, open
            Settings → See all settings → Signature and paste. Readers without Proxima Nova see Arial.
          </p>
        ) : null}
      </section>
    </div>
  );
}
