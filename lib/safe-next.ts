const PROBE_ORIGIN = "http://x.invalid";

/**
 * Relative in-app path only (open-redirect guard). The one check behind
 * `sanitizeNextPath`, `safeNextPath`, and Dropbox `safeReturnTo`.
 *
 * Accepts a path that starts with a single `/`. Returns null for empty input,
 * protocol-relative URLs (`//`), any backslash, any control character
 * (below 0x20, or 0x7f — browsers strip tabs and newlines, so `/\t/evil.com`
 * becomes `//evil.com`), and anything that resolves to another origin.
 */
export function sanitizeNextPath(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x5c /* \ */) return null;
  }
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  try {
    if (new URL(trimmed, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return null;
  } catch {
    return null;
  }
  return trimmed;
}

