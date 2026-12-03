/**
 * Every tag field in ALMDAM (one component, `TagInput` in app/components/TagInput.tsx): public
 * upload links, the upload-link editor (Auto tags, Preset tags), Upload, Branding upload, Dropbox,
 * Review rows and Bulk labels, the Library bulk bar, and the file page (Add tag, Edit labels).
 * Pure and browser-safe.
 *
 * Enter, a comma, or a semicolon turns the typed text into a tag chip and never submits the form
 * around it. Some phone keyboards (Android) send no key name for a comma, so the typed value is
 * split too; pasting "a, b, c" makes three tags. Nothing happens while an input method is really
 * composing (IME), so composed text is never cut up halfway; a plain Enter always commits. Text
 * still being typed is added when the form is sent (`tagsWithTyped`), so nothing typed is lost.
 */

/** Characters that end a tag while typing or in pasted text. */
export const TAG_SEPARATOR_RE = /[,;\n\r]/;
const TAG_SPLIT_RE = /[,;\n\r]+/;

/** Trimmed parts, empty ones dropped. */
export function splitTagText(raw: string): string[] {
  return raw
    .split(TAG_SPLIT_RE)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Adds each new tag once, ignoring case; keeps the first spelling and the order. */
export function mergeTags(existing: readonly string[], added: readonly string[]): string[] {
  const out = [...existing];
  for (const tag of added) {
    const name = tag.trim();
    if (name && !out.some((t) => t.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

export type TagKeyInput = {
  key: string;
  /** KeyboardEvent.isComposing. */
  isComposing?: boolean;
  /** 229 while an IME holds the key. Also sent by some keyboards and extensions for a plain key. */
  keyCode?: number;
  /** The field saw compositionstart and no compositionend yet. */
  composing?: boolean;
  /** Milliseconds since the field's last compositionend (undefined: none seen). */
  sinceCompositionEnd?: number;
};

/**
 * Safari fires the Enter that confirms an IME choice after compositionend, with keyCode 229 and
 * isComposing false. Only a 229 that close to a real composition is treated as part of it.
 */
export const COMPOSITION_ENTER_WINDOW_MS = 100;

/**
 * True only while an input method is really composing. The browser's own `isComposing` wins. A
 * keyCode of 229 counts only while the field is between compositionstart and compositionend, or
 * right after compositionend (Safari's confirming Enter). Anything else is a normal key, so a
 * plain Enter (keyCode 13, or 229 with no composition seen) is never ignored, and a composition
 * flag that got stuck (a missed compositionend) can never let Enter through to the form.
 */
export function isComposingKey(event: TagKeyInput): boolean {
  if (event.isComposing === true) return true;
  if (event.keyCode !== 229) return false;
  if (event.composing === true) return true;
  return (
    event.sinceCompositionEnd !== undefined &&
    event.sinceCompositionEnd >= 0 &&
    event.sinceCompositionEnd <= COMPOSITION_ENTER_WINDOW_MS
  );
}

/**
 * What a key press in a tag chip field does. `commit` and `block` both mean: prevent the default
 * (so the form is never submitted and the comma is not typed); `block` adds nothing. An Enter the
 * field holds back for a composition (a 229 during or just after one) is still blocked, so it can
 * never submit the form; only an Enter the browser itself marks `isComposing` is left to the IME.
 * Tab is left alone (it moves focus; leaving the field adds the tag).
 */
export function tagKeyAction(
  event: TagKeyInput,
  state: { input: string; tagCount: number },
): "commit" | "block" | "remove_last" | null {
  if (isComposingKey(event)) return event.key === "Enter" && event.isComposing !== true ? "block" : null;
  if (event.key === "Enter" || event.key === "," || event.key === ";") return "commit";
  if (event.key === "Backspace" && state.input === "" && state.tagCount > 0) return "remove_last";
  return null;
}

/** Plain comma-separated text fields (the public form's "Who made this?"): Enter never submits. */
export function plainListKeyBlocks(event: TagKeyInput): boolean {
  return !isComposingKey(event) && event.key === "Enter";
}

/**
 * The field's new value as typed. Text before the last separator becomes tags; what follows stays
 * in the field. While composing, the value is kept as it is.
 */
export function applyTypedTagText(
  tags: readonly string[],
  value: string,
  composing = false,
): { tags: string[]; input: string } {
  if (composing || !TAG_SEPARATOR_RE.test(value)) return { tags: [...tags], input: value };
  const parts = value.split(TAG_SEPARATOR_RE);
  const rest = parts.pop() ?? "";
  return { tags: mergeTags(tags, splitTagText(parts.join(","))), input: rest.replace(/^\s+/, "") };
}

/**
 * Pasted text with a separator in it becomes tags, all of it (with whatever was already typed).
 * Null: no separator, so the browser pastes as usual.
 */
export function applyPastedTagText(
  tags: readonly string[],
  input: string,
  pasted: string,
  selection: { start: number; end: number } = { start: input.length, end: input.length },
): { tags: string[]; input: string } | null {
  if (!TAG_SEPARATOR_RE.test(pasted)) return null;
  const whole = input.slice(0, selection.start) + pasted + input.slice(selection.end);
  return { tags: mergeTags(tags, splitTagText(whole)), input: "" };
}

/** Chips plus the half-typed text: what a form sends, so nothing typed is lost. */
export function tagsWithTyped(tags: readonly string[], input: string): string[] {
  return mergeTags(tags, splitTagText(input));
}

/** Every tag, the half-typed one included, comma-joined (Auto tags and the bulk bar send this). */
export function tagFieldValue(tags: readonly string[], input: string): string {
  return tagsWithTyped(tags, input).join(", ");
}

/** Words whose save failed, back in front of what is in the box, ending in a separator. */
export function restoreTagWords(words: readonly string[], current: string): string {
  const back = words.filter((w) => w.trim()).join(", ");
  if (!back) return current;
  return `${back}, ${current.replace(/^[\s,;]+/, "")}`;
}

/** A chip's remove button: its accessible name. */
export function removeTagLabel(tag: string): string {
  return `Remove tag ${tag}`;
}

/** The placeholder on an empty tag field. */
export const TAG_INPUT_PLACEHOLDER = "Type a tag and press Enter";
