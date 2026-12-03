"use client";

import { useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { TagInput } from "@/app/components/TagInput";
import { restoreTagWords } from "@/lib/tag-input-rules";
import { AI_TAG_LABEL, moreAiTagsLabel, visibleTagItems, type TagListItem } from "@/lib/tag-list-rules";

/**
 * The AI symbol on a tag the image reading added (batch 10-28, item 2). A small sparkle with the
 * tooltip and accessible name "Added by AI"; it takes keyboard focus so the tip is reachable without
 * a mouse.
 */
export function AiTagMark() {
  return (
    <Tooltip label={AI_TAG_LABEL}>
      <span
        role="img"
        tabIndex={0}
        className="-ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-primary-strong focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Sparkles className="h-3 w-3" aria-hidden />
      </span>
    </Tooltip>
  );
}

/**
 * One list of a file's tags (lib/tag-list-rules.ts): people's tags, then AI tags marked with the AI
 * symbol. With `onRemove` each tag has a remove button; with `onAdd` an "Add tag" field ends the list
 * (the shared TagInput: Enter, a comma, or a semicolon saves the tag; leaving the field saves what
 * was typed). Words committed while a save is running wait and are saved right after it, and words
 * whose save failed go back into the field, so nothing typed is lost.
 * People who cannot edit tags get the plain list. Every person's tag shows; only the first four AI
 * tags do, then a "+N" chip opens the rest and "Show less" folds them again (Oct 29, 2026, item 4).
 */
export function TagList({
  items,
  onRemove,
  onAdd,
  busy = false,
  error = null,
  emptyLabel = "No tags",
}: {
  items: readonly TagListItem[];
  onRemove?: (item: TagListItem) => void;
  /** Resolves true when the words were saved (the field then clears). */
  onAdd?: (words: string) => Promise<boolean>;
  busy?: boolean;
  error?: string | null;
  emptyLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  // Words waiting to be saved, one save at a time (two PATCHes in flight could land out of order).
  const queue = useRef<string[]>([]);
  const saving = useRef(false);
  const [kick, setKick] = useState(0);

  function flush() {
    if (!onAdd || busy || saving.current || queue.current.length === 0) return;
    const words = queue.current.splice(0);
    saving.current = true;
    const settle = (saved: boolean) => {
      saving.current = false;
      // Words that did not save go back into the box, ending in a separator, so new typing starts
      // a new word; the next keystroke, commit, or leaving the field tries them again.
      if (!saved) setDraft((cur) => restoreTagWords(words, cur));
      // Anything committed meanwhile is saved by the next render's flush (fresh tags).
      if (queue.current.length > 0) setKick((k) => k + 1);
    };
    void onAdd(words.join(",")).then(settle, () => settle(false));
  }

  useEffect(() => {
    flush();
    // flush reads the latest props through this render; run it when a save ends or words wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, kick]);
  const { shown, hidden, collapsible } = visibleTagItems(items, expanded);
  // The chip that was pressed disappears; keep keyboard focus on its counterpart.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    toggleRef.current?.focus();
  }, [expanded]);
  return (
    <div>
      <ul className="mt-1 flex flex-wrap items-center gap-2" aria-label="Tags">
        {items.length === 0 && !onAdd ? <li className="text-sm text-ink-muted">{emptyLabel}</li> : null}
        {shown.map((item) => (
          <li key={item.name} className="badge">
            {item.ai ? <AiTagMark /> : null}
            <span>{item.name}</span>
            {onRemove ? (
              <Tooltip label="Remove tag" ariaLabel={`Remove ${item.ai ? "AI tag" : "tag"} ${item.name}`}>
                <button
                  type="button"
                  disabled={busy}
                  // Keep focus in Add tag: its blur would start a save (busy) and drop this click.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onRemove(item)}
                  className="-mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-ink-faint hover:bg-border hover:text-ink disabled:opacity-50"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </Tooltip>
            ) : null}
          </li>
        ))}
        {hidden > 0 ? (
          <li>
            <button
              type="button"
              className="badge hover:bg-border focus-visible:outline-2 focus-visible:outline-primary"
              aria-label={moreAiTagsLabel(hidden)}
              aria-expanded={false}
              ref={toggleRef}
              onClick={() => {
                moved.current = true;
                setExpanded(true);
              }}
            >
              +{hidden}
            </button>
          </li>
        ) : null}
        {collapsible ? (
          <li>
            <button
              type="button"
              className="badge hover:bg-border focus-visible:outline-2 focus-visible:outline-primary"
              aria-expanded={true}
              ref={toggleRef}
              onClick={() => {
                moved.current = true;
                setExpanded(false);
              }}
            >
              Show less
            </button>
          </li>
        ) : null}
        {onAdd ? (
          <li>
            <div className="inline-flex items-center">
              <label className="sr-only" htmlFor="add-tag-field">
                Add tag
              </label>
              <TagInput
                chips={false}
                id="add-tag-field"
                tags={[]}
                input={draft}
                placeholder="Add tag"
                maxLength={200}
                onChange={(words, rest) => {
                  setDraft(rest);
                  if (words.length === 0) return;
                  queue.current.push(...words);
                  flush();
                }}
                inputClassName="h-6 w-28 rounded-full border border-dashed border-border-strong bg-transparent px-2.5 text-xs text-ink placeholder:text-ink-faint focus:w-40 focus:border-solid focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </li>
        ) : null}
      </ul>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
