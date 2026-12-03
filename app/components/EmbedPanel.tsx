"use client";

import { useEffect, useRef, useState } from "react";
import { Code2 } from "lucide-react";
import { LocalTime } from "@/app/components/LocalTime";
import { defaultEmbedPresetSlug } from "@/lib/embed-rules";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";

export type EmbedPresetChoice = { name: string; slug: string; format: string };

export type EmbedRow = {
  id: string;
  preset_slug: string;
  alt_text: string | null;
  created_by_email: string;
  created_at: string;
  revoked_at: string | null;
  hit_count: number;
  hits_7d: number;
  last_hit_at: string | null;
  top_referrers: { host: string; hits: number }[];
  url: string;
  snippet: string;
};

export function EmbedPanel({
  assetId,
  presets,
  canCreate,
  pauseMessage,
  initial,
  unavailable = false,
  actorEmail,
  canRevokeAny,
  mimeType = "",
}: {
  assetId: string;
  presets: readonly EmbedPresetChoice[];
  canCreate: boolean;
  pauseMessage: string | null;
  initial: readonly EmbedRow[];
  unavailable?: boolean;
  actorEmail: string;
  canRevokeAny: boolean;
  mimeType?: string;
}) {
  const fallback = defaultEmbedPresetSlug(presets.map((preset) => preset.slug), mimeType) ?? "";
  const [preset, setPreset] = useState(fallback);
  const [alt, setAlt] = useState("");
  const [rows, setRows] = useState<EmbedRow[]>([...initial]);
  const [error, setError] = useState<string | null>(unavailable ? "Embed links are not in the database yet." : null);
  const [pending, setPending] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copiedTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  async function load() {
    const response = await fetch(`/api/assets/${assetId}/embeds`);
    const body = (await response.json().catch(() => ({}))) as { embeds?: EmbedRow[]; error?: string };
    if (!response.ok) {
      setError(body.error ?? "Could not load embeds.");
      setRows([]);
      return;
    }
    setRows(body.embeds ?? []);
    setError(null);
  }

  async function copy(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => {
        setCopied((current) => (current === key ? null : current));
      }, 1500);
    } catch {
      setCopied(null);
      setError("Could not copy. Select the text and copy it.");
    }
  }

  async function onCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate || !preset) return;
    setPending("create");
    setError(null);
    const response = await fetch(`/api/assets/${assetId}/embeds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset_slug: preset, alt_text: alt }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      setError(body.error ?? "Could not create an embed.");
      setPending(null);
      return;
    }
    setAlt("");
    await load();
    setPending(null);
  }

  async function onRevoke(id: string) {
    const ok = await confirmDialog({
      title: "Revoke this embed?",
      body: "It stops serving at once, including after the asset is approved again. This cannot be undone.",
      confirmLabel: "Revoke embed",
      tone: "danger",
    });
    if (!ok) return;
    setPending(id);
    setError(null);
    const response = await fetch(`/api/embeds/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revoke: true }),
    });
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      setError(body.error ?? "Could not revoke.");
      setPending(null);
      return;
    }
    await load();
    setPending(null);
  }

  const presetName = (slug: string) => presets.find((item) => item.slug === slug)?.name ?? slug;

  return (
    <section className="card card-section space-y-3" aria-labelledby="embed-heading">
      <h2 id="embed-heading" className="section-title flex items-center gap-2">
        <Code2 className="h-4 w-4 text-ink-muted" aria-hidden />
        Embed
      </h2>
      <p className="text-sm text-ink-muted">Paste the snippet into any web page. Revoke it anytime to hide the image.</p>
      {pauseMessage ? (
        <p id="embed-paused" className="alert alert-warning">
          {pauseMessage}
        </p>
      ) : null}
      {canCreate && presets.length === 0 ? (
        <p className="text-sm text-ink-muted">No preset is available for this file.</p>
      ) : null}
      {canCreate && presets.length > 0 ? (
        <form onSubmit={onCreate} className="space-y-3">
          <label className="block text-sm">
            <span className="mb-1 block text-ink-muted">Size</span>
            <select
              className="field w-full"
              value={preset}
              onChange={(event) => setPreset(event.target.value)}
            >
              {presets.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-ink-muted">Alt text</span>
            <input
              className="field w-full"
              value={alt}
              maxLength={300}
              onChange={(event) => setAlt(event.target.value)}
              placeholder="Describe the image"
            />
          </label>
          <button type="submit" className="btn btn-primary btn-sm" disabled={pending !== null}>
            {pending === "create" ? "Creating…" : "Embed"}
          </button>
        </form>
      ) : null}
      {!canCreate ? (
        <button type="button" className="btn btn-primary btn-sm" disabled aria-describedby={pauseMessage ? "embed-paused" : undefined}>
          Embed
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {rows.length === 0 && !unavailable ? <p className="text-sm text-ink-muted">No embeds yet.</p> : null}
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.id} className="space-y-2 border-t border-border pt-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-ink">{presetName(row.preset_slug)}</span>
              <span className="badge">{row.revoked_at ? "Revoked" : "Active"}</span>
            </p>
            <p className="text-ink-muted">
              {row.hit_count} total · {row.hits_7d} in the last 7 days
              {row.last_hit_at ? (
                <>
                  {" "}
                  · last hit <LocalTime value={row.last_hit_at} />
                </>
              ) : (
                " · no hits yet"
              )}
            </p>
            {row.top_referrers.length > 0 ? (
              <p className="text-ink-muted">
                Top referrers: {row.top_referrers.map((item) => `${item.host} (${item.hits})`).join(", ")}
              </p>
            ) : null}
            <p className="text-ink-muted">
              Created by {row.created_by_email} · <LocalTime value={row.created_at} />
            </p>
            <p className="break-all text-ink">{row.url}</p>
            <div className="flex flex-wrap items-start gap-4">
              <div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void copy(row.snippet, `${row.id}-snippet`)}
                >
                  {copied === `${row.id}-snippet` ? "Copied" : "Copy website code"}
                </button>
                <p className="mt-1 text-ink-muted">Paste into a web page&apos;s HTML</p>
              </div>
              <div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy(row.url, `${row.id}-url`)}>
                  {copied === `${row.id}-url` ? "Copied" : "Copy image link"}
                </button>
                <p className="mt-1 text-ink-muted">
                  For tools that ask for an image URL, like WordPress, Squarespace, Wix or email builders
                </p>
              </div>
              {row.revoked_at || (!canRevokeAny && row.created_by_email.toLowerCase() !== actorEmail.toLowerCase()) ? null : (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={pending !== null}
                  onClick={() => void onRevoke(row.id)}
                >
                  {pending === row.id ? "Revoking…" : "Revoke"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
