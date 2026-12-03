import assert from "node:assert/strict";
import test from "node:test";
import {
  ageInDays,
  analyticsExportFilename,
  analyticsHref,
  analyticsRangeInterval,
  countsInLibraryAnalytics,
  countsTowardUserDownloads,
  isAnalyticsReport,
  isCoreKitVariantRow,
  isShareDownload,
  isStaleAsset,
  normalizeSearchQuery,
  parseAnalyticsRange,
  parseInactiveWindow,
  downloadCountLabel,
  formatSeriesDay,
  seriesLabelStep,
  toCsv,
} from "./analytics-rules";

const NOW = new Date("2026-10-06T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

test("analytics range and inactive window", () => {
  const cases: [unknown, string][] = [
    [undefined, "30"],
    ["", "30"],
    ["30", "30"],
    ["30d", "30"],
    ["90", "90"],
    ["90d", "90"],
    ["all", "all"],
    ["nope", "30"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(parseAnalyticsRange(input), expected, String(input));
  }
  assert.equal(analyticsRangeInterval("30"), "30 days");
  assert.equal(analyticsRangeInterval("90"), "90 days");
  assert.equal(analyticsRangeInterval("all"), null);
  assert.equal(parseInactiveWindow("60"), 60);
  assert.equal(parseInactiveWindow("90d"), 90);
  assert.equal(parseInactiveWindow("nope"), 30);
  assert.equal(analyticsHref({}), "/analytics");
  assert.equal(analyticsHref({ range: "90", inactive: 60, stale: "newest" }), "/analytics?range=90&inactive=60&stale=newest");
});

test("library totals exclude core kit variants", () => {
  const rows: { uploadedBy: string | null; inCoreKit: boolean; library: boolean }[] = [
    { uploadedBy: "ada@autumnhc.net", inCoreKit: false, library: true },
    { uploadedBy: null, inCoreKit: false, library: true },
    { uploadedBy: "core-folder-import", inCoreKit: false, library: false },
    { uploadedBy: "core-folder-import ", inCoreKit: false, library: true },
    { uploadedBy: "ada@autumnhc.net", inCoreKit: true, library: false },
    { uploadedBy: "core-folder-import", inCoreKit: true, library: false },
  ];
  for (const row of rows) {
    assert.equal(isCoreKitVariantRow(row), !row.library, row.uploadedBy ?? "null");
    assert.equal(countsInLibraryAnalytics(row), row.library);
  }
});

test("share-link downloads stay out of per-user totals", () => {
  assert.equal(isShareDownload("share:abcd1234"), true);
  assert.equal(isShareDownload("ada@autumnhc.net"), false);
  assert.equal(countsTowardUserDownloads("share:abcd1234"), false);
  assert.equal(countsTowardUserDownloads("ada@autumnhc.net"), true);
  assert.equal(countsTowardUserDownloads("  "), false);
  assert.equal(countsTowardUserDownloads(null), false);
});

test("stale is more than 180 days, approved only", () => {
  const exactly = new Date(NOW.getTime() - 180 * DAY).toISOString();
  const older = new Date(NOW.getTime() - 180 * DAY - 1).toISOString();
  const recent = new Date(NOW.getTime() - 10 * DAY).toISOString();
  const cases: { status: string; approvedAt: string | null; lastDownloadAt: string | null; stale: boolean }[] = [
    { status: "approved", approvedAt: older, lastDownloadAt: null, stale: true },
    { status: "approved", approvedAt: exactly, lastDownloadAt: null, stale: false },
    { status: "approved", approvedAt: recent, lastDownloadAt: null, stale: false },
    { status: "approved", approvedAt: recent, lastDownloadAt: older, stale: true },
    { status: "approved", approvedAt: older, lastDownloadAt: recent, stale: false },
    { status: "pending", approvedAt: older, lastDownloadAt: null, stale: false },
    { status: "restricted", approvedAt: older, lastDownloadAt: older, stale: false },
    { status: "approved", approvedAt: null, lastDownloadAt: null, stale: false },
  ];
  for (const row of cases) {
    assert.equal(isStaleAsset(row, NOW), row.stale, JSON.stringify(row));
  }
  assert.equal(ageInDays(older, NOW), 180);
});

test("search query grouping key and csv", () => {
  assert.equal(normalizeSearchQuery("  Zzqx  "), "zzqx");
  assert.equal(normalizeSearchQuery("Oakwood"), "oakwood");
  assert.equal(isAnalyticsReport("zero_searches"), true);
  assert.equal(isAnalyticsReport("users"), false);
  assert.equal(toCsv(["query", "count"], [["zzqx", 2], ['say "hi"', 1], ["=cmd", 1]]), 'query,count\r\nzzqx,2\r\n"say ""hi""",1\r\n\'=cmd,1\r\n');
  assert.equal(analyticsExportFilename("top_downloads", "30"), "almdam-analytics-top_downloads-30.csv");
});

test("download chart labels stay short and pluralize", () => {
  assert.equal(formatSeriesDay("2026-10-05"), "Oct 5");
  assert.equal(seriesLabelStep(7), 1);
  assert.equal(seriesLabelStep(30), 5);
  assert.equal(downloadCountLabel(1), "1 download");
  assert.equal(downloadCountLabel(12), "12 downloads");
});
