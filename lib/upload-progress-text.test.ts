import assert from "node:assert/strict";
import test from "node:test";
import { fileStatusText, overallPercent, sentBytes, uploadHeadline } from "./upload-progress-text";

const MB = 1024 * 1024;

test("overall percent is 0 before any bytes move", () => {
  assert.equal(overallPercent([{ size: 100, loaded: 0, state: "waiting" }]), 0);
});

test("overall percent caps at 99 until every file is done", () => {
  assert.equal(overallPercent([{ size: 100, loaded: 100, state: "uploading" }]), 99);
});

test("overall percent is 100 when every file is done", () => {
  assert.equal(
    overallPercent([
      { size: 50, loaded: 10, state: "done" },
      { size: 50, loaded: 0, state: "done" },
    ]),
    100,
  );
});

test("overall percent clamps a file that reports more bytes than its size", () => {
  assert.equal(
    overallPercent([
      { size: 100, loaded: 250, state: "uploading" },
      { size: 100, loaded: 0, state: "waiting" },
    ]),
    50,
  );
});

test("file status uses plain labels", () => {
  assert.equal(fileStatusText({ size: 10, loaded: 0, state: "waiting" }), "Waiting");
  assert.equal(fileStatusText({ size: 10, loaded: 10, state: "done" }), "Done");
  assert.equal(fileStatusText({ size: 10, loaded: 4, state: "failed" }), "Failed");
  assert.equal(
    fileStatusText({ size: 3.8 * MB, loaded: 3.8 * MB, state: "uploading" }),
    "Uploading 3.8 MB of 3.8 MB",
  );
  assert.equal(
    fileStatusText({ size: 21 * MB, loaded: 21 * MB, state: "uploading", note: "Making a preview…" }),
    "Making a preview…",
  );
});

test("headlines count files in plain language", () => {
  assert.equal(uploadHeadline("uploading", 0, 8, 0), "Uploading 0/8 files");
  assert.equal(uploadHeadline("uploading", 0, 1, 0), "Uploading 0/1 file");
  assert.equal(uploadHeadline("done", 2, 2, 0), "Upload finished — 2 files sent to Review");
  assert.equal(uploadHeadline("done", 1, 1, 0), "Upload finished — 1 file sent to Review");
  assert.equal(uploadHeadline("failed", 1, 3, 2), "Upload failed — 2 files had errors");
});

test("checking a file does not count as bytes sent", () => {
  assert.equal(sentBytes({ size: 100, loaded: 80, state: "checking" }), 0);
  assert.equal(overallPercent([{ size: 100, loaded: 80, state: "checking" }]), 0);
  assert.equal(fileStatusText({ size: 10, loaded: 5, state: "checking" }), "Checking the file…");
  assert.equal(fileStatusText({ size: 10, loaded: 0, state: "duplicate" }), "Waiting for your choice");
});
