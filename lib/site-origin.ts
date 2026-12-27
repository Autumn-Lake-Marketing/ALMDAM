/** Public address of ALMDAM. ALMDAM_ORIGIN is optional and public. */
export const DEFAULT_SITE_ORIGIN = "https://assets.autumnlakemarketing.com";

export function resolveSiteOrigin(value: string | undefined): string {
  const trimmed = value?.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_SITE_ORIGIN;
  try {
    const url = new URL(trimmed);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    ) {
      return url.origin;
    }
  } catch {
    // Fall back to the default address.
  }
  return DEFAULT_SITE_ORIGIN;
}

export const SITE_ORIGIN = resolveSiteOrigin(process.env.ALMDAM_ORIGIN);
