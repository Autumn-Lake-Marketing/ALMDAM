"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AssetImage } from "@/app/components/AssetPreview";
import { AssetPicker, type PickedAsset } from "@/app/components/AssetPicker";
import type { WatermarkStyle } from "@/lib/watermark-mark";
import { ShareAccessFields } from "@/app/components/ShareAccessFields";
import { CopyTextButton } from "@/app/components/requests/CopyTextButton";
import { ACCESS_SHARE_DEFAULT_DAYS } from "@/lib/asset-request-rules";
import { normalizeAuthEmail, type AppRole } from "@/lib/auth-rules";
import type { WatermarkPosition } from "@/lib/library-share";
import type { ShareGate } from "@/lib/share-access-rules";
import { useStaffAccess } from "@/app/components/ui/AccessContext";
import { canApproveUploads } from "@/lib/access-grant-rules";

const CORNERS: { value: WatermarkPosition; label: string }[] = [
  { value: "se", label: "Southeast" },
  { value: "sw", label: "Southwest" },
  { value: "ne", label: "Northeast" },
  { value: "nw", label: "Northwest" },
];

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function FulfilDialog({
  requestId,
  collections,
  passwordEnabled,
  loginEnabled,
  mode = "assets",
  requesterEmail = null,
  shareLinksOn = true,
}: {
  requestId: string;
  collections: readonly { id: string; name: string }[];
  passwordEnabled: boolean;
  loginEnabled: boolean;
  mode?: "assets" | "access";
  requesterEmail?: string | null;
  shareLinksOn?: boolean;
}) {
  if (mode === "access") {
    return (
      <AccessFulfilDialog
        requestId={requestId}
        passwordEnabled={passwordEnabled}
        loginEnabled={loginEnabled}
        requesterEmail={requesterEmail}
        shareLinksOn={shareLinksOn}
      />
    );
  }
  return (
    <AssetFulfilDialog
      requestId={requestId}
      collections={collections}
      passwordEnabled={passwordEnabled}
      loginEnabled={loginEnabled}
    />
  );
}

