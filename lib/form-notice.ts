/** Result of a Settings form. Shown next to the button and as a toast. */

export type FormNotice = {
  ok: boolean;
  message: string;
  at: number;
};

export function notice(ok: boolean, message: string): FormNotice {
  return { ok, message, at: Date.now() };
}

export function isFormNotice(value: unknown): value is FormNotice {
  if (!value || typeof value !== "object") return false;
  const row = value as { ok?: unknown; message?: unknown; at?: unknown };
  return typeof row.ok === "boolean" && typeof row.message === "string" && typeof row.at === "number";
}
