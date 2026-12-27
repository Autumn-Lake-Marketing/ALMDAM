/**
 * Embed-link decisions. Pure: no database and no network.
 * The proxy calls embedDecision after release and expiry enforcement.
 */

import { randomBytes } from "node:crypto";
import { SITE_ORIGIN } from "./site-origin";
import { extensionForMime, isDownloadFormat, isOriginalOnlyMime } from "./download-presets";

export const EMBED_HIT_WINDOW_MS = 60_000;
export const EMBED_HIT_SAMPLE_AFTER = 2_000;
export const EMBED_ALT_MAX = 300;
export const EMBED_REASON_MAX = 200;

const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;
const SUFFIX_RE = /\.(jpg|png|webp)$/i;
const HOST_RE = /^[A-Za-z0-9.-]+(?::\d+)?$/;

export const EMBED_STATUS_BLOCK_REASONS = [
  "revoked",
  "not_approved",
  "archived",
  "expired",
  "restricted",
  "release",
] as const;

export type EmbedStatusBlockReason = (typeof EMBED_STATUS_BLOCK_REASONS)[number];

export type EmbedBlockReason = "disabled" | "missing" | EmbedStatusBlockReason | "unrenderable" | "upstream";

export type EmbedAsset = {
  status: string;
  expired_at: string | null;
  restriction_reason: string | null;
  /** A live link to a release that is expired or revoked. */
  blocked_release: boolean;
};

export type EmbedLinkState = {
  revoked_at: string | null;
};

export type EmbedFlagState = {
  embed_links_enabled: boolean;
  photo_releases_enabled: boolean;
};

export type EmbedDecision =
  | { serve: true }
  | { serve: false; httpStatus: 404 | 410; reason: EmbedBlockReason };

/**
 * Flag off is 404. A missing or revoked token, or an asset that is not
 * currently servable, is 410. Revoke stays 410 after the asset is approved
 * again. Status blocks clear when the asset is approved again.
 */
export function embedDecision(
  asset: EmbedAsset | null,
  link: EmbedLinkState | null,
  flags: EmbedFlagState,
): EmbedDecision {
  if (!flags.embed_links_enabled) return { serve: false, httpStatus: 404, reason: "disabled" };
  if (!link) return { serve: false, httpStatus: 410, reason: "missing" };
  if (link.revoked_at) return { serve: false, httpStatus: 410, reason: "revoked" };
  if (!asset) return { serve: false, httpStatus: 410, reason: "missing" };
  if (asset.expired_at) return { serve: false, httpStatus: 410, reason: "expired" };
  if (asset.status === "archived") return { serve: false, httpStatus: 410, reason: "archived" };
  if (asset.status === "restricted" || asset.restriction_reason) {
    return { serve: false, httpStatus: 410, reason: "restricted" };
  }
  if (asset.status !== "approved") return { serve: false, httpStatus: 410, reason: "not_approved" };
  if (flags.photo_releases_enabled && asset.blocked_release) {
    return { serve: false, httpStatus: 410, reason: "release" };
  }
  return { serve: true };
}

/** Daily audit + creator notice. Delivery failures and the off switch do not. */
export function embedBlockNotifies(reason: string): boolean {
  return (EMBED_STATUS_BLOCK_REASONS as readonly string[]).includes(reason);
}

export function embedPauseCopy(decision: EmbedDecision): string | null {
  if (decision.serve) return null;
  switch (decision.reason) {
    case "restricted":
    case "expired":
    case "release":
      return "Embeds paused while this asset is restricted";
    case "archived":
      return "This asset is archived. Embeds are off.";
    case "not_approved":
      return "Embeds are available after this asset is approved.";
    case "disabled":
      return "Embed links are turned off.";
    case "revoked":
      return "This embed is revoked.";
    default:
      return "Embeds are off for this asset.";
  }
}

export function newEmbedToken(): string {
  return randomBytes(18).toString("base64url");
}

/** `/e/<token>` or `/e/<token>.jpg`. The suffix is cosmetic; the bytes follow the preset. */
export function parseEmbedToken(segment: string): { token: string; extension: "jpg" | "png" | "webp" | null } | null {
  const raw = segment.trim();
  if (!raw || raw.includes("/") || raw.includes("\\") || raw.includes("..")) return null;
  const match = raw.match(SUFFIX_RE);
  let token = raw;
  let extension: "jpg" | "png" | "webp" | null = null;
  if (match && match.index != null && match.index > 0) {
    token = raw.slice(0, match.index);
    const ext = match[1].toLowerCase();
    if (ext === "jpg" || ext === "png" || ext === "webp") extension = ext;
  }
  if (!TOKEN_RE.test(token)) return null;
  return { token, extension };
}

/** Hostname only. A bad or empty Referer stores nothing. */
export function refererHost(header: string | null | undefined): string | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const url = new URL(trimmed);
    const host = url.hostname.toLowerCase();
    if (!host || host.length > 253 || host.includes("/") || host.includes("@")) return null;
    return host;
  } catch {
    return null;
  }
}