function AssetFulfilDialog({
  requestId,
  collections,
  passwordEnabled,
  loginEnabled,
}: {
  requestId: string;
  collections: readonly { id: string; name: string }[];
  passwordEnabled: boolean;
  loginEnabled: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function openFromHash() {
      if (window.location.hash === "#fulfil") setOpen(true);
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [source, setSource] = useState<"assets" | "collection">("assets");
  const [picked, setPicked] = useState<PickedAsset[]>([]);
  const [collectionId, setCollectionId] = useState(collections[0]?.id ?? "");
  const [delivery, setDelivery] = useState<"full" | "watermarked">("full");
  const [gate, setGate] = useState<ShareGate>("link");
  const [password, setPassword] = useState("");
  const [emails, setEmails] = useState<string[]>([]);
  const [minRole, setMinRole] = useState<AppRole | "">("");
  const [watermarkStyle, setWatermarkStyle] = useState<WatermarkStyle>("corner");
  const [watermarkText, setWatermarkText] = useState("Autumn Lake");
  const [position, setPosition] = useState<WatermarkPosition>("se");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  function reset() {
    setStep(1);
    setError(null);
    setUrl(null);
    setBusy(false);
  }

  async function fulfil() {
    setBusy(true);
    setError(null);
    const share = {
      access_mode: delivery,
      viewer_access: gate,
      password: gate === "password" ? password : null,
      allowed_emails: gate === "login" ? emails : [],
      allowed_min_role: gate === "login" ? minRole || null : null,
      expires_at: expires ? new Date(expires).toISOString() : null,
      watermark_enabled: delivery === "watermarked",
      watermark_text: delivery === "watermarked" ? watermarkText : null,
      watermark_position: position,
      watermark_style: delivery === "watermarked" ? watermarkStyle : "corner",
    };
    const body =
      source === "assets"
        ? { assetIds: picked.map((asset) => asset.id), share }
        : { collectionId, share };
    try {
      const res = await fetch(`/api/requests/${requestId}/fulfil`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; url?: string | null };
      if (!res.ok) {
        setError(data.error ?? "Could not fulfil this request.");
        setBusy(false);
        return;
      }
      setUrl(data.url ?? null);
      setStep(4);
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not fulfil this request.");
      setBusy(false);
    }
  }

  const absolute = url && typeof window !== "undefined" ? `${window.location.origin}${url}` : url;

  return (
    <div className="space-y-3">
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          reset();
          setOpen(true);
        }}
      >
        Fulfil
      </button>
      {open ? (
        <div className="card card-section space-y-4">
          {step === 1 ? (
            <>
              <fieldset className="text-sm">
                <legend className="field-label">Step 1 · Assets</legend>
                <div className="mt-2 flex gap-4">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={source === "assets"} onChange={() => setSource("assets")} />
                    Attach assets
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={source === "collection"} onChange={() => setSource("collection")} />
                    Use existing collection
                  </label>
                </div>
              </fieldset>
              {source === "assets" ? (
                <div className="flex flex-col-reverse gap-4 lg:flex-row lg:items-start">
                  <div className="min-w-0 flex-1 space-y-2">
                    <AssetPicker
                      excludeIds={picked.map((asset) => asset.id)}
                      onPick={(asset) => setPicked((current) => [...current, asset])}
                      label="Approved assets"
                    />
                    {picked.length === 0 ? (
                      <p className="text-sm text-ink-muted">Pick at least one approved asset.</p>
                    ) : null}
                  </div>
                  <aside
                    aria-label="Selected assets"
                    aria-hidden={picked.length === 0}
                    inert={picked.length === 0}
                    className={`shrink-0 overflow-hidden rounded-md border border-border bg-surface transition-all duration-200 lg:sticky lg:top-[var(--header-h)] lg:max-h-[calc(100vh-var(--header-h)-1rem)] ${
                      picked.length > 0 ? "w-full opacity-100 lg:w-72" : "pointer-events-none h-0 w-0 border-0 opacity-0"
                    }`}
                  >
                    <div className="sticky top-0 z-10 border-b border-border bg-surface p-3">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm w-full"
                        disabled={picked.length === 0}
                        onClick={() => setStep(2)}
                      >
                        Fulfil & share options
                      </button>
                      <p className="mt-2 text-xs text-ink-muted">
                        {picked.length} selected
                      </p>
                    </div>
                    <ul className="max-h-80 space-y-1 overflow-y-auto p-2 lg:max-h-[calc(100vh-12rem)]">
                      {picked.map((asset) => (
                        <li key={asset.id} className="flex items-center gap-2 rounded-md px-1 py-1">
                          <AssetImage
                            src={asset.media.grid}
                            alt=""
                            filename={asset.filename}
                            className="h-10 w-10 shrink-0 rounded"
                          />
                          <span className="min-w-0 flex-1 truncate text-sm text-ink" title={asset.filename}>
                            {asset.filename}
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs shrink-0"
                            onClick={() => setPicked((current) => current.filter((item) => item.id !== asset.id))}
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  </aside>
                </div>
              ) : (
                <label className="block text-sm">
                  <span className="field-label">Collection</span>
                  <select
                    className="field mt-1 w-full"
                    value={collectionId}
                    onChange={(event) => setCollectionId(event.target.value)}
                  >
                    {collections.length === 0 ? <option value="">No collections</option> : null}
                    {collections.map((collection) => (
                      <option key={collection.id} value={collection.id}>
                        {collection.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {source === "collection" ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!collectionId}
                  onClick={() => setStep(2)}
                >
                  Fulfil & share options
                </button>
              ) : null}
            </>
          ) : null}
          {step === 2 ? (
            <>
              <fieldset className="text-sm">
                <legend className="field-label">Step 2 · Share link</legend>
                <div className="mt-2 flex gap-4">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={delivery === "full"} onChange={() => setDelivery("full")} />
                    Full
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      checked={delivery === "watermarked"}
                      onChange={() => setDelivery("watermarked")}
                    />
                    Watermarked (view only)
                  </label>
                </div>
              </fieldset>
              {delivery === "watermarked" ? (
                <div className="space-y-3">
                  <fieldset className="text-sm">
                    <legend className="field-label">Watermark style</legend>
                    <div className="mt-2 flex flex-wrap gap-4">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "corner"}
                          onChange={() => setWatermarkStyle("corner")}
                        />
                        Corner (small)
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "cover"}
                          onChange={() => setWatermarkStyle("cover")}
                        />
                        Full cover
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "tiled"}
                          onChange={() => setWatermarkStyle("tiled")}
                        />
                        Repeated logo
                      </label>
                    </div>
                  </fieldset>
                  {watermarkStyle === "tiled" ? (
                    <p className="text-sm text-ink-muted">
                      A faint Autumn Lake logo repeats across the picture. The original file is not included.
                    </p>
                  ) : (
                    <label className="block text-sm">
                      <span className="field-label">Watermark text</span>
                      <input
                        value={watermarkText}
                        maxLength={40}
                        onChange={(event) => setWatermarkText(event.target.value)}
                        className="field mt-1 w-full"
                      />
                    </label>
                  )}
                  {watermarkStyle === "corner" ? (
                    <label className="block text-sm">
                      <span className="field-label">Corner</span>
                      <select
                        className="field mt-1 w-full max-w-xs"
                        value={position}
                        onChange={(event) => setPosition(event.target.value as WatermarkPosition)}
                      >
                        {CORNERS.map((corner) => (
                          <option key={corner.value} value={corner.value}>
                            {corner.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
              ) : null}
              <ShareAccessFields
                gate={gate}
                onGate={setGate}
                passwordEnabled={passwordEnabled}
                loginEnabled={loginEnabled}
                password={password}
                onPassword={setPassword}
                emails={emails}
                onEmails={setEmails}
                minRole={minRole}
                onMinRole={setMinRole}
                requirePassword
              />
              <label className="block text-sm">
                <span className="field-label">Link expiry</span>
                <input
                  type="datetime-local"
                  value={expires}
                  onChange={(event) => setExpires(event.target.value)}
                  className="field mt-1 w-full max-w-xs"
                />
              </label>
              <div className="flex gap-2">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStep(1)}>
                  Back
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setStep(3)}>
                  Review
                </button>
              </div>
            </>
          ) : null}
          {step === 3 ? (
            <>
              <div className="space-y-1 text-sm">
                <p className="field-label">Step 3 · Confirm</p>
                <p>
                  {source === "assets"
                    ? `${picked.length} asset${picked.length === 1 ? "" : "s"} in a new collection`
                    : "Existing collection"}
                  . Access starts as link only unless you chose a password or sign-in.
                </p>
              </div>
              {delivery === "watermarked" && picked[0] ? (
                <figure className="max-w-xs space-y-1">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed redirect from the server */}
                  <img
                    src={`/api/assets/${encodeURIComponent(picked[0].id)}/watermark-preview?${new URLSearchParams({
                      style: watermarkStyle,
                      position,
                      text: watermarkText,
                    }).toString()}`}
                    alt="Watermarked preview of the first selected asset"
                    className="w-full rounded-md border border-border bg-white"
                  />
                  <figcaption className="text-xs text-ink-muted">Watermark preview</figcaption>
                </figure>
              ) : null}
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
              <div className="flex gap-2">
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setStep(2)}>
                  Back
                </button>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void fulfil()}>
                  {busy ? "Working…" : "Mark fulfilled"}
                </button>
              </div>
            </>
          ) : null}
          {step === 4 ? (
            <div className="space-y-2">
              <p className="text-sm font-medium text-ink">Fulfilled. Share this link with the requester.</p>
              {absolute ? (
                <>
                  <p className="break-all text-sm">{absolute}</p>
                  <CopyTextButton text={absolute} label="Copy link" />
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AccessFulfilDialog({
  requestId,
  passwordEnabled,
  loginEnabled,
  requesterEmail,
  shareLinksOn,
}: {
  requestId: string;
  passwordEnabled: boolean;
  loginEnabled: boolean;
  requesterEmail: string | null;
  shareLinksOn: boolean;
}) {
  const router = useRouter();
  // Lifting approves the file again: the Review queue and Approve uploads (the server checks too).
  const access = useStaffAccess();
  const canLift = !access || canApproveUploads(access);
  const staffEmail = normalizeAuthEmail(requesterEmail ?? "") || null;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function openFromHash() {
      if (window.location.hash === "#fulfil") setOpen(true);
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  const [choice, setChoice] = useState<"link" | "lift">("link");
  const [step, setStep] = useState<"choose" | "options" | "confirm" | "done">("choose");
  const [delivery, setDelivery] = useState<"full" | "watermarked">("full");
  const [gate, setGate] = useState<ShareGate>(loginEnabled ? "login" : "link");
  const [password, setPassword] = useState("");
  const [emails, setEmails] = useState<string[]>(loginEnabled && staffEmail ? [staffEmail] : []);
  const [minRole, setMinRole] = useState<AppRole | "">("");
  const [watermarkStyle, setWatermarkStyle] = useState<WatermarkStyle>("corner");
  const [watermarkText, setWatermarkText] = useState("Autumn Lake");
  const [position, setPosition] = useState<WatermarkPosition>("se");
  const [expires, setExpires] = useState(() =>
    localDateTimeValue(new Date(Date.now() + ACCESS_SHARE_DEFAULT_DAYS * 24 * 60 * 60 * 1000)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [lifted, setLifted] = useState(false);

  function reset() {
    setChoice("link");
    setStep("choose");
    setError(null);
    setUrl(null);
    setLifted(false);
    setBusy(false);
  }

  async function fulfil() {
    setBusy(true);
    setError(null);
    const body =
      choice === "lift"
        ? { access: "lift" }
        : {
            access: "link",
            share: {
              access_mode: delivery,
              viewer_access: gate,
              password: gate === "password" ? password : null,
              allowed_emails: gate === "login" ? emails : [],
              allowed_min_role: gate === "login" ? minRole || null : null,
              expires_at: expires ? new Date(expires).toISOString() : null,
              watermark_enabled: delivery === "watermarked",
              watermark_text: delivery === "watermarked" ? watermarkText : null,
              watermark_position: position,
              watermark_style: delivery === "watermarked" ? watermarkStyle : "corner",
            },
          };
    try {
      const res = await fetch(`/api/requests/${requestId}/fulfil`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; url?: string | null; lifted?: boolean };
      if (!res.ok) {
        setError(data.error ?? "Could not fulfil this request.");
        setBusy(false);
        return;
      }
      setUrl(data.url ?? null);
      setLifted(data.lifted === true);
      setStep("done");
      setBusy(false);
      router.refresh();
    } catch {
      setError("Could not fulfil this request.");
      setBusy(false);
    }
  }

  const absolute = url && typeof window !== "undefined" ? `${window.location.origin}${url}` : url;
  const linkBlocked = choice === "link" && !shareLinksOn;

  return (
    <div className="space-y-3">
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          reset();
          setOpen(true);
        }}
      >
        Fulfil
      </button>
      {open ? (
        <div className="card card-section space-y-4">
          {step === "choose" ? (
            <>
              <fieldset className="text-sm">
                <legend className="field-label">How should this request be fulfilled?</legend>
                <div className="mt-2 space-y-3">
                  <label className="flex items-start gap-2">
                    <input
                      type="radio"
                      className="mt-1"
                      checked={choice === "link"}
                      onChange={() => setChoice("link")}
                    />
                    <span>
                      <span className="block text-ink">Give them a private link to this file</span>
                      <span className="block text-ink-muted">
                        The file stays restricted for everyone else. The link is for the requester.
                      </span>
                    </span>
                  </label>
                  {canLift ? (
                    <label className="flex items-start gap-2">
                      <input
                        type="radio"
                        className="mt-1"
                        checked={choice === "lift"}
                        onChange={() => setChoice("lift")}
                      />
                      <span>
                        <span className="block text-ink">Lift the restriction for everyone</span>
                        <span className="block text-ink-muted">
                          The file goes back to approved, so anyone who can use the library can download it.
                        </span>
                      </span>
                    </label>
                  ) : null}
                </div>
              </fieldset>
              {linkBlocked ? (
                <p className="text-sm text-ink-muted">Share links are turned off, so a private link is not available.</p>
              ) : null}
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={linkBlocked}
                onClick={() => setStep(choice === "link" ? "options" : "confirm")}
              >
                Continue
              </button>
            </>
          ) : null}
          {step === "options" ? (
            <>
              <fieldset className="text-sm">
                <legend className="field-label">What they can download</legend>
                <div className="mt-2 flex gap-4">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={delivery === "full"} onChange={() => setDelivery("full")} />
                    Full file
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      checked={delivery === "watermarked"}
                      onChange={() => setDelivery("watermarked")}
                    />
                    Add a watermark (view only, no downloads)
                  </label>
                </div>
              </fieldset>
              {delivery === "watermarked" ? (
                <div className="space-y-3">
                  <fieldset className="text-sm">
                    <legend className="field-label">Watermark style</legend>
                    <div className="mt-2 flex flex-wrap gap-4">
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "corner"}
                          onChange={() => setWatermarkStyle("corner")}
                        />
                        Corner (small)
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "cover"}
                          onChange={() => setWatermarkStyle("cover")}
                        />
                        Full cover
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="radio"
                          checked={watermarkStyle === "tiled"}
                          onChange={() => setWatermarkStyle("tiled")}
                        />
                        Repeated logo
                      </label>
                    </div>
                  </fieldset>
                  {watermarkStyle === "tiled" ? (
                    <p className="text-sm text-ink-muted">
                      A faint Autumn Lake logo repeats across the picture. The original file is not included.
                    </p>
                  ) : (
                    <label className="block text-sm">
                      <span className="field-label">Watermark text</span>
                      <input
                        value={watermarkText}
                        maxLength={40}
                        onChange={(event) => setWatermarkText(event.target.value)}
                        className="field mt-1 w-full"
                      />
                    </label>
                  )}
                  {watermarkStyle === "corner" ? (
                    <label className="block text-sm">
                      <span className="field-label">Corner</span>
                      <select
                        className="field mt-1 w-full max-w-xs"
                        value={position}
                        onChange={(event) => setPosition(event.target.value as WatermarkPosition)}
                      >
                        {CORNERS.map((corner) => (
                          <option key={corner.value} value={corner.value}>
                            {corner.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
              ) : null}
              <ShareAccessFields
                gate={gate}
                onGate={setGate}
                passwordEnabled={passwordEnabled}
                loginEnabled={loginEnabled}
                password={password}
                onPassword={setPassword}
                emails={emails}
                onEmails={setEmails}
                minRole={minRole}
                onMinRole={setMinRole}
                requirePassword
              />
              <label className="block text-sm">
                <span className="field-label">Link expiry</span>
                <input
                  type="datetime-local"
                  value={expires}
                  onChange={(event) => setExpires(event.target.value)}
                  className="field mt-1 w-full max-w-xs"
                />
                <span className="mt-1 block text-ink-muted">Suggested: 14 days. Clear the date to leave the link open.</span>
              </label>
              <div className="flex gap-2">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setStep("choose")}>
                  Back
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setStep("confirm")}>
                  Review
                </button>
              </div>
            </>
          ) : null}
          {step === "confirm" ? (
            <>
              <div className="space-y-1 text-sm">
                <p className="field-label">Confirm</p>
                <p>
                  {choice === "lift"
                    ? "This clears the restriction. The file will be available to everyone again."
                    : "This sends a private link to the file. The file stays restricted for everyone else."}
                </p>
              </div>
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => setStep(choice === "link" ? "options" : "choose")}
                >
                  Back
                </button>
                <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void fulfil()}>
                  {busy ? "Working…" : choice === "lift" ? "Lift the restriction" : "Send the link"}
                </button>
              </div>
            </>
          ) : null}
          {step === "done" ? (
            <div className="space-y-2">
              {lifted ? (
                <p className="text-sm font-medium text-ink">Restriction lifted. The file is available to everyone again.</p>
              ) : (
                <>
                  <p className="text-sm font-medium text-ink">Private link ready.</p>
                  {absolute ? (
                    <>
                      <p className="break-all text-sm">{absolute}</p>
                      <CopyTextButton text={absolute} label="Copy link" />
                    </>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
