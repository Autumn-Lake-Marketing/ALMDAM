/**
 * Short-lived download links for AI tools. Pure apart from node:crypto.
 *
 * An AI never receives file bytes or a lasting file URL. `get_download_link`,
 * `get_core_download`, and `export_analytics` return `/api/mcp/download/<ticket>`, which works for
 * 10 minutes. Opening it re-checks the connection, the person, and every download rule, then
 * redirects to the signed file (or sends the generated Core file or Analytics CSV), the same way
 * the staff download and the Analytics export do.
 *
 * Ticket = base64url(JSON payload) + "." + base64url(HMAC-SHA256). The key is derived on the
 * server from CRON_SECRET and never leaves it.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const DOWNLOAD_TICKET_TTL_S = 10 * 60;
/**
 * Preview links (preview_url in AI tool answers) work for 5 minutes. Opening one re-checks the AI
 * apps switch, the connection, the person, and the picture rule every time (app/api/mcp/preview).
 */
export const PREVIEW_TICKET_TTL_S = 5 * 60;
/** Preview pictures are view_asset's pictures: that tool's switch turns preview links off too. */
export const PREVIEW_TOOL = "view_asset";

export type AssetTicket = {
  v: 1;
  k: "asset";
  /** Connection id. */
  c: string;
  /** Asset id. */
  a: string;
  /** Shared size slug, personal size id, or custom size fields. */
  p?: string;
  s?: string;
  w?: string;
  h?: string;
  fit?: string;
  fmt?: string;
  crop?: string;
  /** Expiry, seconds since epoch. */
  e: number;
};

export type CoreTicket = {
  v: 1;
  k: "core";
  c: string;
  /** Kit id. */
  a: string;
  /** Variant, size, and format strings as the Core download route takes them. */
  var: string;
  size: string;
  fmt: string;
  e: number;
};

/** An Analytics CSV (export_analytics). Opening it needs the Admin level and role again. */
export type AnalyticsTicket = {
  v: 1;
  k: "analytics";
  c: string;
  /** Report name, as GET /api/analytics/export takes it. */
  a: string;
  range: string;
  inactive?: string;
  stale?: string;
  e: number;
};

/**
 * A file's small preview picture (preview_url). Never the original and never a Cloudinary or engine
 * URL: the route makes the same capped JPEG as view_asset after the same checks.
 */
export type PreviewTicket = {
  v: 1;
  k: "preview";
  c: string;
  /** Asset id. */
  a: string;
  e: number;
};

export type DownloadTicket = AssetTicket | CoreTicket | AnalyticsTicket | PreviewTicket;

export function downloadTicketKey(secret: string | null | undefined): Buffer | null {
  const value = (secret ?? "").trim();
  if (!value) return null;
  return createHash("sha256").update(`almdam:ai-download:v1:${value}`).digest();
}

function mac(body: string, key: Buffer): string {
  return createHmac("sha256", key).update(body, "utf8").digest("base64url");
}

export function signDownloadTicket(payload: DownloadTicket, key: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${mac(body, key)}`;
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function optionalString(value: unknown): boolean {
  return value === undefined || isString(value);
}

function parsePayload(raw: unknown): DownloadTicket | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (row.v !== 1 || !isString(row.c) || !isString(row.a) || typeof row.e !== "number") return null;
  if (row.k === "asset") {
    for (const key of ["p", "s", "w", "h", "fit", "fmt", "crop"]) {
      if (!optionalString(row[key])) return null;
    }
    return row as AssetTicket;
  }
  if (row.k === "core") {
    if (!isString(row.var) || !isString(row.size) || !isString(row.fmt)) return null;
    return row as CoreTicket;
  }
  if (row.k === "preview") return { v: 1, k: "preview", c: row.c, a: row.a, e: row.e } as PreviewTicket;
  if (row.k === "analytics") {
    if (!isString(row.range) || !optionalString(row.inactive) || !optionalString(row.stale)) return null;
    return row as AnalyticsTicket;
  }
  return null;
}

/** The payload when the signature matches and the ticket has not expired; otherwise null. */
export function verifyDownloadTicket(ticket: string, key: Buffer, nowMs: number = Date.now()): DownloadTicket | null {
  if (typeof ticket !== "string" || ticket.length > 2000) return null;
  const dot = ticket.indexOf(".");
  if (dot <= 0 || dot !== ticket.lastIndexOf(".")) return null;
  const body = ticket.slice(0, dot);
  const sig = ticket.slice(dot + 1);
  const expected = Buffer.from(mac(body, key), "utf8");
  const given = Buffer.from(sig, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let payload: DownloadTicket | null;
  try {
    payload = parsePayload(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  } catch {
    return null;
  }
  if (!payload) return null;
  if (payload.e * 1000 <= nowMs) return null;
  return payload;
}

export function ticketExpiry(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000) + DOWNLOAD_TICKET_TTL_S;
}

export function previewTicketExpiry(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000) + PREVIEW_TICKET_TTL_S;
}