/**
 * Successful responses are logged in full until the window passes 2,000.
 * After that, 1 in 10 successful hits are logged. Blocked hits are always logged.
 */
export function shouldRecordEmbedHit(input: { countInWindow: number; served: boolean }): boolean {
  if (!input.served) return true;
  if (input.countInWindow <= EMBED_HIT_SAMPLE_AFTER) return true;
  return input.countInWindow % 10 === 0;
}

/**
 * Embeds only: a PDF with a sized preset (jpg, png, webp) is embedded as its first page at that
 * size, drawn by the image engine like the PDF previews (the builder gets `pdfFirstPage`).
 * Downloads, bulk, and shares keep `isOriginalOnlyMime`, so a PDF stays Original only there.
 */
export function embedRendersPdfPage(mime: string, format: string): boolean {
  const base = (mime || "").toLowerCase().split(";")[0]?.trim() ?? "";
  return base === "application/pdf" && (format === "jpg" || format === "png" || format === "webp");
}

export function embedPresetAllowed(
  mime: string,
  preset: { format: string; active: boolean },
): { ok: true } | { ok: false; error: string } {
  if (!preset.active) return { ok: false, error: "That preset is not available." };
  if (!isDownloadFormat(preset.format)) return { ok: false, error: "That preset is not available." };
  if (isOriginalOnlyMime(mime)) {
    // Original stays allowed for PDF and SVG; a PDF may also use a sized preset (its first page).
    if (preset.format === "original" || embedRendersPdfPage(mime, preset.format)) return { ok: true };
    return { ok: false, error: "SVG files can only be embedded as Original." };
  }
  if (preset.format === "original") {
    return { ok: false, error: "Embeds use a sized preset. Original is not available." };
  }
  return { ok: true };
}

export function embedPresetChoices<T extends { format: string; active?: boolean }>(
  presets: readonly T[],
  mime: string,
): T[] {
  return presets.filter((preset) => embedPresetAllowed(mime, { format: preset.format, active: preset.active !== false }).ok);
}

export function defaultEmbedPresetSlug(slugs: readonly string[], mime = ""): string | null {
  const type = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if ((type === "image/png" || type === "image/svg+xml") && slugs.includes("logo-png")) return "logo-png";
  if (slugs.includes("web-large")) return "web-large";
  return slugs[0] ?? null;
}

export function embedDeliveryExtension(format: string, mime: string): "jpg" | "png" | "webp" | null {
  if (format === "jpg" || format === "png" || format === "webp") return format;
  if (format !== "original") return null;
  const ext = extensionForMime(mime);
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "png") return "png";
  if (ext === "webp") return "webp";
  return null;
}

export function embedPath(token: string, extension: "jpg" | "png" | "webp" | null): string {
  return extension ? `/e/${token}.${extension}` : `/e/${token}`;
}

export function embedPublicUrl(origin: string, token: string, extension: "jpg" | "png" | "webp" | null): string {
  const base = origin.replace(/\/$/, "");
  return `${base}${embedPath(token, extension)}`;
}

export function normalizeEmbedAlt(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  const text = String(value).replace(/\s+/g, " ").trim();
  if (!text) return { ok: true, value: null };
  if (text.length > EMBED_ALT_MAX) return { ok: false, error: `Alt text must be ${EMBED_ALT_MAX} characters or fewer.` };
  return { ok: true, value: text };
}

export function normalizeEmbedReason(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  const text = String(value).replace(/\s+/g, " ").trim();
  if (!text) return { ok: true, value: null };
  if (text.length > EMBED_REASON_MAX) {
    return { ok: false, error: `Reason must be ${EMBED_REASON_MAX} characters or fewer.` };
  }
  return { ok: true, value: text };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function embedSnippet(url: string, alt: string): string {
  return `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}" loading="lazy">`;
}

const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/avif",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

/** A known type only. Upstream parameters and unexpected types are dropped. */
export function safeEmbedContentType(value: string | null | undefined): string {
  const base = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "image/jpg") return "image/jpeg";
  return ALLOWED_CONTENT_TYPES.has(base) ? base : "application/octet-stream";
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": "inline",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; sandbox",
} as const;

/** Five-minute cache. A cached 200 can linger after revoke until this window ends. */
export function embedServeHeaders(contentType: string | null | undefined): Record<string, string> {
  return {
    "Content-Type": safeEmbedContentType(contentType),
    "Cache-Control": "public, max-age=300, s-maxage=300",
    ...SECURITY_HEADERS,
  };
}

export function embedBlockedHeaders(): Record<string, string> {
  return {
    "Content-Type": "image/png",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS,
  };
}

export function requestOriginFromHeaders(headerList: { get(name: string): string | null }): string {
  const host = (headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "").split(",")[0]?.trim() ?? "";
  if (!HOST_RE.test(host)) return SITE_ORIGIN;
  const forwarded = (headerList.get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
  const proto =
    forwarded === "http" || forwarded === "https"
      ? forwarded
      : host.startsWith("localhost") || host.startsWith("127.0.0.1")
        ? "http"
        : "https";
  return `${proto}://${host}`;
}
