import assert from "node:assert/strict";
import test from "node:test";
import {
  addressLines,
  cityStateZip,
  missingPrintFields,
  normalizePhone,
  normalizeWebsite,
  parseFacilityDetailsForm,
} from "./facility-details-rules";

const BASE = {
  display_name: "Arlington West",
  street: "3939 Penhurst Avenue",
  city: "Baltimore",
  state: "md",
  zip: "21215",
  website: "https://www.AutumnLakeArlingtonWest.com/",
  main_phone: "(410) 555 0100",
  fax: "",
  notes: "",
  needs_review: "on",
  facility_id: "",
  core_kit_id: "",
};

test("parseFacilityDetailsForm cleans the admin form", () => {
  const parsed = parseFacilityDetailsForm(BASE);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value, {
    display_name: "Arlington West",
    facility_id: null,
    core_kit_id: null,
    street: "3939 Penhurst Avenue",
    city: "Baltimore",
    state: "MD",
    zip: "21215",
    website: "www.autumnlakearlingtonwest.com",
    main_phone: "410-555-0100",
    fax: null,
    notes: null,
    needs_review: true,
  });
});

test("parseFacilityDetailsForm refuses bad values with plain words", () => {
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ display_name: "  " }, /facility name/],
    [{ state: "Maryland" }, /two-letter/],
    [{ zip: "2121" }, /5-digit/],
    [{ website: "not a site" }, /website/],
    [{ main_phone: "call me" }, /main phone/],
    [{ core_kit_id: "kit-1" }, /Branding kit/],
  ];
  for (const [patch, message] of cases) {
    const parsed = parseFacilityDetailsForm({ ...BASE, ...patch });
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.match(parsed.error, message);
  }
});

test("a missing checkbox clears needs_review and blanks become null", () => {
  const parsed = parseFacilityDetailsForm({ display_name: "Alice Manor" });
  assert.ok(parsed.ok);
  assert.equal(parsed.value.needs_review, false);
  assert.equal(parsed.value.street, null);
  assert.equal(parsed.value.website, null);
});

test("normalizeWebsite and normalizePhone", () => {
  assert.equal(normalizeWebsite("HTTPS://autumnlakescotchplains.com/"), "autumnlakescotchplains.com");
  assert.equal(normalizeWebsite(""), null);
  assert.equal(normalizePhone("1 (410) 555-0199"), "410-555-0199");
  assert.equal(normalizePhone("410-555-0199 ext 12"), "410-555-0199 ext 12");
});

test("address lines skip blanks", () => {
  assert.equal(cityStateZip({ city: "Baltimore", state: "MD", zip: "21215" }), "Baltimore, MD 21215");
  assert.equal(cityStateZip({ city: null, state: "MD", zip: null }), "MD");
  assert.deepEqual(addressLines({ street: "201 New Road", city: "Linwood", state: "NJ", zip: "08221" }), [
    "201 New Road",
    "Linwood, NJ 08221",
  ]);
  assert.deepEqual(addressLines({ street: null, city: null, state: null, zip: null }), []);
  assert.deepEqual(missingPrintFields({ street: null, city: null, state: null, zip: null, website: null }), ["address", "website"]);
  assert.deepEqual(missingPrintFields({ street: "1 Emily Way", city: "West Hartford", state: "CT", zip: "06107", website: "www.x.com" }), []);
});
