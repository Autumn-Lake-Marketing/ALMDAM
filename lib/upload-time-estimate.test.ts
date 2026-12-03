import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateUploadTime,
  formatRemainingTime,
  calculateTimeRemaining,
} from "./upload-time-estimate";

test("estimateUploadTime: small files", () => {
  assert.equal(estimateUploadTime(10 * 1024 * 1024), "This may take about 30 seconds");
});

test("estimateUploadTime: medium files", () => {
  assert.equal(estimateUploadTime(100 * 1024 * 1024), "This may take about a minute");
});

test("estimateUploadTime: larger files", () => {
  assert.equal(estimateUploadTime(300 * 1024 * 1024), "This may take a few minutes");
});

test("estimateUploadTime: very large files", () => {
  assert.equal(estimateUploadTime(1024 * 1024 * 1024), "This may take several minutes");
});

test("estimateUploadTime: huge files mention videos", () => {
  assert.equal(
    estimateUploadTime(3 * 1024 * 1024 * 1024),
    "This may take several minutes — big videos take longer",
  );
});

test("formatRemainingTime: seconds", () => {
  assert.equal(formatRemainingTime(30000), "30s left");
});

test("formatRemainingTime: minutes and seconds", () => {
  assert.equal(formatRemainingTime(90000), "1m 30s left");
});

test("formatRemainingTime: just minutes", () => {
  assert.equal(formatRemainingTime(120000), "2m left");
});

test("formatRemainingTime: hours and minutes", () => {
  assert.equal(formatRemainingTime(3900000), "1h 5m left");
});

test("formatRemainingTime: negative time", () => {
  assert.equal(formatRemainingTime(-1000), "finishing up");
});

test("calculateTimeRemaining: based on progress", () => {
  const totalBytes = 100 * 1024 * 1024;
  const uploadedBytes = 25 * 1024 * 1024;
  const elapsedMs = 10000; // 10 seconds

  const remaining = calculateTimeRemaining(totalBytes, uploadedBytes, elapsedMs);

  // Should be roughly 30 seconds (75% remaining at current rate)
  assert.ok(remaining > 25000);
  assert.ok(remaining < 35000);
});

test("calculateTimeRemaining: fallback when no progress", () => {
  const totalBytes = 100 * 1024 * 1024;
  const remaining = calculateTimeRemaining(totalBytes, 0, 0);

  // Fallback estimate at ~10 MB/s
  assert.ok(remaining > 0);
});
