import assert from "node:assert/strict";
import test from "node:test";
import {
  TOKEN_PREFIX,
  hashToken,
  isValidCodeChallenge,
  isValidCodeVerifier,
  newToken,
  parseBearer,
  parsePatExpiryDays,
  patExpiresAt,
  pkceChallenge,
  tokenHint,
  tokenKind,
  verifyPkceS256,
} from "./ai-tokens";

test("new tokens carry their prefix, are random, and hash to 64 hex characters", () => {
  const a = newToken("pat");
  const b = newToken("pat");
  assert.ok(a.startsWith(TOKEN_PREFIX.pat));
  assert.notEqual(a, b);
  assert.equal(tokenKind(a), "pat");
  assert.equal(tokenKind(newToken("access")), "access");
  assert.equal(tokenKind(newToken("refresh")), "refresh");
  assert.match(hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(hashToken(a), hashToken(a));
  assert.notEqual(hashToken(a), hashToken(b));
});

test("tokenKind rejects look-alikes", () => {
  const cases = ["", "almdam_pat_", "almdam_pat_short", `almdam_pat_${"a".repeat(42)}!`, `other_${"a".repeat(43)}`];
  for (const value of cases) assert.equal(tokenKind(value), null, value);
});

test("token hint shows the prefix and four characters only", () => {
  const token = `almdam_pat_${"Ab3d".padEnd(43, "x")}`;
  assert.equal(tokenHint(token), "almdam_pat_Ab3d…");
  assert.equal(tokenHint("nope"), "");
});

test("parseBearer", () => {
  assert.equal(parseBearer("Bearer abc"), "abc");
  assert.equal(parseBearer("bearer   abc  "), "abc");
  assert.equal(parseBearer("Basic abc"), null);
  assert.equal(parseBearer("Bearer a b"), null);
  assert.equal(parseBearer(null), null);
});

test("PKCE S256 matches the RFC 7636 example", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  assert.equal(pkceChallenge(verifier), challenge);
  assert.equal(verifyPkceS256(verifier, challenge), true);
  assert.equal(verifyPkceS256(`${verifier}x`, challenge), false);
  assert.equal(verifyPkceS256("short", challenge), false);
  assert.equal(isValidCodeVerifier("a".repeat(43)), true);
  assert.equal(isValidCodeVerifier("a".repeat(129)), false);
  assert.equal(isValidCodeChallenge(challenge), true);
  assert.equal(isValidCodeChallenge("plain-challenge"), false);
});

test("personal key expiry choices", () => {
  const now = new Date("2026-10-14T00:00:00Z");
  assert.equal(patExpiresAt(30, now)?.toISOString(), "2026-11-13T00:00:00.000Z");
  assert.equal(patExpiresAt(null, now), null);
  assert.equal(parsePatExpiryDays("90"), 90);
  assert.equal(parsePatExpiryDays("never"), null);
  assert.equal(parsePatExpiryDays("7"), undefined);
  assert.equal(parsePatExpiryDays("abc"), undefined);
});
