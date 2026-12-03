"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Globe, Link2, Lock, Users, X } from "lucide-react";
import { Modal } from "@/app/components/ui/Modal";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { PersonSearch, type PersonOption } from "@/app/components/PersonSearch";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import {
  AccessExpiryEditor,
  AccessExpiryPicker,
  expiresField,
  NEVER_EXPIRES,
  type AccessExpiryValue,
} from "@/app/components/ui/AccessExpiryPicker";
import type { GuestShareLevel } from "@/lib/guest-share-rules";
import {
  addPersonNote,
  FILE_LINK_MODE_HINT,
  FILE_LINK_MODE_LABEL,
  PERSON_LEVEL_LABEL,
  type FileLinkMode,
} from "@/lib/file-share-rules";

type ShareRow = {
  userId: string;
  email: string;
  displayName: string | null;
  active: boolean;
  level: GuestShareLevel;
  expiresAt: string | null;
};
type LinkState = { ready: boolean; mode: FileLinkMode; token: string | null; expiresAt: string | null; links_on: boolean };

/** Copies text; says "Copied" for a moment. Falls back to selecting a field when the clipboard is blocked. */
function useCopy(): [string | null, (key: string, text: string) => Promise<void>] {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setCopied(`${key}:failed`);
    }
    window.setTimeout(() => setCopied((value) => (value?.startsWith(key) ? null : value)), 2500);
  }, []);
  return [copied, copy];
}

/**
 * The file page's Share dialog (batch 10-28, item 5; rules in lib/file-share-rules.ts). Add people
 * (guests get Can view (clean) or Can view and download; everyone else already has access and is
 * told so), People with access (change or remove), General access (Off, or Anyone with the link as
 * Watermarked or Full picture + downloads, with Copy link), and Copy link to this page for people
 * who can already open it. A person's share and the link each have an end (Never, 1 day, 1 week,
 * 1 month, or a date; Oct 29, 2026, item 5), shown and changeable here. Every change is saved at once.
 */
