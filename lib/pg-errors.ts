/** Postgres errors the app treats as "migration not applied yet". */

export function pgErrorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
}

export function isMissingRelation(error: unknown): boolean {
  const code = pgErrorCode(error);
  return code === "42P01" || code === "3F000" || code === "42883" || code === "42703";
}

/** Settings actions show this instead of the Postgres error page. */
export function friendlyDbMessage(error: unknown): string {
  const code = pgErrorCode(error);
  if (code === "42501") {
    return "That change needs a database permission that is not granted yet. Apply the latest migration, then try again.";
  }
  if (isMissingRelation(error)) {
    return "That setting is not in the database yet. Apply the latest migration, then try again.";
  }
  if (code === "23505") return "That value is already in use.";
  return "Could not save that change. Try again.";
}
