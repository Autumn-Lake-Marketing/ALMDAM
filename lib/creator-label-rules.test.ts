import assert from "node:assert/strict";
import test from "node:test";
import { creatorKeyLabel, learnCreatorNames } from "./creator-label-rules";

test("a picked creator keeps the display name it was learned with, never the email key", () => {
  let names = learnCreatorNames({}, { creator: [{ key: "ari@autumnlakemarketing.com", name: "Ari Winters" }] });
  assert.equal(creatorKeyLabel("ari@autumnlakemarketing.com", names), "Ari Winters");
  // A later search matches none of Ari's files: the counts no longer list him, the name stays.
  names = learnCreatorNames(names, { creator: [{ key: "ann@autumnhc.net", name: "Ann Lee" }], creatorNames: {} });
  assert.equal(creatorKeyLabel("ari@autumnlakemarketing.com", names), "Ari Winters");
  assert.equal(creatorKeyLabel("ann@autumnhc.net", names), "Ann Lee");
});

test("the server's names for picked keys count too, and nothing new keeps the same object", () => {
  const start = { "joe@autumnhc.net": "Joe Baker" };
  assert.equal(learnCreatorNames(start, { creator: [{ key: "joe@autumnhc.net", name: "Joe Baker" }] }), start);
  assert.equal(learnCreatorNames(start, null), start);
  const next = learnCreatorNames(start, { creator: [], creatorNames: { "dana@autumnhc.net": "Dana Cruz" } });
  assert.notEqual(next, start);
  assert.equal(creatorKeyLabel("dana@autumnhc.net", next), "Dana Cruz");
});

test("with no name learned, an email key shows only the part before the @; a typed name shows as typed", () => {
  assert.equal(creatorKeyLabel("pat.smith@autumnhc.net", {}), "pat.smith");
  assert.equal(creatorKeyLabel("ari", {}), "ari");
  assert.equal(creatorKeyLabel("x@y.z", { "x@y.z": "  " }), "x", "a blank name is not a name");
});