export function ShareDialog({
  assetId,
  filename,
  canShare,
  fileLimited,
  onClose,
}: {
  assetId: string;
  filename: string;
  /** Approvers and Admins: Add people, People with access, and General access. */
  canShare: boolean;
  /** Restricted or expired: watermarked for everyone below Approver, and left off links. */
  fileLimited: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<ShareRow[] | null>(canShare ? null : []);
  const [sharesReady, setSharesReady] = useState(true);
  const [link, setLink] = useState<LinkState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [picked, setPicked] = useState<PersonOption | null>(null);
  const [level, setLevel] = useState<GuestShareLevel>("viewer");
  const [newExpiry, setNewExpiry] = useState<AccessExpiryValue>(NEVER_EXPIRES);
  const [linkExpiry, setLinkExpiry] = useState<AccessExpiryValue>(NEVER_EXPIRES);
  const [searchKey, setSearchKey] = useState(0);
  const [version, setVersion] = useState(0);
  const [copied, copy] = useCopy();
  const addLabel = useId();
  const levelId = useId();
  const linkLabel = useId();

  useEffect(() => {
    if (!canShare) return;
    let live = true;
    void Promise.all([
      fetch(`/api/assets/${assetId}/guest-shares`, { cache: "no-store" }).then((res) => res.json().then((data) => ({ ok: res.ok, data }))),
      fetch(`/api/assets/${assetId}/link`, { cache: "no-store" }).then((res) => res.json().then((data) => ({ ok: res.ok, data }))),
    ])
      .then(([shares, linkRes]) => {
        if (!live) return;
        const s = shares.data as { ready?: boolean; shares?: ShareRow[]; error?: string };
        if (!shares.ok) setNotice({ ok: false, text: s.error ?? "Could not load who has access." });
        setSharesReady(s.ready !== false);
        setRows(s.shares ?? []);
        if (linkRes.ok) setLink(linkRes.data as LinkState);
      })
      .catch(() => {
        if (live) setNotice({ ok: false, text: "Could not load who has access." });
      });
    return () => {
      live = false;
    };
  }, [assetId, canShare, version]);

  async function saveShare(userId: string, next: GuestShareLevel | "none", expires?: string): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/assets/${assetId}/guest-shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, level: next, ...(expires ? { expires } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: data.error ?? "Could not save that change." });
        return false;
      }
      setNotice({ ok: true, text: data.message ?? "Saved" });
      setVersion((n) => n + 1);
      router.refresh();
      return true;
    } catch {
      setNotice({ ok: false, text: "Could not save that change." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveLink(next: FileLinkMode, expires?: string): Promise<boolean> {
    if (link && link.mode !== "off" && next !== link.mode) {
      const ok = await confirmDialog({
        title: next === "off" ? "Turn the link off?" : "Make a new link?",
        body:
          next === "off"
            ? "The link stops working for everyone who has it."
            : "Changing what the link shows makes a new link. The old one stops working, so share the new one.",
        confirmLabel: next === "off" ? "Turn off" : "Make new link",
        tone: next === "off" ? "danger" : "primary",
      });
      if (!ok) return false;
    }
    // A first link takes the end chosen under it (Never unless changed); a new link that replaces a
    // live one keeps the old one's end; changing only the end keeps the address.
    const making = next !== "off" && (!link || link.mode !== next);
    const carried = link && link.mode !== "off" ? (link.expiresAt ?? "never") : null;
    const end = expires ?? (making ? (carried ?? expiresField(linkExpiry) ?? undefined) : undefined);
    if (making && !end) {
      setNotice({ ok: false, text: "Choose the last day the link works, or pick another length." });
      return false;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/assets/${assetId}/link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next, ...(end ? { expires: end } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as LinkState & { error?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: data.error ?? "Could not change the link." });
        return false;
      }
      setLink(data);
      setNotice({
        ok: true,
        text: next === "off" ? "Link turned off." : making ? "Link ready. Copy it to share it." : "Saved when the link stops working.",
      });
      return true;
    } catch {
      setNotice({ ok: false, text: "Could not change the link." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const pageUrl = `${origin}/assets/${assetId}`;
  const linkUrl = link?.token ? `${origin}/s/${link.token}` : "";
  const exclude = (rows ?? []).map((row) => row.userId);
  const pickedNote = picked ? addPersonNote({ name: picked.name, role: picked.role, fileLimited }) : null;

  return (
    <Modal title={`Share “${filename}”`} onClose={onClose} wide>
      <div className="space-y-5 text-sm">
        {canShare ? (
          <section aria-labelledby={addLabel} className="space-y-2">
            <h3 id={addLabel} className="flex items-center gap-2 font-semibold text-ink">
              <Users className="h-4 w-4 text-ink-muted" aria-hidden />
              Add people
            </h3>
            {!sharesReady ? (
              <p className="alert alert-warning px-2 py-1 text-xs" role="status">
                Sharing a file with a guest needs a database update. Ask the Director to apply it.
              </p>
            ) : null}
            <PersonSearch
              key={searchKey}
              searchUrl={(q) => `/api/assets/${assetId}/guest-shares?everyone=1&q=${encodeURIComponent(q)}`}
              labelledBy={addLabel}
              picked={picked}
              exclude={exclude}
              disabled={busy || !sharesReady}
              onPick={(person) => {
                setPicked(person);
                setLevel("viewer");
              }}
              placeholder="Add a person by name or email"
            />
            {pickedNote ? (
              <div className="space-y-2 rounded-lg bg-subtle px-3 py-2">
                <p className="text-xs text-ink-muted" role="status">
                  {pickedNote.note}
                </p>
                {pickedNote.canAdd && picked ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`${levelId}-new`}>
                      Access for {picked.name}
                    </label>
                    <select
                      id={`${levelId}-new`}
                      className="field h-9 min-w-[12rem] flex-1"
                      value={level}
                      disabled={busy}
                      onChange={(event) => setLevel(event.target.value === "full" ? "full" : "viewer")}
                    >
                      <option value="viewer">{PERSON_LEVEL_LABEL.viewer}</option>
                      <option value="full">{PERSON_LEVEL_LABEL.full}</option>
                    </select>
                    <AccessExpiryPicker value={newExpiry} onChange={setNewExpiry} label="Access lasts" disabled={busy} compact />
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy || !expiresField(newExpiry)}
                      onClick={async () => {
                        const expires = expiresField(newExpiry);
                        if (expires && (await saveShare(picked.id, level, expires))) {
                          setPicked(null);
                          setNewExpiry(NEVER_EXPIRES);
                          setSearchKey((n) => n + 1);
                        }
                      }}
                    >
                      Share
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {canShare ? (
          <section aria-label="People with access" className="space-y-2">
            <h3 className="font-semibold text-ink">People with access</h3>
            <ul className="divide-y divide-border rounded-lg border border-border">
              <li className="flex items-center gap-3 px-3 py-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-subtle text-ink-muted" aria-hidden>
                  <Users className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">Everyone at Viewer and above</span>
                  <span className="block text-xs text-ink-muted">
                    {fileLimited ? "Restricted: watermarked, no downloads, until it is lifted." : "See it clean and download it."}
                  </span>
                </span>
              </li>
              {rows === null ? (
                <li className="px-3 py-2 text-xs text-ink-muted">Loading…</li>
              ) : (
                rows.map((row) => (
                  <li key={row.userId} className="flex flex-wrap items-center gap-3 px-3 py-2 sm:flex-nowrap">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-tint text-xs font-semibold text-primary-strong" aria-hidden>
                      {(row.displayName ?? row.email).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{row.displayName ?? row.email}</span>
                      <span className="block truncate text-xs text-ink-muted">
                        {row.active ? `Guest · ${row.email}` : "Deactivated, so this gives nothing."}
                      </span>
                      {row.active ? (
                        <AccessExpiryEditor
                          expiresAt={row.expiresAt}
                          disabled={busy}
                          what={row.displayName ?? row.email}
                          onSave={(expires) => saveShare(row.userId, row.level, expires)}
                        />
                      ) : null}
                    </span>
                    <label className="sr-only" htmlFor={`${levelId}-${row.userId}`}>
                      Access for {row.displayName ?? row.email}
                    </label>
                    <select
                      id={`${levelId}-${row.userId}`}
                      className="field h-9"
                      value={row.level}
                      disabled={busy || !row.active}
                      onChange={(event) => void saveShare(row.userId, event.target.value === "full" ? "full" : "viewer")}
                    >
                      <option value="viewer">{PERSON_LEVEL_LABEL.viewer}</option>
                      <option value="full">{PERSON_LEVEL_LABEL.full}</option>
                    </select>
                    <Tooltip label="Remove access" ariaLabel={`Remove access for ${row.displayName ?? row.email}`}>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void saveShare(row.userId, "none")}>
                        <X aria-hidden />
                      </button>
                    </Tooltip>
                  </li>
                ))
              )}
            </ul>
            {fileLimited ? (
              <p className="text-xs text-ink-muted">This file is restricted or expired, so it stays watermarked for guests even when shared.</p>
            ) : null}
          </section>
        ) : null}

        {canShare ? (
          <section aria-labelledby={linkLabel} className="space-y-2">
            <h3 id={linkLabel} className="font-semibold text-ink">
              General access
            </h3>
            {link === null ? (
              <p className="text-xs text-ink-muted">Loading…</p>
            ) : !link.links_on ? (
              <p className="text-xs text-ink-muted">Share links are turned off. An admin can turn them on in Settings, Sharing.</p>
            ) : !link.ready ? (
              <p className="alert alert-warning px-2 py-1 text-xs" role="status">
                A link for one file needs a database update. Ask the Director to apply it.
              </p>
            ) : (
              <div className="space-y-2 rounded-lg border border-border px-3 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${link.mode === "off" ? "bg-subtle text-ink-muted" : "bg-primary-tint text-primary-strong"}`}
                    aria-hidden
                  >
                    {link.mode === "off" ? <Lock className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <label className="sr-only" htmlFor={`${linkLabel}-who`}>
                      Who can open the link
                    </label>
                    <select
                      id={`${linkLabel}-who`}
                      className="field h-9 font-medium"
                      value={link.mode === "off" ? "off" : "anyone"}
                      disabled={busy}
                      onChange={(event) => void saveLink(event.target.value === "off" ? "off" : "watermarked")}
                    >
                      <option value="off">Off (no link)</option>
                      <option value="anyone" disabled={fileLimited}>
                        Anyone with the link
                      </option>
                    </select>
                    <p className="mt-1 text-xs text-ink-muted">{FILE_LINK_MODE_HINT[link.mode]}</p>
                  </div>
                  {link.mode !== "off" ? (
                    <>
                      <label className="sr-only" htmlFor={`${linkLabel}-what`}>
                        What the link shows
                      </label>
                      <select
                        id={`${linkLabel}-what`}
                        className="field h-9"
                        value={link.mode}
                        disabled={busy}
                        onChange={(event) => void saveLink(event.target.value === "full" ? "full" : "watermarked")}
                      >
                        <option value="watermarked">{FILE_LINK_MODE_LABEL.watermarked}</option>
                        <option value="full">{FILE_LINK_MODE_LABEL.full}</option>
                      </select>
                    </>
                  ) : null}
                </div>
                {link.mode === "off" ? (
                  <AccessExpiryPicker value={linkExpiry} onChange={setLinkExpiry} label="A new link works for" disabled={busy || fileLimited} compact />
                ) : (
                  <AccessExpiryEditor
                    expiresAt={link.expiresAt}
                    disabled={busy}
                    what="the link"
                    onSave={(expires) => saveLink(link.mode, expires)}
                  />
                )}
                {link.mode !== "off" && linkUrl ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input readOnly value={linkUrl} aria-label="The link" className="field h-9 min-w-0 flex-1 font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy("link", linkUrl)}>
                      <Link2 aria-hidden />
                      {copied === "link" ? "Copied" : "Copy link"}
                    </button>
                  </div>
                ) : null}
                {fileLimited ? (
                  <p className="text-xs text-ink-muted">Restricted and expired files are left off links. Lift the restriction first.</p>
                ) : null}
              </div>
            )}
          </section>
        ) : (
          <p className="text-xs text-ink-muted">
            Anyone who can open ALMDAM files can use this page link. Only approvers and admins share with guests or make a link
            for people outside ALMDAM.
          </p>
        )}

        <p aria-live="polite" className={notice ? (notice.ok ? "text-xs text-success" : "text-xs text-danger") : "sr-only"}>
          {notice?.text ?? (copied?.endsWith(":failed") ? "Copying was blocked. Select the address and copy it." : "")}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy("page", pageUrl)}>
            <Link2 aria-hidden />
            {copied === "page" ? "Copied" : "Copy link to this page"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
