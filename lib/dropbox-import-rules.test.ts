import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import {
  DROPBOX_IMPORT_LANES,
  DROPBOX_MAX_ACTIVE_JOBS,
  DROPBOX_SOFT_LIMIT,
  dropboxImportNotice,
  dropboxJobPercent,
  dropboxJobStatusLine,
  dropboxJobsSummary,
  duplicateDecision,
  IMPORT_INTERRUPTED_MESSAGE,
  lanesToStart,
  largeSelectionWarning,
  parseImportResponse,
  tooManyFilesMessage,
} from "./dropbox-import-rules";
import { DROPBOX_HASH_BLOCK, asDropboxContentHash, dropboxContentHash } from "./dropbox-content-hash";
import { DROPBOX_MAX_FILES } from "./dropbox";

describe("Dropbox import: selection size", () => {
  test("the old 50-file cap is gone; the hard cap only bounds one request", () => {
    assert.ok(DROPBOX_MAX_FILES >= 1000);
    assert.ok(DROPBOX_SOFT_LIMIT < DROPBOX_MAX_FILES);
  });

  test("a big selection gets a warning, not a block", () => {
    assert.equal(largeSelectionWarning(50), null);
    assert.equal(largeSelectionWarning(DROPBOX_SOFT_LIMIT), null);
    const warning = largeSelectionWarning(DROPBOX_SOFT_LIMIT + 1);
    assert.ok(warning);
    assert.match(warning!, /201 files/);
    assert.match(warning!, /leave this page/);
    assert.match(tooManyFilesMessage(1000), /at most 1,000 files/);
  });
});

describe("Dropbox import: duplicates", () => {
  test("same bytes skip, same name and size re-check after the one download, other sizes ask", () => {
    assert.equal(duplicateDecision({ bytes: 10 }, null), "new");
    assert.equal(duplicateDecision({ bytes: 10 }, { kind: "hash", file_size_bytes: 99 }), "skip");
    assert.equal(duplicateDecision({ bytes: 10 }, { kind: "filename", file_size_bytes: 10 }), "recheck");
    assert.equal(duplicateDecision({ bytes: 10 }, { kind: "filename", file_size_bytes: 11 }), "ask");
    assert.equal(duplicateDecision({ bytes: null }, { kind: "filename", file_size_bytes: 11 }), "ask");
  });
});

describe("Dropbox import: lanes", () => {
  test("a few runs per import, never more than files waiting or the global cap", () => {
    assert.equal(lanesToStart({ due: 50, active: 0 }), DROPBOX_IMPORT_LANES);
    assert.equal(lanesToStart({ due: 2, active: 0 }), 2);
    assert.equal(lanesToStart({ due: 50, active: DROPBOX_MAX_ACTIVE_JOBS }), 0);
    assert.equal(lanesToStart({ due: 50, active: DROPBOX_MAX_ACTIVE_JOBS - 1 }), 1);
    // Top-up from the progress poll: lanes already working count.
    assert.equal(lanesToStart({ due: 50, active: 3, want: DROPBOX_IMPORT_LANES - 3 }), 1);
    assert.equal(lanesToStart({ due: 0, active: 0 }), 0);
  });
});

describe("Dropbox import: answers in the browser", () => {
  test("Vercel's plain-text timeout page becomes a friendly sentence, not Unexpected token", () => {
    const parsed = parseImportResponse(504, "An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT", "Dropbox import failed.");
    assert.equal(parsed.ok, false);
    if (parsed.ok) return;
    assert.equal(parsed.error, IMPORT_INTERRUPTED_MESSAGE);
    assert.match(parsed.error, /Some files may already be in Review/);
    assert.doesNotMatch(parsed.error, /Unexpected token|JSON/);
  });

  test("a 500 with JSON still says the import may be partly done", () => {
    const parsed = parseImportResponse(500, JSON.stringify({ error: "boom" }), "x");
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.equal(parsed.error, IMPORT_INTERRUPTED_MESSAGE);
  });

  test("an empty or HTML body on a 200 is not trusted", () => {
    assert.equal(parseImportResponse(200, "", "x").ok, false);
    assert.equal(parseImportResponse(200, "<html>", "x").ok, false);
  });

  test("4xx keep the server's sentence and code", () => {
    const parsed = parseImportResponse(401, JSON.stringify({ error: "Connect Dropbox.", code: "dropbox_auth" }), "x");
    assert.deepEqual(parsed, { ok: false, status: 401, error: "Connect Dropbox.", code: "dropbox_auth" });
    const plain = parseImportResponse(400, JSON.stringify({}), "Dropbox import failed.");
    assert.equal(!plain.ok && plain.error, "Dropbox import failed.");
  });

  test("a good answer passes through", () => {
    const parsed = parseImportResponse<{ jobs: number }>(200, JSON.stringify({ jobs: 3 }), "x");
    assert.deepEqual(parsed, { ok: true, status: 200, data: { jobs: 3 } });
  });
});

