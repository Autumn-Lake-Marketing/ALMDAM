"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { AssetImage } from "@/app/components/AssetPreview";
import { AssetPicker } from "@/app/components/AssetPicker";
import { ShareAccessFields, ShareGateBadge, ShareLinkEditor, ShareOpenLine } from "@/app/components/ShareAccessFields";
import type { WithMedia } from "@/lib/media";
import type { AppRole } from "@/lib/auth-rules";
import type { CollectionAsset as StoredCollectionAsset, CollectionShareLink } from "@/lib/collections";

type CollectionAsset = WithMedia<StoredCollectionAsset>;
import { galleryGate, shareGatePaused, type ShareAccessFlags, type ShareGate, type ShareOpenRecord } from "@/lib/share-access-rules";

const field = "field mt-1 w-full";

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CollectionDetailClient({
  collectionId,
  assets,
  shareLinks,
  sharesEnabled = true,
  accessFlags,
  opens = {},
}: {
  collectionId: string;
  assets: CollectionAsset[];
  shareLinks: CollectionShareLink[];
  sharesEnabled?: boolean;
  accessFlags?: ShareAccessFlags;
  opens?: Record<string, ShareOpenRecord[]>;
}) {
  return (
    <CollectionDetailInner
      key={assets.map((a) => `${a.id}:${a.position}`).join("|")}
      collectionId={collectionId}
      assets={assets}
      shareLinks={shareLinks}
      sharesEnabled={sharesEnabled}
      accessFlags={accessFlags ?? { shareLinksEnabled: sharesEnabled, passwordEnabled: true, loginEnabled: true }}
      opens={opens}
    />
  );
}

