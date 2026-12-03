import assert from "node:assert/strict";
import test from "node:test";
import { parseDeliveryUrl } from "./cloudinary-url";

// Kept from lib/cloudinary-sign.test.ts when the signing code was deleted (Nov 22, 2026).
test("parseDeliveryUrl splits transformations without a version", () => {
  const parts = parseDeliveryUrl(
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_1600,f_jpg,q_80/fl_attachment:a-b/asset-library/unassigned/abc.jpg",
  );
  assert.deepEqual(parts && { t: parts.transformation, v: parts.version, s: parts.source }, {
    t: "c_limit,w_1600,f_jpg,q_80/fl_attachment:a-b",
    v: null,
    s: "asset-library/unassigned/abc.jpg",
  });
});

test("parseDeliveryUrl keeps the version and query, and skips an old stored signature", () => {
  const parts = parseDeliveryUrl("https://res.cloudinary.com/demo/image/upload/s--abcdefgh--/e_trim/v1700000000/a/b.png?_a=x");
  assert.deepEqual(parts, {
    prefix: "https://res.cloudinary.com/demo/image/upload/",
    transformation: "e_trim",
    version: "v1700000000",
    source: "a/b.png",
    suffix: "?_a=x",
  });
});

test("parseDeliveryUrl leaves non-Cloudinary and empty inputs alone", () => {
  for (const url of ["", "/brand/logo.png", "https://example.com/image/upload/v1/x.jpg", "blob:http://local/abc"]) {
    assert.equal(parseDeliveryUrl(url), null, url);
  }
});
