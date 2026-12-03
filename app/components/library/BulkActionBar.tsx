"use client";

import { useState } from "react";
import { TagInput } from "@/app/components/TagInput";
import { tagFieldValue } from "@/lib/tag-input-rules";
import { LoaderCircle, X } from "lucide-react";
import { canDownload, type AppRole } from "@/lib/auth-rules";
import { bulkActionAllowed } from "@/lib/bulk-action-rules";
import { useAccess } from "@/app/components/ui/AccessContext";
import { BULK_MAX_IDS, type BulkResult } from "@/lib/bulk";
import { BULK_RESULT_ID } from "@/app/components/library/bulkResult";

export { BULK_RESULT_ID, decodeBulkResultHeader } from "@/app/components/library/bulkResult";
import type { DownloadPresetOption } from "@/app/components/DownloadPresetPicker";
import { menuSections, menuSizeFromPreset } from "@/lib/download-sizes";

/** The words on the result line: "3 succeeded, 1 failed", or "3 updated, 1 not changed" for Re-run AI tags. */
export type BulkResultWords = { ok: string; failed: string };


function BulkResultPanel({
  result,
  names,
  words = { ok: "succeeded", failed: "failed" },
}: {
  result: BulkResult;
  names: ReadonlyMap<string, string>;
  words?: BulkResultWords;
}) {
  const [open, setOpen] = useState(result.failed.length > 0);
  const succeeded = result.ok.length;
  const failed = result.failed.length;
  const queued = result.queued?.length ?? 0;
  return (
    <div id={BULK_RESULT_ID} tabIndex={-1} className="min-w-0 text-sm outline-none" role="status">
      <p>
        <span className="font-semibold tabular-nums text-ink">{succeeded}</span> {words.ok}
        {failed > 0 ? (
          <>
            {", "}
            <span className="font-semibold tabular-nums text-danger">{failed}</span> {words.failed}
          </>
        ) : null}
        .
      </p>
      {queued > 0 ? (
        <p className="text-xs text-ink-muted">
          {queued === 1 ? "1 file is" : `${queued} files are`} waiting: the AI reads {queued === 1 ? "it" : "them"} again in
          tonight&apos;s batch.
        </p>
      ) : null}
      {failed > 0 ? (
        <button type="button" className="text-xs font-medium text-ink-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          {open ? "Hide reasons" : "Show reasons"}
        </button>
      ) : null}
      {open && failed > 0 ? (
        <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto text-xs text-danger">
          {result.failed.map((row) => (
            <li key={`${row.id}:${row.reason}`}>
              <span className="font-medium text-ink">{names.get(row.id) ?? row.id}</span>
              {": "}
              {row.reason}
            </li>
          ))}
        </ul>
      ) : null}
      {result.separate && result.separate.length > 0 ? (
        <div className="mt-1 text-xs">
          <p className="text-ink-muted">
            {result.separate.length === 1 ? "1 file is" : `${result.separate.length} files are`} too large for a ZIP.
            Download {result.separate.length === 1 ? "it" : "them"} one at a time:
          </p>
          <ul className="mt-1 max-h-36 space-y-1 overflow-y-auto">
            {result.separate.map((file) => (
              <li key={file.id}>
                <a className="link" href={file.url}>
                  {file.filename}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function BulkActionBar({
  count,
  role,
  presets,
  collections,
  busy,
  error,
  result,
  resultWords,
  names,
  onClear,
  onAddTags,
  onRemoveTags,
  onCollection,
  onApprove,
  onArchive,
  onAiTags,
  onDownload,
  aiTagging = true,
  expiryEnabled = true,
  onSetExpiry,
  onRequestAccess,
}: {
  count: number;
  role: AppRole;
  presets: readonly DownloadPresetOption[];
  collections: readonly { id: string; name: string }[];
  busy: boolean;
  error: string | null;
  result: BulkResult | null;
  /** Words for the result line (Re-run AI tags says "updated" and "not changed"). */
  resultWords?: BulkResultWords;
  names: ReadonlyMap<string, string>;
  onClear: () => void;
  onAddTags: (tags: string) => void;
  onRemoveTags: (tags: string) => void;
  onCollection: (collectionId: string) => void;
  onApprove: () => void;
  onArchive: () => void;
  onAiTags: () => void;
  onDownload: (preset: string) => void;
  aiTagging?: boolean;
  expiryEnabled?: boolean;
  onSetExpiry?: (expiresAt: string, action: "restrict" | "archive") => void;
  /** Guests (batch 10-28, item 3): ask to see the selected files clean, or download them. */
  onRequestAccess?: () => void;
}) {
  const [tagChips, setTagChips] = useState<string[]>([]);
  const [tagText, setTagText] = useState("");
  // Chips plus a tag still being typed, comma-joined as POST /api/assets/bulk reads them.
  const tags = tagFieldValue(tagChips, tagText);
  const [collectionId, setCollectionId] = useState(collections[0]?.id ?? "");
  const [preset, setPreset] = useState(presets.find((item) => item.slug === "original")?.slug ?? presets[0]?.slug ?? "original");
  const sizeSections = menuSections(
    presets.map(menuSizeFromPreset),
    { mime: "image/jpeg" },
  );
  const [expiresOn, setExpiresOn] = useState("");
  const [expiryAction, setExpiryAction] = useState<"restrict" | "archive">("restrict");
  // Each button follows the same rule as POST /api/assets/bulk (lib/bulk-action-rules.ts): the
  // person's role plus their access grants, not the role alone.
  const access = useAccess(role);
  const canEdit = bulkActionAllowed(access, "add_to_collection");
  const canAiTags = bulkActionAllowed(access, "ai_tags");
  const canTag = bulkActionAllowed(access, "add_tags");
  const canGetFiles = canDownload(role) && bulkActionAllowed(access, "download");
  const canApprove = bulkActionAllowed(access, "approve");
  const canArchive = bulkActionAllowed(access, "archive");
  const canExpire = bulkActionAllowed(access, "set_expiry");
  const overCap = count > BULK_MAX_IDS;

  if (count <= 0) return null;

  return (
    <div className="bulk-bar-motion fixed bottom-0 left-0 right-[var(--upload-rail-w,0px)] z-40 border-t border-border bg-surface/95 shadow-pop backdrop-blur">
      <div className="mx-auto flex max-w-[90rem] flex-col gap-3 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm font-medium text-ink" aria-live="polite">
            <span className="tabular-nums">{count}</span> selected
          </p>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClear} disabled={busy}>
            <X aria-hidden />
            Clear
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {role === "guest" && onRequestAccess ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" disabled={busy || overCap} onClick={onRequestAccess}>
                Request access
              </button>
              <span className="text-xs text-ink-muted">Ask to see these files without the watermark, or to download them.</span>
            </>
          ) : null}
          {canGetFiles ? (
            <>
              <label className="flex items-center gap-2 text-sm text-ink">
                <span className="sr-only">Download size</span>
                <select
                  className="field h-9"
                  value={preset}
                  disabled={busy || overCap}
                  aria-label="Download size"
                  onChange={(event) => setPreset(event.target.value)}
                >
                  {presets.length === 0 ? <option value="original">Original</option> : null}
                  {sizeSections.map((section) => (
                    <optgroup key={section.id} label={section.label}>
                      {section.items.map((item) => (
                        <option key={item.slug} value={item.slug}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || overCap} onClick={() => onDownload(preset)}>
                Download ZIP
              </button>
            </>
          ) : null}

          {canTag ? (
            <>
              <div className="min-w-[12rem] flex-1">
                <TagInput
                  tags={tagChips}
                  input={tagText}
                  disabled={busy || overCap}
                  ariaLabel="Tags to add or remove"
                  inputClassName="min-w-[4rem] flex-1 bg-transparent py-0.5 text-sm outline-none ring-0 focus:outline-none focus-visible:outline-none!"
                  className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface px-2 py-1 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus"
                  onChange={(nextTags, nextText) => {
                    setTagChips(nextTags);
                    setTagText(nextText);
                  }}
                />
              </div>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || overCap || !tags.trim()} onClick={() => onAddTags(tags)}>
                Add tags
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || overCap || !tags.trim()} onClick={() => onRemoveTags(tags)}>
                Remove tags
              </button>
            </>
          ) : null}

          {canEdit ? (
            <>
              <label className="flex items-center gap-2 text-sm text-ink">
                <span className="sr-only">Collection</span>
                <select
                  className="field h-9 max-w-[14rem]"
                  value={collectionId}
                  disabled={busy || overCap || collections.length === 0}
                  aria-label="Collection"
                  onChange={(event) => setCollectionId(event.target.value)}
                >
                  {collections.length === 0 ? <option value="">No collections yet</option> : null}
                  {collections.map((collection) => (
                    <option key={collection.id} value={collection.id}>
                      {collection.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy || overCap || !collectionId}
                onClick={() => onCollection(collectionId)}
              >
                Add to collection
              </button>
            </>
          ) : null}

          {canAiTags && aiTagging ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy || overCap} onClick={onAiTags}>
              Re-run AI tags
            </button>
          ) : null}

          {canApprove ? (
            <button type="button" className="btn btn-success btn-sm" disabled={busy || overCap} onClick={onApprove}>
              Approve
            </button>
          ) : null}

          {canArchive ? (
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy || overCap} onClick={onArchive}>
              Archive
            </button>
          ) : null}
          {canExpire ? (
            <>
              {expiryEnabled && onSetExpiry ? (
                <>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <span className="sr-only">Expires on</span>
                    <input
                      type="date"
                      className="field h-9"
                      value={expiresOn}
                      disabled={busy || overCap}
                      aria-label="Expires on"
                      onChange={(event) => setExpiresOn(event.target.value)}
                    />
                  </label>
                  <select
                    className="field h-9"
                    value={expiryAction}
                    disabled={busy || overCap}
                    aria-label="Expiry action"
                    onChange={(event) => setExpiryAction(event.target.value === "archive" ? "archive" : "restrict")}
                  >
                    <option value="restrict">Restrict</option>
                    <option value="archive">Archive</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || overCap || !expiresOn}
                    onClick={() => onSetExpiry(expiresOn, expiryAction)}
                  >
                    Set expiry
                  </button>
                </>
              ) : null}
            </>
          ) : null}

          {busy ? (
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Working…
            </span>
          ) : null}
        </div>

        {overCap ? (
          <p role="alert" className="text-sm text-danger">
            Bulk actions run on at most {BULK_MAX_IDS} assets. Clear some and try again.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        {result ? (
          <BulkResultPanel
            key={`${result.ok.join(",")}|${result.failed.map((row) => `${row.id}:${row.reason}`).join("|")}`}
            result={result}
            names={names}
            words={resultWords}
          />
        ) : null}
      </div>
    </div>
  );
}
