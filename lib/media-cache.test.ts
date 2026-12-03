import assert from "node:assert/strict";
import test from "node:test";
import { EXPIRY_MARGIN_S, mediaCacheControl, sharedCacheSeconds } from "./media-cache";
import { LINK_TTL_S, linkExpiry, viewExpiry } from "./media-token";

const NOW = 1_800_000_000;

test("staff pictures stay private, cached by the browser only until the token expires", () => {
  const expiresAt = viewExpiry(NOW * 1000);
  const header = mediaCacheControl({ audience: { kind: "role", role: "viewer" }, expiresAt, nowSeconds: NOW });
  assert.match(header, /^private, max-age=\d+, immutable$/);
  assert.equal(sharedCacheSeconds(header), 0, "never in a shared cache");
  assert.ok(Number(/max-age=(\d+)/.exec(header)![1]) <= expiresAt - NOW - EXPIRY_MARGIN_S);
  assert.equal(mediaCacheControl({ audience: { kind: "role", role: "admin" }, expiresAt: NOW + 30, nowSeconds: NOW }), "private, no-cache");
});

test("share-link pictures go to the CDN, and a cached copy (stale included) ends before the token does", () => {
  for (const expiresAt of [viewExpiry(NOW * 1000), linkExpiry(NOW * 1000), NOW + 3 * 60, NOW + 20 * 60 * 60, NOW + 5 * 24 * 60 * 60]) {
    const header = mediaCacheControl({ audience: { kind: "link" }, expiresAt, nowSeconds: NOW });
    assert.match(header, /^public, max-age=\d+, s-maxage=\d+, stale-while-revalidate=\d+, immutable$/, header);
    const shared = sharedCacheSeconds(header);
    assert.ok(shared > 0, header);
    // The CDN serves this URL at most until `now + shared`; the token still works then.
    assert.ok(NOW + shared <= expiresAt - EXPIRY_MARGIN_S, `${header} outlives the token (${expiresAt - NOW}s left)`);
    assert.ok(Number(/max-age=(\d+)/.exec(header)![1]) <= expiresAt - NOW - EXPIRY_MARGIN_S, "browser copy too");
  }
  // A 10-minute link: about 9 minutes in all.
  const tenMinutes = mediaCacheControl({ audience: { kind: "link" }, expiresAt: NOW + LINK_TTL_S, nowSeconds: NOW });
  assert.equal(sharedCacheSeconds(tenMinutes), LINK_TTL_S - EXPIRY_MARGIN_S);
});

test("a link about to expire is not shared at all", () => {
  assert.equal(mediaCacheControl({ audience: { kind: "link" }, expiresAt: NOW + 90, nowSeconds: NOW }), "private, max-age=30");
  assert.equal(mediaCacheControl({ audience: { kind: "link" }, expiresAt: NOW + 30, nowSeconds: NOW }), "private, no-cache");
  assert.equal(mediaCacheControl({ audience: { kind: "link" }, expiresAt: NOW - 5, nowSeconds: NOW }), "private, no-cache");
});

test("public logos (no expiry) are shared for a day with a short stale window", () => {
  const header = mediaCacheControl({ audience: { kind: "public" }, expiresAt: null, nowSeconds: NOW });
  assert.equal(header, "public, max-age=3600, s-maxage=86400, stale-while-revalidate=3600");
  assert.equal(sharedCacheSeconds(header), 90_000);
});
