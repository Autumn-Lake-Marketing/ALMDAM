"use client";

import { useRef, type KeyboardEvent } from "react";
import {
  applyPastedTagText,
  applyTypedTagText,
  removeTagLabel,
  tagKeyAction,
  tagsWithTyped,
  TAG_INPUT_PLACEHOLDER,
} from "@/lib/tag-input-rules";

/**
 * The one tag field (lib/tag-input-rules.ts). Enter, a comma, or a semicolon turns what is typed
 * into a chip, clears the box, and never submits the form around it (Enter on an empty box does
 * nothing). Pasting "a, b, c" makes three chips. Backspace in an empty box removes the last chip;
 * each chip has its own remove button. Leaving the field adds what is typed. Duplicates are
 * ignored (case-insensitive, first spelling kept).
 *
 * Controlled: the parent holds the chips and the half-typed text, so it can send both
 * (`tagsWithTyped` / `tagFieldValue`) and nothing typed is lost.
 *
 * The text box comes first in the DOM (drawn after the chips with `order-last`): a `<label>`
 * wrapped around the field targets its first labelable child, and if that were a chip's remove
 * button, clicking the caption or the box would remove a tag. This way it focuses the box.
 *
 * `chips={false}` draws only the box (the file page, where the saved tag list is the chips): every
 * commit hands the new words to `onChange` and the parent saves them.
 */
export function TagInput({
  tags,
  input,
  onChange,
  disabled = false,
  id,
  ariaLabel,
  ariaLabelledBy,
  placeholder = TAG_INPUT_PLACEHOLDER,
  chips = true,
  className,
  inputClassName,
  maxLength,
}: {
  tags: readonly string[];
  input: string;
  onChange: (tags: string[], input: string) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  /** Shown while there are no chips. */
  placeholder?: string;
  /** false: no chips are drawn (the parent shows saved tags itself). */
  chips?: boolean;
  /** The outer box (chips and input). */
  className?: string;
  inputClassName?: string;
  maxLength?: number;
}) {
  // A real composition (IME) is never cut up; a plain Enter always commits (isComposingKey).
  const composing = useRef(false);
  const compositionEndedAt = useRef<number | null>(null);

  function commit() {
    if (!input.trim()) return;
    onChange(tagsWithTyped(tags, input), "");
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const native = e.nativeEvent;
    // A key the browser says is not part of a composition: any composition we tracked is over.
    if (!native.isComposing && native.keyCode !== 229) composing.current = false;
    const action = tagKeyAction(
      {
        key: e.key,
        isComposing: native.isComposing,
        keyCode: native.keyCode,
        composing: composing.current,
        sinceCompositionEnd:
          compositionEndedAt.current === null ? undefined : e.timeStamp - compositionEndedAt.current,
      },
      { input, tagCount: chips ? tags.length : 0 },
    );
    if (action === "commit" || action === "block") {
      // Never let the key reach the form (implicit submit) or a parent's key handler.
      e.preventDefault();
      e.stopPropagation();
      if (action === "commit") commit();
    } else if (action === "remove_last") {
      e.preventDefault();
      onChange(tags.slice(0, -1), "");
    }
  }

  const field = (
    <input
      type="text"
      id={id}
      value={input}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      maxLength={maxLength}
      onChange={(e) => {
        // Phone keyboards that send no key name for "," still split here; not while composing.
        const isComposing = (e.nativeEvent as InputEvent).isComposing === true || composing.current;
        const next = applyTypedTagText(tags, e.target.value, isComposing);
        onChange(next.tags, next.input);
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        compositionEndedAt.current = e.timeStamp;
        const next = applyTypedTagText(tags, e.currentTarget.value);
        if (next.input !== e.currentTarget.value) onChange(next.tags, next.input);
      }}
      onPaste={(e) => {
        const target = e.currentTarget;
        const next = applyPastedTagText(tags, input, e.clipboardData.getData("text"), {
          start: target.selectionStart ?? input.length,
          end: target.selectionEnd ?? input.length,
        });
        if (!next) return;
        e.preventDefault();
        onChange(next.tags, next.input);
      }}
      onKeyDown={onKeyDown}
      onBlur={() => {
        composing.current = false;
        commit();
      }}
      enterKeyHint="done"
      autoComplete="off"
      disabled={disabled}
      placeholder={chips && tags.length > 0 ? "" : placeholder}
      className={`${chips ? "order-last " : ""}${
        inputClassName ??
        "min-w-[8rem] flex-1 bg-transparent py-0.5 text-sm outline-none ring-0 focus:outline-none focus-visible:outline-none!"
      }`}
    />
  );

  if (!chips) return field;

  return (
    <div
      className={
        className ??
        "mt-1 flex min-h-[2.25rem] flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface px-2 py-1 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus"
      }
    >
      {field}
      {tags.map((t) => (
        <span
          key={t.toLowerCase()}
          className="inline-flex items-center gap-1 rounded-full border border-border bg-subtle py-0.5 pl-2 pr-1 text-xs font-medium text-ink"
        >
          {t}
          <button
            type="button"
            aria-label={removeTagLabel(t)}
            disabled={disabled}
            onClick={() => onChange(tags.filter((x) => x !== t), input)}
            className="flex h-4 w-4 items-center justify-center rounded-full text-ink-muted hover:bg-border hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus disabled:opacity-50"
          >
            <span aria-hidden>×</span>
          </button>
        </span>
      ))}
    </div>
  );
}
