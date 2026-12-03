import assert from "node:assert/strict";
import test from "node:test";
import { backfillKeyFor, cloudflareOriginalsLine } from "./r2-originals-rules";
import { isR2Key, r2KeySlot } from "./r2-plan";

const ASSET = "11111111-1111-4111-8111-111111111111";
const VERSION = "22222222-2222-4222-8222-222222222222";

test("copy keys use the upload scheme, are stable per version, and differ between versions", () => {
  const key = backfillKeyFor(ASSET, VERSION);
  assert.ok(isR2Key(key));
  assert.equal(r2KeySlot(key), ASSET);
  assert.equal(backfillKeyFor(ASSET, VERSION), key);
  assert.equal(backfillKeyFor(ASSET.toUpperCase(), VERSION.toUpperCase()), key);
  assert.notEqual(backfillKeyFor(ASSET, "33333333-3333-4333-8333-333333333333"), key);
  assert.doesNotMatch(key, /logo|png/i);
});

test("copy keys are exactly the ones the retired Cloudinary → R2 copy wrote, so deletes still find them", () => {
  // Recorded from lib/cloudinary-originals-backfill-rules.ts before it was deleted (Nov 22, 2026).
  assert.equal(backfillKeyFor(ASSET, VERSION), "originals/11111111-1111-4111-8111-111111111111/38a86059-dafb-4610-8dfa-a9841e4660f0");
});

test("Settings line for originals on Cloudflare", () => {
  assert.equal(cloudflareOriginalsLine({ inR2: 15, total: 2102 }), "Originals on Cloudflare: 15 of 2,102.");
  assert.equal(cloudflareOriginalsLine(null), null);
});
