import assert from "node:assert/strict";
import test from "node:test";
import { headerUsername, nameInitials } from "./account-name";

test("header shows the profile name when there is one", () => {
  assert.equal(headerUsername("jane.doe@autumnlakemarketing.com", "Jane Doe"), "Jane Doe");
  assert.equal(headerUsername("jane.doe@autumnlakemarketing.com", "   "), "jane.doe");
});

test("otherwise the part of the email before the @, never the whole address", () => {
  assert.equal(headerUsername("admin@autumnlakemarketing.com"), "admin");
  assert.equal(headerUsername("j.smith@autumnhc.net", null), "j.smith");
});

test("initials come from the first two name parts", () => {
  assert.equal(nameInitials("jane.doe"), "JD");
  assert.equal(nameInitials("Jane Doe"), "JD");
  assert.equal(nameInitials("admin"), "AD");
});
