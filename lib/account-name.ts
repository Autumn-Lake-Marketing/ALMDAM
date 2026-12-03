/**
 * The name the staff header shows: the profile name when there is one, otherwise the part of the
 * email before the "@". The full email is never shown in the header (it is inside the account menu).
 */
export function headerUsername(email: string, profileName?: string | null): string {
  const name = profileName?.trim();
  if (name) return name;
  const local = email.split("@")[0]?.trim() ?? "";
  return local || email;
}

/** Two letters for the avatar circle: first letters of the first two name parts. */
export function nameInitials(username: string): string {
  const parts = username.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : username.slice(0, 2);
  return letters.toUpperCase();
}
