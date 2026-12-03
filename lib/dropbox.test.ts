import assert from "node:assert/strict";
import test from "node:test";
import {
  dropboxFileKey,
  dropboxFolderPath,
  dropboxRelPath,
  extensionFileRefs,
  isAllowedDropboxDirectLink,
  joinDropboxPath,
  mimeFromDropboxName,
  normalizeDropboxPath,
  parseChooserFiles,
  parseExtensionFileIds,
  safeReturnTo,
} from "./dropbox";

test("normalizeDropboxPath keeps id: and paths", () => {
  assert.equal(normalizeDropboxPath("id:abc"), "id:abc");
  assert.equal(normalizeDropboxPath("/Photos/a.png"), "/Photos/a.png");
  assert.equal(normalizeDropboxPath("abc"), "id:abc");
  assert.equal(normalizeDropboxPath("  "), null);
  assert.equal(normalizeDropboxPath(1), null);
});

test("parseChooserFiles drops folders and nameless rows", () => {
  const files = parseChooserFiles([
    { id: "id:one", name: "a.png", link: "https://dl.dropboxusercontent.com/1", bytes: 12, isDir: false },
    { id: "id:dir", name: "folder", isDir: true },
    { name: "  " },
    { name: "b.jpg", bytes: "nope" },
  ]);
  assert.equal(files.length, 2);
  assert.equal(files[0].key, "id:one");
  assert.equal(files[0].bytes, 12);
  assert.equal(files[1].name, "b.jpg");
  assert.equal(files[1].bytes, null);
  assert.equal(files[1].key, "name:3:b.jpg");
});

test("parseExtensionFileIds reads file_id, file_ids, and JSON files", () => {
  assert.deepEqual(parseExtensionFileIds({ file_id: "id:aaa" }), ["id:aaa"]);
  assert.deepEqual(parseExtensionFileIds({ file_ids: "bbb,id:ccc" }), ["id:bbb", "id:ccc"]);
  assert.deepEqual(
    parseExtensionFileIds({ files: JSON.stringify([{ id: "id:x" }, { id: "id:x" }, "id:y"]) }),
    ["id:x", "id:y"],
  );
  const params = new URLSearchParams("file_id=id:one&file_id=two");
  assert.deepEqual(parseExtensionFileIds(params), ["id:one", "id:two"]);
});

test("extensionFileRefs and dropboxFileKey", () => {
  const refs = extensionFileRefs(["id:z"]);
  assert.equal(refs[0].id, "id:z");
  assert.equal(dropboxFileKey({ id: "id:z", name: "n" }, 0), "id:z");
  assert.equal(dropboxFileKey({ link: "https://x", name: "n" }, 0), "https://x");
});

test("mimeFromDropboxName prefers a real content-type", () => {
  assert.equal(mimeFromDropboxName("logo.PNG"), "image/png");
  assert.equal(mimeFromDropboxName("clip.mov"), "video/quicktime");
  assert.equal(mimeFromDropboxName("x.bin", "image/jpeg; charset=binary"), "image/jpeg");
  assert.equal(mimeFromDropboxName("x.bin", "application/octet-stream"), "application/octet-stream");
});

test("dropbox folder paths stay inside the chosen root", () => {
  assert.equal(dropboxFolderPath("Brand/Core/"), "/Brand/Core");
  assert.equal(dropboxFolderPath("/"), "");
  assert.equal(dropboxRelPath("/Brand/Core", "/Brand/Core/Corporate Logos/a.png"), "Corporate Logos/a.png");
  assert.equal(dropboxRelPath("/Brand/Core", "/Other/a.png"), null);
  assert.equal(joinDropboxPath("/Brand/Core", "Corporate Logos/a.png"), "/Brand/Core/Corporate Logos/a.png");
  assert.equal(joinDropboxPath("/Brand/Core", "../secret"), "");
});

test("safeReturnTo rejects open redirects", () => {
  assert.equal(safeReturnTo("/dropbox/extension?file_id=id:a"), "/dropbox/extension?file_id=id:a");
  assert.equal(safeReturnTo("//evil.example"), "/upload");
  assert.equal(safeReturnTo("https://evil.example"), "/upload");
  assert.equal(safeReturnTo("/upload"), "/upload");
});

for (const [input, expected] of [
  ["/dropbox/extension?file_id=id:a", "/dropbox/extension?file_id=id:a"],
  ["/ok?x=1", "/ok?x=1"],
  ["/\\evil.com", "/upload"],
  [decodeURIComponent("/%09/evil.com"), "/upload"],
  ["/\n/evil.com", "/upload"],
  ["//evil.com", "/upload"],
  ["https://evil.com", "/upload"],
  [42, "/upload"],
  [null, "/upload"],
] as const) {
  test(`safeReturnTo(${JSON.stringify(input)}) is ${expected}`, () => {
    assert.equal(safeReturnTo(input), expected);
  });
}

for (const [link, expected] of [
  ["https://dl.dropboxusercontent.com/1/view/abc/photo.jpg", true],
  ["https://uc123abc.dl.dropboxusercontent.com/cd/0/get/x/file", true],
  ["https://DL.DROPBOX.COM/s/abc/photo.jpg?dl=1", true],
  ["https://evildropboxusercontent.com/photo.jpg", false],
  ["https://dropboxusercontent.com/photo.jpg", false],
  ["https://evil.dropboxusercontent.com/photo.jpg", false],
  ["https://dl.dropboxusercontent.com.evil.com/photo.jpg", false],
  ["https://www.dropbox.com/s/abc/photo.jpg", false],
  ["http://dl.dropboxusercontent.com/photo.jpg", false],
  ["https://user:pass@dl.dropboxusercontent.com/photo.jpg", false],
  ["https://dl.dropboxusercontent.com:8443/photo.jpg", false],
  ["http://169.254.169.254/latest/meta-data", false],
  ["file:///etc/passwd", false],
  ["not a url", false],
  ["", false],
  [null, false],
] as const) {
  test(`isAllowedDropboxDirectLink(${JSON.stringify(link)}) is ${expected}`, () => {
    assert.equal(isAllowedDropboxDirectLink(link), expected);
  });
}
