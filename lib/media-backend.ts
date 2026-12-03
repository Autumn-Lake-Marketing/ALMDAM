/**
 * Which backend makes previews and download sizes. Pure.
 *
 * Since Nov 17, 2026 (Cloudinary removal) the in-house image engine is the only backend that
 * runs: whenever R2 and a signing secret are configured, every preview and size comes from
 * `/api/media`. The admin switch `r2_image_engine_enabled` and `MEDIA_BACKEND=cloudinary` no
 * longer send pictures anywhere else (they are read only to say so in Settings).
 *
 * `cloudinary` is kept as the name of the "not configured" state (local development and the test
 * harness have no R2): links keep the old string format so pages still render, and nothing on the
 * server calls Cloudinary (lib/media-fetch.ts answers 404 there). Production always has R2.
 */

export const MEDIA_BACKENDS = ["cloudinary", "r2"] as const;
export type MediaBackend = (typeof MEDIA_BACKENDS)[number];

export function parseMediaBackend(value: string | null | undefined): MediaBackend | null {
  const lower = (value ?? "").trim().toLowerCase();
  return (MEDIA_BACKENDS as readonly string[]).includes(lower) ? (lower as MediaBackend) : null;
}

export type MediaBackendState = {
  /** What actually runs: `r2` (the engine), or `cloudinary` = not configured (no R2 or no secret). */
  backend: MediaBackend;
  /** Always `r2` now: the engine is the only backend. */
  requested: "r2";
  /** The retired ways of asking for Cloudinary that are still set, so Settings can say they are ignored. */
  ignored: { env: boolean; settingOff: boolean };
  /** Why the engine cannot run here. */
  blocked: "r2_not_configured" | "no_signing_secret" | null;
};

export function resolveMediaBackend(input: {
  env: string | null | undefined;
  settingOn: boolean;
  r2Ready: boolean;
  signingReady: boolean;
}): MediaBackendState {
  const ignored = { env: parseMediaBackend(input.env) === "cloudinary", settingOff: !input.settingOn };
  if (!input.r2Ready) return { backend: "cloudinary", requested: "r2", ignored, blocked: "r2_not_configured" };
  if (!input.signingReady) return { backend: "cloudinary", requested: "r2", ignored, blocked: "no_signing_secret" };
  return { backend: "r2", requested: "r2", ignored, blocked: null };
}

/** Plain words for Settings → Integrations. */
export function describeMediaBackend(state: MediaBackendState): { headline: string; detail: string } {
  const notes: string[] = [];
  if (state.ignored.env) notes.push("MEDIA_BACKEND=cloudinary is set in Vercel but is ignored now.");
  if (state.ignored.settingOff) notes.push("The old image engine switch is off, but it no longer changes anything.");
  const tail = notes.length > 0 ? ` ${notes.join(" ")}` : "";
  if (state.backend === "r2") {
    return {
      headline: "Our own image engine (Cloudflare R2)",
      detail: `Every preview, size, and watermark is made by ALMDAM from the original in R2. Cloudinary is no longer used.${tail}`,
    };
  }
  if (state.blocked === "no_signing_secret") {
    return {
      headline: "Pictures are not available",
      detail: `CRON_SECRET (or MEDIA_SIGNING_SECRET) is not set in Vercel, so picture links cannot be signed. Files still download as Original.${tail}`,
    };
  }
  return {
    headline: "Pictures are not available",
    detail: `Cloudflare R2 is not set up in Vercel (R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY), so the image engine cannot run.${tail}`,
  };
}