function CollectionDetailInner({
  collectionId,
  assets,
  shareLinks,
  sharesEnabled,
  accessFlags,
  opens,
}: {
  collectionId: string;
  assets: CollectionAsset[];
  shareLinks: CollectionShareLink[];
  sharesEnabled: boolean;
  accessFlags: ShareAccessFlags;
  opens: Record<string, ShareOpenRecord[]>;
}) {
  const router = useRouter();
  const [order, setOrder] = useState(assets);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [gate, setGate] = useState<ShareGate>("link");
  const [password, setPassword] = useState("");
  const [emails, setEmails] = useState<string[]>([]);
  const [minRole, setMinRole] = useState<AppRole | "">("");
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  const excludeIds = order.map((a) => a.id);

  async function refresh() {
    router.refresh();
  }

  async function addAsset(id: string) {
    setError(null);
    const res = await fetch(`/api/collections/${collectionId}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset_id: id }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Could not add asset.");
      return;
    }
    await refresh();
  }

  async function removeAsset(id: string) {
    setError(null);
    const res = await fetch(`/api/collections/${collectionId}/assets?asset_id=${id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Could not remove asset.");
      return;
    }
    setOrder((cur) => cur.filter((a) => a.id !== id));
    await refresh();
  }

  async function saveOrder(next: CollectionAsset[]) {
    setOrder(next);
    await fetch(`/api/collections/${collectionId}/assets`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset_ids: next.map((a) => a.id) }),
    });
    await refresh();
  }

  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return;
    const next = [...order];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    void saveOrder(next);
  }

  async function onCreateShare(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const expiresRaw = String(fd.get("expires_at") ?? "").trim();
    setShareError(null);
    setPending("create");
    const res = await fetch(`/api/collections/${collectionId}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        viewer_access: gate,
        password: gate === "password" ? password : null,
        allowed_emails: gate === "login" ? emails : [],
        allowed_min_role: gate === "login" ? minRole || null : null,
        expires_at: expiresRaw ? new Date(expiresRaw).toISOString() : null,
        allow_download: fd.get("allow_download") === "on",
      }),
    });
    const data = (await res.json()) as { error?: string };
    setPending(null);
    if (!res.ok) {
      setShareError(data.error ?? "Could not create share link.");
      return;
    }
    e.currentTarget.reset();
    setGate("link");
    setPassword("");
    setEmails([]);
    setMinRole("");
    await refresh();
  }

  async function setShareActive(id: string, active: boolean) {
    setPending(id);
    const res = await fetch(`/api/collections/${collectionId}/share`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, active }),
    });
    setPending(null);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setShareError(data.error ?? "Could not update share link.");
      return;
    }
    await refresh();
  }

  async function copyUrl(token: string) {
    await navigator.clipboard.writeText(`${window.location.origin}/c/${token}`);
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 1500);
  }

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="section-title flex items-center gap-2 text-base">
          Assets
          <span className="badge">{order.length}</span>
        </h2>
        {error ? (
          <p role="alert" className="alert alert-danger">
            {error}
          </p>
        ) : null}
        {order.length === 0 ? (
          <div className="empty-state py-8">
            <p className="text-sm font-semibold text-ink">No assets yet</p>
            <p className="text-sm text-ink-muted">Search the library below to add some.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {order.map((a, i) => (
              <li
                key={a.id}
                draggable
                onDragStart={() => setDragIndex(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex != null) move(dragIndex, i);
                  setDragIndex(null);
                }}
                className={`card overflow-hidden transition-shadow hover:shadow-raised ${
                  dragIndex === i ? "opacity-60 ring-2 ring-ink" : ""
                }`}
              >
                <Link href={`/assets/${a.id}`} className="block bg-subtle">
                  <AssetImage
                    src={a.media.grid}
                    alt={a.filename}
                    className="aspect-[4/3] w-full"
                  />
                </Link>
                <div className="space-y-2 border-t border-border p-3">
                  <p className="flex items-center gap-1.5 text-sm font-medium text-ink" title={a.filename}>
                    <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-ink-faint" aria-hidden />
                    <span className="truncate">{a.filename}</span>
                    {a.status !== "approved" ? (
                      <StatusPill
                        status={a.status}
                        label={a.restriction_reason === "asset_expired" ? "Expired" : undefined}
                      />
                    ) : null}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      disabled={i === 0}
                      onClick={() => move(i, i - 1)}
                      className="btn btn-secondary btn-xs"
                    >
                      <ArrowUp aria-hidden />
                      Up
                    </button>
                    <button
                      type="button"
                      disabled={i === order.length - 1}
                      onClick={() => move(i, i + 1)}
                      className="btn btn-secondary btn-xs"
                    >
                      <ArrowDown aria-hidden />
                      Down
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeAsset(a.id)}
                      className="btn btn-danger btn-xs ml-auto"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="card p-4">
          <h3 className="section-title mb-2">Add from library</h3>
          <AssetPicker excludeIds={excludeIds} onPick={(a) => void addAsset(a.id)} />
        </div>
      </section>

      {sharesEnabled ? (
      <section className="space-y-3">
        <h2 className="section-title text-base">Gallery links</h2>
        {shareError ? (
          <p role="alert" className="alert alert-danger">
            {shareError}
          </p>
        ) : null}
        {shareLinks.length === 0 ? (
          <p className="text-sm text-ink-muted">No gallery links yet.</p>
        ) : (
          <div className="card overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th>URL</th>
                <th>Access</th>
                <th>Download</th>
                <th>Expiry</th>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shareLinks.map((link) => {
                const gateForLink = galleryGate(link.access_mode);
                const recent = opens[`gallery:${link.id}`] ?? [];
                return (
                <tr key={link.id}>
                  <td>
                    <code className="rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                      /c/{link.token}
                    </code>
                    <div className="mt-1">
                      <ShareOpenLine count={link.open_count} recent={recent} />
                    </div>
                  </td>
                  <td>
                    <span className="flex flex-wrap items-center gap-2">
                      <ShareGateBadge gate={gateForLink} paused={shareGatePaused(gateForLink, accessFlags)} />
                      {link.active ? null : <StatusPill status="neutral" label="Revoked" />}
                    </span>
                  </td>
                  <td className="capitalize">{link.allow_download ? "yes" : "no"}</td>
                  <td className="whitespace-nowrap text-ink-muted">
                    {link.expires_at ? link.expires_at.slice(0, 10) : "Never"}
                  </td>
                  <td>
                    <div className="flex flex-col items-end gap-2">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => void copyUrl(link.token)}
                          className="btn btn-secondary btn-xs"
                        >
                          {copied === link.token ? "Copied" : "Copy URL"}
                        </button>
                        {link.active ? (
                          <button
                            type="button"
                            disabled={pending === link.id}
                            onClick={() => void setShareActive(link.id, false)}
                            className="btn btn-secondary btn-xs"
                          >
                            Revoke
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={pending === link.id}
                            onClick={() => void setShareActive(link.id, true)}
                            className="btn btn-secondary btn-xs"
                          >
                            Restore
                          </button>
                        )}
                      </div>
                      {link.active ? (
                        <ShareLinkEditor
                          endpoint={`/api/collections/${collectionId}/share`}
                          linkId={link.id}
                          gate={gateForLink}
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

        <form
          onSubmit={onCreateShare}
          className="card max-w-2xl space-y-4 p-5"
        >
          <h3 className="section-title">New gallery link</h3>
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
          <label className="block text-sm">
            <span className="field-label">Expiry (optional)</span>
            <input type="datetime-local" name="expires_at" defaultValue={toLocalInput(null)} className={field} />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="allow_download" />
            Allow ZIP download
          </label>
          <button type="submit" disabled={pending === "create"} className="btn btn-primary">
            {pending === "create" ? "Creating…" : "Create gallery link"}
          </button>
        </form>
      </section>
      ) : null}
    </div>
  );
}
