"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { ShareAccessFields, ShareGateBadge, ShareLinkEditor, ShareOpenLine } from "@/app/components/ShareAccessFields";
import { libraryShareStatus, type LibraryShareLink, type LibraryShareMode, type WatermarkPosition } from "@/lib/library-share";
import { shareGatePaused, type ShareAccessFlags, type ShareGate, type ShareOpenRecord } from "@/lib/share-access-rules";
import type { AppRole } from "@/lib/auth-rules";
import { watermarkStyleLabel, type WatermarkStyle } from "@/lib/watermark-mark";

const field = "field mt-1 w-full";

const CORNERS: { value: WatermarkPosition; label: string }[] = [
  { value: "se", label: "Southeast" },
  { value: "sw", label: "Southwest" },
  { value: "ne", label: "Northeast" },
  { value: "nw", label: "Northwest" },
];

function formatWhen(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return d.toLocaleString();
}

export function LibrarySharePanel({
  libraryId,
  links,
  accessFlags,
  opens,
}: {
  libraryId: string;
  links: LibraryShareLink[];
  accessFlags: ShareAccessFlags;
  opens: Record<string, ShareOpenRecord[]>;
}) {
  const router = useRouter();
  const [delivery, setDelivery] = useState<LibraryShareMode>("full");
  const [gate, setGate] = useState<ShareGate>("link");
  const [password, setPassword] = useState("");
  const [emails, setEmails] = useState<string[]>([]);
  const [minRole, setMinRole] = useState<AppRole | "">("");
  const [watermarkStyle, setWatermarkStyle] = useState<WatermarkStyle>("corner");
  const [position, setPosition] = useState<WatermarkPosition>("se");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  async function onCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fd = new FormData(form);
    const expiresRaw = String(fd.get("expires_at") ?? "").trim();
    const text = String(fd.get("watermark_text") ?? "");
    setError(null);
    setPending("create");
    const res = await fetch(`/api/libraries/${libraryId}/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        access_mode: delivery,
        viewer_access: gate,
        password: gate === "password" ? password : null,
        allowed_emails: gate === "login" ? emails : [],
        allowed_min_role: gate === "login" ? minRole || null : null,
        expires_at: expiresRaw ? new Date(expiresRaw).toISOString() : null,
        watermark_enabled: delivery === "watermarked",
        watermark_text: delivery === "watermarked" ? text : null,
        watermark_position: position,
        watermark_style: delivery === "watermarked" ? watermarkStyle : "corner",
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setPending(null);
    if (!res.ok) {
      setError(data.error ?? "Could not create share link.");
      return;
    }
    form.reset();
    setDelivery("full");
    setGate("link");
    setPassword("");
    setEmails([]);
    setMinRole("");
    setWatermarkStyle("corner");
    setPosition("se");
    router.refresh();
  }

  async function revoke(id: string) {
    setError(null);
    setPending(id);
    const res = await fetch(`/api/libraries/${libraryId}/shares`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    setPending(null);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Could not revoke share link.");
      return;
    }
    router.refresh();
  }

  async function copyUrl(token: string) {
    await navigator.clipboard.writeText(`${window.location.origin}/s/${token}`);
    setCopied(token);
    setTimeout(() => setCopied((current) => (current === token ? null : current)), 1500);
  }

  return (
    <section className="space-y-3">
      <h2 className="section-title text-base">Share links</h2>
      <p className="text-sm text-ink-muted">
        Full links show clean files and download them. Watermarked links are view only: no downloads.
      </p>
      {error ? (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      ) : null}
      {links.length === 0 ? (
        <p className="text-sm text-ink-muted">No share links yet.</p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>URL</th>
                <th>Access</th>
                <th>Files</th>
                <th>Watermark</th>
                <th>Expiry</th>
                <th>Status</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {links.map((link) => {
                const status = libraryShareStatus(link);
                const recent = opens[`library:${link.id}`] ?? [];
                return (
                  <tr key={link.id}>
                    <td>
                      <code className="rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                        /s/{link.token}
                      </code>
                      <div className="mt-1">
                        <ShareOpenLine count={link.open_count} recent={recent} />
                      </div>
                    </td>
                    <td>
                      <ShareGateBadge gate={link.viewer_access} paused={shareGatePaused(link.viewer_access, accessFlags)} />
                    </td>
                    <td className="capitalize">{link.access_mode}</td>
                    <td>
                      {link.access_mode === "watermarked"
                        ? link.watermark_style === "tiled"
                          ? "Repeated logo"
                          : `${link.watermark_text || "Autumn Lake"} · ${watermarkStyleLabel(link.watermark_style)}`
                        : "—"}
                    </td>
                    <td className="whitespace-nowrap text-ink-muted">{formatWhen(link.expires_at)}</td>
                    <td>
                      <StatusPill
                        status={status === "active" ? "approved" : status === "expired" ? "restricted" : "neutral"}
                        label={status === "active" ? "Active" : status === "expired" ? "Expired" : "Revoked"}
                      />
                    </td>
                    <td>
                      <div className="flex flex-col items-end gap-2">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button type="button" onClick={() => void copyUrl(link.token)} className="btn btn-secondary btn-xs">
                            {copied === link.token ? "Copied" : "Copy URL"}
                          </button>
                          {link.active ? (
                            <button
                              type="button"
                              disabled={pending === link.id}
                              onClick={() => void revoke(link.id)}
                              className="btn btn-secondary btn-xs"
                            >
                              Revoke
                            </button>
                          ) : null}
                        </div>
                        {link.active ? (
                          <ShareLinkEditor
                            endpoint={`/api/libraries/${libraryId}/shares`}
                            linkId={link.id}
                            gate={link.viewer_access}
                            hasPassword={link.has_password}
                            allowedEmails={link.allowed_emails}
                            allowedMinRole={link.allowed_min_role}
                            passwordEnabled={accessFlags.passwordEnabled}
                            loginEnabled={accessFlags.loginEnabled}
                          />
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <form onSubmit={(event) => void onCreate(event)} className="card max-w-2xl space-y-4 p-5">
        <h3 className="section-title">New share link</h3>
        <ShareAccessFields
          gate={gate}
          onGate={setGate}
          passwordEnabled={accessFlags.passwordEnabled}
          loginEnabled={accessFlags.loginEnabled}
          password={password}
          onPassword={setPassword}
          emails={emails}
          onEmails={setEmails}
          minRole={minRole}
          onMinRole={setMinRole}
          requirePassword
        />
        <fieldset className="text-sm">
          <legend className="field-label">Files</legend>
          <div className="mt-2 flex flex-wrap gap-4">
            <label className="flex items-center gap-2">
              <input type="radio" name="access_mode" value="full" checked={delivery === "full"} onChange={() => setDelivery("full")} />
              Full
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="access_mode"
                value="watermarked"
                checked={delivery === "watermarked"}
                onChange={() => setDelivery("watermarked")}
              />
              Watermarked (view only)
            </label>
          </div>
        </fieldset>
        {delivery === "watermarked" ? (
          <div className="space-y-4">
            <fieldset className="text-sm">
              <legend className="field-label">Watermark style</legend>
              <div className="mt-2 flex flex-wrap gap-4">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="watermark_style"
                    value="corner"
                    checked={watermarkStyle === "corner"}
                    onChange={() => setWatermarkStyle("corner")}
                  />
                  Corner (small)
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="watermark_style"
                    value="cover"
                    checked={watermarkStyle === "cover"}
                    onChange={() => setWatermarkStyle("cover")}
                  />
                  Full cover
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="watermark_style"
                    value="tiled"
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
              <input name="watermark_text" maxLength={40} defaultValue="Autumn Lake" className={field} />
            </label>
            )}
            {watermarkStyle === "corner" ? (
              <label className="block text-sm">
                <span className="field-label">Corner</span>
                <select
                  name="watermark_position"
                  value={position}
                  onChange={(event) => setPosition(event.target.value as WatermarkPosition)}
                  className={field}
                >
                  {CORNERS.map((corner) => (
                    <option key={corner.value} value={corner.value}>
                      {corner.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : watermarkStyle === "cover" ? (
              <p className="text-sm text-ink-muted">A large diagonal mark covers the file. The original is not included.</p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-ink-muted">Viewers can download clean files, including Original.</p>
        )}
        <label className="block text-sm">
          <span className="field-label">Expiry (optional)</span>
          <input type="datetime-local" name="expires_at" className={field} />
        </label>
        <button type="submit" disabled={pending === "create"} className="btn btn-primary">
          {pending === "create" ? "Creating…" : "Create share link"}
        </button>
      </form>
    </section>
  );
}