describe("Dropbox import: progress panel", () => {
  const base = { size_bytes: 1000, bytes_done: 0, percent: 0, error: null } as const;

  test("each file says where it is", () => {
    assert.equal(dropboxJobStatusLine({ ...base, kind: "direct", status: "queued" }), "Waiting to import…");
    assert.equal(dropboxJobStatusLine({ ...base, kind: "direct", status: "running" }), "Downloading from Dropbox…");
    assert.equal(dropboxJobStatusLine({ ...base, kind: "direct", status: "running", bytes_done: 1000 }), "Saving…");
    assert.equal(dropboxJobStatusLine({ ...base, kind: "direct", status: "done" }), "Imported. Waiting for Review.");
    assert.match(dropboxJobStatusLine({ ...base, kind: "direct", status: "skipped" }), /Already in ALMDAM/);
    assert.equal(dropboxJobStatusLine({ ...base, kind: "direct", status: "failed", error: "Link expired." }), "Link expired.");
    assert.equal(dropboxJobStatusLine({ ...base, kind: "r2", status: "running", bytes_done: 500, percent: 50 }), "500 B of 1000 B (50%)");
  });

  test("bars fill by step for small files and by bytes for big ones", () => {
    assert.equal(dropboxJobPercent({ ...base, kind: "direct", status: "queued" }), 0);
    assert.ok(dropboxJobPercent({ ...base, kind: "direct", status: "running" }) > 0);
    assert.equal(dropboxJobPercent({ ...base, kind: "direct", status: "done" }), 100);
    assert.equal(dropboxJobPercent({ ...base, kind: "r2", status: "running", percent: 42 }), 42);
  });

  test("the summary counts one pick", () => {
    const summary = dropboxJobsSummary([
      { status: "done" },
      { status: "done" },
      { status: "skipped" },
      { status: "failed" },
      { status: "queued" },
      { status: "running" },
    ]);
    assert.equal(summary.text, "2 of 5 imported · 1 already in ALMDAM · 1 failed · 2 to go");
    assert.equal(summary.open, 2);
  });

  test("the notice after a pick says what happens next", () => {
    const notice = dropboxImportNotice({ jobs: 48, alreadyThere: 2, failed: [], background: true });
    assert.match(notice, /48 files are importing from Dropbox in the background/);
    assert.match(notice, /2 files were already in ALMDAM and skipped/);
    const failed = dropboxImportNotice({ jobs: 1, alreadyThere: 0, failed: [{ name: "a.jpg", error: "Too big." }, { name: "b.jpg", error: "x" }] });
    assert.match(failed, /Could not start "a.jpg" \(and 1 more\): Too big\./);
  });
});

describe("Dropbox content hash", () => {
  test("SHA-256 of the 4 MiB block digests, as Dropbox defines it", () => {
    const sha = (b: Uint8Array) => createHash("sha256").update(b).digest();
    const small = Buffer.from("hello dropbox");
    assert.equal(dropboxContentHash(small), createHash("sha256").update(sha(small)).digest("hex"));
    const big = Buffer.alloc(DROPBOX_HASH_BLOCK + 10, 7);
    const expected = createHash("sha256")
      .update(Buffer.concat([sha(big.subarray(0, DROPBOX_HASH_BLOCK)), sha(big.subarray(DROPBOX_HASH_BLOCK))]))
      .digest("hex");
    assert.equal(dropboxContentHash(big), expected);
    assert.equal(asDropboxContentHash(expected.toUpperCase()), expected);
    assert.equal(asDropboxContentHash("nope"), null);
  });
});
