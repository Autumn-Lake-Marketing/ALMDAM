import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { closeAccountMatch, isSystemCreatorName, linkedLine, rankAccountMatches } from "./creator-merge-rules";
import { isPossibleCreatorMatch } from "./display-name-rules";

const ari = { displayName: "Ari Winters", email: "arwinters@autumnlakemarketing.com" };
const jane = { displayName: "Jane Doe", email: "jane.doe@autumnhc.net" };
const noName = { displayName: null, email: "sam.f@autumnhc.net" };

describe("closeAccountMatch", () => {
  test("the display name, case and spaces ignored, is exact", () => {
    assert.equal(closeAccountMatch("Ari Winters", ari), "exact");
    assert.equal(closeAccountMatch("  ari   winters ", ari), "exact");
    // The Access page's possible match is the exact case of the same rule.
    assert.equal(isPossibleCreatorMatch(ari.displayName, "ari  WINTERS"), true);
  });

  test("first name, the email before the @, a part of it, or the name squashed is close", () => {
    assert.equal(closeAccountMatch("ari", ari), "close");
    assert.equal(closeAccountMatch("ARI", ari), "close");
    assert.equal(closeAccountMatch("arwinters", ari), "close");
    assert.equal(closeAccountMatch("ariwinters", ari), "close");
    assert.equal(closeAccountMatch("Ari.Winters", ari), "close");
    assert.equal(closeAccountMatch("jane", jane), "close");
    assert.equal(closeAccountMatch("doe", jane), "close");
    assert.equal(closeAccountMatch("jane.doe", jane), "close");
    assert.equal(closeAccountMatch("sam", noName), "close", "an account with no display name matches by email");
  });

  test("one letter off the display name is close for longer names only", () => {
    assert.equal(closeAccountMatch("Ari Wniters", ari), null, "two letters swapped is two edits");
    assert.equal(closeAccountMatch("Ari Winterz", ari), "close");
    assert.equal(closeAccountMatch("Jane Dow", jane), "close");
    assert.equal(closeAccountMatch("Jan", jane), null);
  });

  test("other people, emails, system names, and one letter never match", () => {
    assert.equal(closeAccountMatch("Avery", ari), null);
    assert.equal(closeAccountMatch("Winters Studio", ari), null);
    assert.equal(closeAccountMatch("arwinters@autumnlakemarketing.com", ari), null);
    assert.equal(closeAccountMatch("a", ari), null);
    assert.equal(closeAccountMatch("", ari), null);
    assert.equal(closeAccountMatch("Unknown", { displayName: "Unknown", email: "unknown@x.com" }), null);
    // A one-word display name does not count as a first name.
    assert.equal(closeAccountMatch("ari", { displayName: "Ari", email: "a@x.com" }), "exact");
    assert.equal(closeAccountMatch("ar", { displayName: "Ari", email: "a@x.com" }), null);
  });

  test("ranking puts exact matches first and keeps at most the limit", () => {
    const people = [
      { id: "1", displayName: "Ari Winters", email: "arwinters@x.com" },
      { id: "2", displayName: "Ari", email: "ari@x.com" },
      { id: "3", displayName: "Ari Cohen", email: "acohen@x.com" },
      { id: "4", displayName: "Bea Ari", email: "bea@x.com" },
    ];
    assert.deepEqual(
      rankAccountMatches("ari", people).map((p) => [p.id, p.match]),
      [
        ["2", "exact"],
        ["3", "close"],
        ["1", "close"],
      ],
    );
    assert.equal(rankAccountMatches("ari", people, 1).length, 1);
    assert.deepEqual(rankAccountMatches("nobody", people), []);
  });
});

describe("system names and messages", () => {
  test("names ALMDAM writes itself are system names", () => {
    for (const name of ["Branding import", "unknown", "Dropbox", "Outside upload: Spring open house"]) {
      assert.equal(isSystemCreatorName(name), true, name);
    }
    for (const name of ["ari", "Studio North", "Outside Studio"]) assert.equal(isSystemCreatorName(name), false, name);
  });

  test("the answer after linking", () => {
    assert.equal(linkedLine(1, "ari", "Ari Winters"), "Linked. 1 file credited to “ari” now shows Ari Winters.");
    assert.equal(linkedLine(3, "ari", "Ari Winters"), "Linked. 3 files credited to “ari” now show Ari Winters.");
  });
});
