/** Input types that take typed text. Checkboxes, radios, buttons, and sliders do not. */
const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

export type FocusTarget = {
  tagName: string;
  type?: string | null;
  isContentEditable?: boolean;
  role?: string | null;
};

/**
 * Whether a key press should be left alone because the person is typing: a text input, a
 * textarea, a select (type-ahead), an editable field, or a text box role.
 */
export function isTypingTarget(target: FocusTarget | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return TEXT_INPUT_TYPES.has((target.type ?? "").toLowerCase());
  const role = (target.role ?? "").toLowerCase();
  return role === "textbox" || role === "searchbox" || role === "combobox";
}
