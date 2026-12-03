import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeNextPath } from "./safe-next";

test("sanitizeNextPath accepts an in-app path and the root", () => {
  assert.equal(sanitizeNextPath("/assets/123"), "/assets/123");
  assert.equal(sanitizeNextPath("/"), "/");
});

test("sanitizeNextPath rejects off-site, scheme, empty, and null values", () => {
  assert.equal(sanitizeNextPath("//evil.com"), null);
  assert.equal(sanitizeNextPath("https://evil.com"), null);
  assert.equal(sanitizeNextPath("/\\evil.com"), null);
  assert.equal(sanitizeNextPath("javascript:x"), null);
  assert.equal(sanitizeNextPath(""), null);
  assert.equal(sanitizeNextPath(null), null);
});

const NEXT_PATH_CASES: Array<[string, string | null | undefined, string | null]> = [
  ["plain path", "/assets/123", "/assets/123"],
  ["query string", "/ok?x=1", "/ok?x=1"],
  ["library share token", "/s/abc", "/s/abc"],
  ["gallery share token", "/c/abc", "/c/abc"],
  ["hash", "/collections/1#links", "/collections/1#links"],
  ["absolute URL inside query", "/ok?u=https://evil.com", "/ok?u=https://evil.com"],
  ["surrounding spaces are trimmed", "  /account  ", "/account"],
  ["%09 decoded to a tab", decodeURIComponent("/%09/evil.com"), null],
  ["tab in the middle", "/\t/evil.com", null],
  ["newline", "/\n/evil.com", null],
  ["carriage return", "/\r/evil.com", null],
  ["null byte", "/\u0000/evil.com", null],
  ["DEL", "/\u007f/evil.com", null],
  ["backslash after slash", "/\\evil.com", null],
  ["backslash later", "/a\\b", null],
  ["protocol-relative", "//evil.com", null],
  ["triple slash", "///evil.com", null],
  ["https URL", "https://evil.com", null],
  ["javascript scheme", "javascript:alert(1)", null],
  ["no leading slash", "evil.com", null],
  ["empty", "", null],
  ["whitespace only", "   ", null],
  ["undefined", undefined, null],
];

for (const [name, input, expected] of NEXT_PATH_CASES) {
  test(`sanitizeNextPath: ${name}`, () => {
    assert.equal(sanitizeNextPath(input), expected);
  });
}
