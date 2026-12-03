import assert from "node:assert/strict";
import test from "node:test";
import { EXPIRY_DATE_ERROR, splitTagText, staffExpiry, staffUploadedBy } from "./upload-defaults";

test("uploaded by is the email, with an optional display name in front", () => {
  const cases: [string | null, string, string][] = [
    [null, "Ada@AutumnHC.net", "ada@autumnhc.net"],
    ["", "ada@autumnhc.net", "ada@autumnhc.net"],
    ["Ada Lovelace", "ada@autumnhc.net", "Ada Lovelace <ada@autumnhc.net>"],
    ["Dropbox", "ada@autumnhc.net", "ada@autumnhc.net"],
    ["ada@autumnhc.net", "ada@autumnhc.net", "ada@autumnhc.net"],
  ];
  for (const [name, email, want] of cases) assert.equal(staffUploadedBy(name, email), want, `${name} / ${email}`);
});

test("tag text splits on commas and drops empties; lists are trimmed", () => {
  const cases: [unknown, string[]][] = [
    ["garden, party ,, fall", ["garden", "party", "fall"]],
    ["", []],
    [undefined, []],
    [["  a ", "", "b"], ["a", "b"]],
    [42, []],
  ];
  for (const [input, want] of cases) assert.deepEqual(splitTagText(input), want, String(input));
});

test("expiry at upload: ignored while off, validated while on, restrict by default", () => {
  const cases: { label: string; input: Parameters<typeof staffExpiry>[0]; want: ReturnType<typeof staffExpiry> }[] = [
    {
      label: "module off ignores a date",
      input: { enabled: false, expiresOn: "2027-01-31", expiryAction: "archive" },
      want: { ok: true, expiresAt: null, expiryAction: "restrict" },
    },
    {
      label: "no date",
      input: { enabled: true, expiresOn: "", expiryAction: undefined },
      want: { ok: true, expiresAt: null, expiryAction: "restrict" },
    },
    {
      label: "date and archive",
      input: { enabled: true, expiresOn: "2027-01-31", expiryAction: "archive" },
      want: { ok: true, expiresAt: "2027-01-31T00:00:00.000Z", expiryAction: "archive" },
    },
    {
      label: "unknown action falls back to restrict",
      input: { enabled: true, expiresOn: "2027-01-31", expiryAction: "delete" },
      want: { ok: true, expiresAt: "2027-01-31T00:00:00.000Z", expiryAction: "restrict" },
    },
    {
      label: "bad date is refused",
      input: { enabled: true, expiresOn: "2027-02-30", expiryAction: "restrict" },
      want: { ok: false, error: EXPIRY_DATE_ERROR },
    },
  ];
  for (const c of cases) assert.deepEqual(staffExpiry(c.input), c.want, c.label);
});
