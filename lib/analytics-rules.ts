/** Pure analytics decisions. No database or network. */

import { CORE_UPLOADED_BY } from "./ai-tag-source";

export const ANALYTICS_RANGES = ["30", "90", "all"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const INACTIVE_WINDOWS = [30, 60, 90] as const;
export type InactiveWindow = (typeof INACTIVE_WINDOWS)[number];

export const STALE_AFTER_DAYS = 180;

export const ANALYTICS_REPORTS = [
  "top_downloads",
  "never_downloaded",
  "stale",
  "facilities",
  "core_kits",
  "zero_searches",
  "top_searches",
  "inactive_users",
  "downloads_by_user",
  "download_sizes",
] as const;

export const ANALYTICS_TABS = ["files", "searches", "people", "core", "sizes"] as const;
export type AnalyticsTab = (typeof ANALYTICS_TABS)[number];

export type AnalyticsReport = (typeof ANALYTICS_REPORTS)[number];

export type StaleSort = "oldest" | "newest";

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseAnalyticsRange(value: unknown): AnalyticsRange {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "90" || raw === "90d") return "90";
  if (raw === "all" || raw === "all-time") return "all";
  return "30";
}

export function parseInactiveWindow(value: unknown): InactiveWindow {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : String(value ?? "");
  if (raw === "60" || raw === "60d") return 60;
  if (raw === "90" || raw === "90d") return 90;
  return 30;
}

export function parseStaleSort(value: unknown): StaleSort {
  return value === "newest" ? "newest" : "oldest";
}

export function isAnalyticsReport(value: unknown): value is AnalyticsReport {
  return typeof value === "string" && (ANALYTICS_REPORTS as readonly string[]).includes(value);
}

/** Null means no lower bound (all time). */
export function analyticsRangeInterval(range: AnalyticsRange): string | null {
  if (range === "30") return "30 days";
  if (range === "90") return "90 days";
  return null;
}

/**
 * Library totals leave out Core kit variants: the import marker and any
 * asset that belongs to a kit. The Core card is the only place those count.
 */
export function isCoreKitVariantRow(input: { uploadedBy?: string | null; inCoreKit?: boolean }): boolean {
  return input.uploadedBy === CORE_UPLOADED_BY || input.inCoreKit === true;
}

export function countsInLibraryAnalytics(input: { uploadedBy?: string | null; inCoreKit?: boolean }): boolean {
  return !isCoreKitVariantRow(input);
}

/** Share-link downloads stay out of per-user totals. */
export function isShareDownload(email: string | null | undefined): boolean {
  return typeof email === "string" && email.startsWith("share:");
}

export function countsTowardUserDownloads(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim() !== "" && !isShareDownload(email);
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase();
}

export function isStaleAsset(
  input: {
    status: string;
    approvedAt: string | null;
    lastDownloadAt: string | null;
  },
  now: Date = new Date(),
): boolean {
  if (input.status !== "approved") return false;
  const cutoff = now.getTime() - STALE_AFTER_DAYS * DAY_MS;
  if (input.lastDownloadAt) {
    const at = new Date(input.lastDownloadAt).getTime();
    return !Number.isNaN(at) && at < cutoff;
  }
  if (!input.approvedAt) return false;
  const approved = new Date(input.approvedAt).getTime();
  return !Number.isNaN(approved) && approved < cutoff;
}

export function ageInDays(from: string | null | undefined, now: Date = new Date()): number | null {
  if (!from) return null;
  const at = new Date(from).getTime();
  if (Number.isNaN(at)) return null;
  return Math.floor((now.getTime() - at) / DAY_MS);
}

export function parseAnalyticsTab(value: unknown): AnalyticsTab {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "searches" || raw === "people" || raw === "core" || raw === "sizes") return raw;
  return "files";
}

export function analyticsHref(input: {
  range?: AnalyticsRange;
  inactive?: InactiveWindow;
  stale?: StaleSort;
  tab?: AnalyticsTab;
  idle?: "never" | "stale";
}): string {
  const params = new URLSearchParams();
  if (input.range && input.range !== "30") params.set("range", input.range);
  if (input.inactive && input.inactive !== 30) params.set("inactive", String(input.inactive));
  if (input.stale === "newest") params.set("stale", "newest");
  if (input.tab && input.tab !== "files") params.set("tab", input.tab);
  if (input.idle === "stale") params.set("idle", "stale");
  const qs = params.toString();
  return qs ? `/analytics?${qs}` : "/analytics";
}

/** Null for all-time: there is no previous period. */
export function previousRangeInterval(range: AnalyticsRange): string | null {
  if (range === "30") return "30 days";
  if (range === "90") return "90 days";
  return null;
}

export function periodDelta(current: number, previous: number | null): string | null {
  if (previous == null) return null;
  if (previous === 0 && current === 0) return "Same as the previous period";
  if (previous === 0) return "New in this period";
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return "Same as the previous period";
  const word = pct > 0 ? "up" : "down";
  return `${word} ${Math.abs(pct)}% vs the previous period`;
}

export function seriesMode(range: AnalyticsRange): "day" | "week" {
  return range === "30" ? "day" : "week";
}

/** Library charts bucket in this zone, not UTC. */
export const ANALYTICS_TIME_ZONE = "Asia/Hebron";

/** `YYYY-MM-DD` bucket label as "Oct 5". The date is a calendar day, not a UTC instant. */
export function formatSeriesDay(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** How often to print an x-axis date so a month of bars stays readable. */
export function seriesLabelStep(count: number): number {
  if (count <= 8) return 1;
  if (count <= 16) return 2;
  if (count <= 40) return 5;
  return Math.ceil(count / 8);
}

export function downloadCountLabel(count: number): string {
  return `${count} download${count === 1 ? "" : "s"}`;
}

export function analyticsExportHref(report: AnalyticsReport, input: {
  range: AnalyticsRange;
  inactive: InactiveWindow;
  stale: StaleSort;
}): string {
  const params = new URLSearchParams();
  params.set("report", report);
  params.set("range", input.range);
  params.set("inactive", String(input.inactive));
  if (input.stale === "newest") params.set("stale", "newest");
  return `/api/analytics/export?${params.toString()}`;
}

function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(headers: readonly string[], rows: readonly (readonly unknown[])[]): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

export function analyticsExportFilename(report: AnalyticsReport, range: AnalyticsRange): string {
  return `almdam-analytics-${report}-${range}.csv`;
}

/** The parts of the Analytics snapshot, each one or a few queries. */
export const ANALYTICS_SECTIONS = ["headline", "series", "files", "facilities", "searches", "people", "core", "sizes"] as const;
export type AnalyticsSection = (typeof ANALYTICS_SECTIONS)[number];

/**
 * What the Analytics page builds for one tab: the headline cards and the downloads chart (always on
 * screen) and that tab's tables, not every tab's. With no tab (the CSV export and the AI tool)
 * everything is built.
 */
export function analyticsSectionsFor(tab: AnalyticsTab | null): ReadonlySet<AnalyticsSection> {
  if (tab == null) return new Set(ANALYTICS_SECTIONS);
  return new Set<AnalyticsSection>(["headline", "series", tab]);
}
