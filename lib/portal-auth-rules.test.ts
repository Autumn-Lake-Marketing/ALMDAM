/**
 * Marketing Portal read API: the pure rules (token config, header parsing, constant-time match,
 * limits), the static catalogue, and the audit helpers it uses. No database; runs in CI.
 * Token values here are fake test strings.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { auditWriteAllowed, buildAuditInsert, scrubAuditJson } from "./audit";
import { activityActionLabel, activityKind } from "./activity-labels";
import { isPublicPath } from "./auth-rules";
import {
  addressKey,
  bearerToken,
  matchPortalToken,
  portalConfig,
  PORTAL_FAILURES_PER_WINDOW,
  PORTAL_READS_PER_WINDOW,
  refusalReason,
  WindowLimiter,
} from "./portal-auth-rules";
import { FIGTREE_FILES, FONT_INFO, PORTAL_API_PREFIX, PORTAL_ENDPOINTS, TEMPLATE_ART } from "./portal-catalogue";

const ROOT = join(__dirname, "..");
const A = "test-portal-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "test-portal-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const OFF = { ok: false } as const;

describe("portal token config", () => {
  test("unset, blank, too short, or reused is not set up", () => {
    assert.deepEqual(portalConfig({}), { ...OFF, reason: "unset" });
    assert.deepEqual(portalConfig({ MARKETING_PORTAL_READ_TOKEN: "   " }), { ...OFF, reason: "unset" });
    assert.deepEqual(portalConfig({ MARKETING_PORTAL_READ_TOKEN: "x".repeat(31) }), { ...OFF, reason: "too_short" });
    for (const name of ["CRON_SECRET", "DATABASE_URL", "VIDEO_WORKER_SECRET", "VIDEO_WORKER_GITHUB_TOKEN", "MEDIA_SIGNING_SECRET", "SUPABASE_SERVICE_ROLE_KEY", "DROPBOX_APP_SECRET", "R2_SECRET_ACCESS_KEY"]) {
      assert.deepEqual(portalConfig({ MARKETING_PORTAL_READ_TOKEN: A, [name]: A }), { ...OFF, reason: "reused" }, name);
    }
    // The previous token alone never opens the API.
    assert.deepEqual(portalConfig({ MARKETING_PORTAL_READ_TOKEN_PREVIOUS: A }), { ...OFF, reason: "unset" });
  });

  test("current, and previous only while it is long, different, and not another secret", () => {
    const one = portalConfig({ MARKETING_PORTAL_READ_TOKEN: ` ${A} ` });
    assert.ok(one.ok);
    assert.deepEqual(one.tokens.map((t) => t.slot), ["current"]);
    const two = portalConfig({ MARKETING_PORTAL_READ_TOKEN: A, MARKETING_PORTAL_READ_TOKEN_PREVIOUS: B });
    assert.ok(two.ok);
    assert.deepEqual(two.tokens.map((t) => t.slot), ["current", "previous"]);
    for (const previous of ["short", A]) {
      const c = portalConfig({ MARKETING_PORTAL_READ_TOKEN: A, MARKETING_PORTAL_READ_TOKEN_PREVIOUS: previous });
      assert.ok(c.ok);
      assert.equal(c.tokens.length, 1);
    }
    for (const name of ["CRON_SECRET", "DROPBOX_APP_SECRET", "VIDEO_WORKER_GITHUB_TOKEN"]) {
      const reused = portalConfig({ MARKETING_PORTAL_READ_TOKEN: A, MARKETING_PORTAL_READ_TOKEN_PREVIOUS: B, [name]: B });
      assert.ok(reused.ok);
      assert.equal(reused.tokens.length, 1, name);
    }
    // Digests only: the config never holds the token text.
    assert.ok(!JSON.stringify(two).includes("test-portal-token"));
  });
});

describe("portal header and match", () => {
  const config = portalConfig({ MARKETING_PORTAL_READ_TOKEN: A, MARKETING_PORTAL_READ_TOKEN_PREVIOUS: B });
  assert.ok(config.ok);
  const tokens = config.tokens;

  test("bearer parsing", () => {
    assert.equal(bearerToken(`Bearer ${A}`), A);
    assert.equal(bearerToken(`bearer ${A}  `), A);
    for (const bad of [null, undefined, "", "Bearer", "Bearer ", "Bearer  ", `Basic ${A}`, `Bearer ${A} extra`, `${A}`, `Bearer ${"x".repeat(1100)}`]) {
      assert.equal(bearerToken(bad), "", JSON.stringify(bad)?.slice(0, 30));
    }
    assert.equal(refusalReason(null), "missing");
    assert.equal(refusalReason("Bearer "), "missing");
    assert.equal(refusalReason("Bearer nope"), "invalid");
  });

  test("match: current, previous, and nothing else", () => {
    assert.equal(matchPortalToken(`Bearer ${A}`, tokens), "current");
    assert.equal(matchPortalToken(`Bearer ${B}`, tokens), "previous");
    for (const bad of [null, "", "Bearer ", `Bearer ${A}x`, `Bearer ${A.slice(0, -1)}`, `Bearer ${A.toUpperCase()}`, `Basic ${A}`]) {
      assert.equal(matchPortalToken(bad, tokens), null, String(bad));
    }
    assert.equal(matchPortalToken(`Bearer ${A}`, []), null);
  });

  test("constant time: digests of equal length, every token compared, no early exit", () => {
    const source = readFileSync(join(ROOT, "lib", "portal-auth-rules.ts"), "utf8");
    const fn = source.slice(source.indexOf("export function matchPortalToken"), source.indexOf("export function refusalReason"));
    assert.match(fn, /timingSafeEqual\(candidate, token\.digest\)/);
    assert.match(fn, /for \(const token of tokens\)/);
    assert.doesNotMatch(fn, /return token\.slot|break;|===\s*token|token\s*===/);
    assert.ok(tokens.every((t) => t.digest.length === 32));
  });
});

describe("portal limits", () => {
  test("reads: the window's max passes, the next waits until the window ends", () => {
    const limiter = new WindowLimiter(3, 60_000);
    const t = 1_000_000;
    assert.equal(limiter.hit("k", t), 0);
    assert.equal(limiter.hit("k", t + 1), 0);
    assert.equal(limiter.hit("k", t + 2), 0);
    assert.equal(limiter.blockedFor("k", t + 3), 60, "at the max: the next request would be over it");
    assert.equal(limiter.hit("k", t + 4), 60);
    assert.equal(limiter.blockedFor("k", t + 5), 60);
    assert.equal(limiter.hit("k", t + 30_000), 30);
    assert.equal(limiter.hit("other", t + 30_000), 0);
    assert.equal(limiter.hit("k", t + 60_000), 0, "a new window");
    assert.equal(limiter.firstInWindow("k", t + 60_000), true);
    limiter.hit("k", t + 60_001);
    assert.equal(limiter.firstInWindow("k", t + 60_001), false);
  });

  test("blockedFor counts nothing", () => {
    const limiter = new WindowLimiter(1, 60_000);
    assert.equal(limiter.blockedFor("k", 0), 0);
    limiter.hit("k", 0);
    assert.equal(limiter.blockedFor("k", 1000), 59);
    assert.equal(limiter.blockedFor("k", 60_000), 0);
  });

  test("defaults and the address key", () => {
    assert.equal(PORTAL_READS_PER_WINDOW, 300);
    assert.equal(PORTAL_FAILURES_PER_WINDOW, 20);
    const key = addressKey(new Headers({ "x-real-ip": "203.0.113.5" }));
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.ok(!key.includes("203"));
    assert.equal(addressKey(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" })), key);
  });
});

describe("portal catalogue", () => {
  test("every template art file exists and every file in public/brand/templates is listed", () => {
    for (const file of TEMPLATE_ART) {
      assert.ok(existsSync(join(ROOT, "public", file.path)), file.path);
      assert.ok(/\.(svg|png)$/.test(file.path), `${file.path} must skip the sign-in proxy`);
    }
    for (const name of readdirSync(join(ROOT, "public", "brand", "templates"))) {
      assert.ok(TEMPLATE_ART.some((f) => f.path === `/brand/templates/${name}`), name);
    }
    assert.ok(!JSON.stringify(TEMPLATE_ART).includes("brand-fonts"));
  });

  test("fonts: Figtree files exist; Proxima Nova is not available", () => {
    for (const file of FIGTREE_FILES) assert.ok(existsSync(join(ROOT, "public", file.path)), file.path);
    assert.ok(existsSync(join(ROOT, "public", FONT_INFO.figtree.licence_file)));
    assert.equal(FONT_INFO.proxima_nova.available, false);
    assert.equal(FONT_INFO.figtree.publicly_fetchable, false);
  });

  test("every documented endpoint has a route file under the public prefix", () => {
    for (const endpoint of PORTAL_ENDPOINTS) {
      assert.ok(endpoint.path.startsWith(PORTAL_API_PREFIX));
      assert.ok(isPublicPath(endpoint.path.replace(/\{id\}/g, "x")), endpoint.path);
      const dir = endpoint.path.slice("/api/".length).replace(/\{id\}/g, "[id]");
      assert.ok(existsSync(join(ROOT, "app", "api", dir, "route.ts")), endpoint.path);
    }
    assert.equal(isPublicPath("/api/portal"), false);
    assert.equal(isPublicPath("/api/portal/v2"), false);
  });
});

describe("portal link reserve matches the media route", () => {
  test("presign lifetime and maxDuration", () => {
    const route = readFileSync(join(ROOT, "app", "api", "media", "[token]", "route.ts"), "utf8");
    const api = readFileSync(join(ROOT, "lib", "portal-api.ts"), "utf8");
    const max = /export const maxDuration = (\d+);/.exec(route)?.[1];
    assert.equal(api.match(/export const MEDIA_ROUTE_MAX_S = (\d+);/)?.[1], max);
    const presigns = [...route.matchAll(/presignGet\([^)]*?, (\d+),/g)].map((m) => m[1]);
    assert.ok(presigns.length >= 3);
    for (const ttl of presigns) assert.equal(api.match(/export const MEDIA_PRESIGN_S = (\d+);/)?.[1], ttl);
  });
});

describe("portal audit rows", () => {
  test("always logged, labelled, and filed under Sharing", () => {
    const off = { activity_log_enabled: false, bulk_undo_enabled: false };
    assert.equal(auditWriteAllowed("portal.read", null, off), true);
    assert.equal(auditWriteAllowed("portal.denied", null, off), true);
    assert.equal(activityActionLabel("portal.read"), "Marketing Portal read data");
    assert.equal(activityKind("portal.denied"), "sharing");
  });

  test("service actor kind, and user before the migration", () => {
    const row = { actorEmail: "service:marketing-portal", actorKind: "service" as const, action: "portal.read", entityType: "portal" as const, after: { endpoint: "facilities", key_slot: "current" } };
    const insert = buildAuditInsert([row]);
    assert.ok(insert);
    assert.match(insert.text, /actor_kind/);
    assert.ok(insert.values.includes("service"));
    const fallback = buildAuditInsert([row], { serviceAsUser: true });
    assert.ok(fallback && !fallback.values.includes("service") && fallback.values.includes("user"));
    assert.deepEqual(scrubAuditJson({ endpoint: "x", key_slot: "current", token: "never" }), { endpoint: "x", key_slot: "current" });
  });
});
