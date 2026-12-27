import assert from "node:assert/strict";
import test from "node:test";
import { EMBED_PLACEHOLDER_PNG } from "./embed-placeholder";
import {
  defaultEmbedPresetSlug,
  embedBlockNotifies,
  embedDecision,
  embedDeliveryExtension,
  embedPauseCopy,
  embedPresetAllowed,
  embedPresetChoices,
  embedPublicUrl,
  embedServeHeaders,
  embedSnippet,
  embedBlockedHeaders,
  newEmbedToken,
  normalizeEmbedAlt,
  parseEmbedToken,
  refererHost,
  requestOriginFromHeaders,
  shouldRecordEmbedHit,
  type EmbedAsset,
  type EmbedFlagState,
} from "./embed-rules";

const approved: EmbedAsset = {
  status: "approved",
  expired_at: null,
  restriction_reason: null,
  blocked_release: false,
};

const open = { revoked_at: null };
const on: EmbedFlagState = { embed_links_enabled: true, photo_releases_enabled: true };

const CASES: {
  name: string;
  asset: EmbedAsset | null;
  link: { revoked_at: string | null } | null;
  flags: EmbedFlagState;
  serve: boolean;
  httpStatus?: number;
  reason?: string;
}[] = [
  { name: "approved serves", asset: approved, link: open, flags: on, serve: true },
  {
    name: "flag off is 404 even when revoked",
    asset: approved,
    link: { revoked_at: "2026-10-06T00:00:00Z" },
    flags: { embed_links_enabled: false, photo_releases_enabled: true },
    serve: false,
    httpStatus: 404,
    reason: "disabled",
  },
  { name: "missing token", asset: approved, link: null, flags: on, serve: false, httpStatus: 410, reason: "missing" },
  {
    name: "revoked stays blocked on an approved asset",
    asset: approved,
    link: { revoked_at: "2026-10-06T00:00:00Z" },
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "revoked",
  },
  {
    name: "pending",
    asset: { ...approved, status: "pending" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "not_approved",
  },
  {
    name: "rejected",
    asset: { ...approved, status: "rejected" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "not_approved",
  },
  {
    name: "archived",
    asset: { ...approved, status: "archived" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "archived",
  },
  {
    name: "manual restrict",
    asset: { ...approved, status: "restricted", restriction_reason: "manual" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "restricted",
  },
  {
    name: "restriction reason on an approved row",
    asset: { ...approved, restriction_reason: "manual" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "restricted",
  },
  {
    name: "expiry in the past",
    asset: { ...approved, expired_at: "2026-10-01T00:00:00Z", status: "restricted" },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "expired",
  },
  {
    name: "linked release blocks while photo releases are on",
    asset: { ...approved, blocked_release: true },
    link: open,
    flags: on,
    serve: false,
    httpStatus: 410,
    reason: "release",
  },
  {
    name: "linked release is ignored when photo releases are off",
    asset: { ...approved, blocked_release: true },
    link: open,
    flags: { embed_links_enabled: true, photo_releases_enabled: false },
    serve: true,
  },
  {
    name: "re-approved asset serves again",
    asset: approved,
    link: open,
    flags: on,
    serve: true,
  },
];

test("embedDecision table", () => {
  for (const row of CASES) {
    const decision = embedDecision(row.asset, row.link, row.flags);
    assert.equal(decision.serve, row.serve, row.name);
    if (!decision.serve) {
      assert.equal(decision.httpStatus, row.httpStatus, row.name);
      assert.equal(decision.reason, row.reason, row.name);
    }
  }
});

test("pause copy for a restricted or expired asset", () => {
  const decision = embedDecision(
    { ...approved, status: "restricted", restriction_reason: "asset_expired" },
    open,
    on,
  );
  assert.equal(embedPauseCopy(decision), "Embeds paused while this asset is restricted");
  assert.equal(embedPauseCopy({ serve: true }), null);
});

test("status blocks notify; the off switch and upstream failures do not", () => {
  assert.equal(embedBlockNotifies("restricted"), true);
  assert.equal(embedBlockNotifies("expired"), true);
  assert.equal(embedBlockNotifies("revoked"), true);
  assert.equal(embedBlockNotifies("disabled"), false);
  assert.equal(embedBlockNotifies("upstream"), false);
});

test("token parse keeps an optional image suffix and rejects a dotted token", () => {
  const token = newEmbedToken();
  assert.equal(token.length, 24);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(parseEmbedToken(`${token}.jpg`), { token, extension: "jpg" });
  assert.deepEqual(parseEmbedToken(`${token}.PNG`), { token, extension: "png" });
  assert.deepEqual(parseEmbedToken(token), { token, extension: null });
  assert.equal(parseEmbedToken("../secret"), null);
  assert.equal(parseEmbedToken(`${token}.svg`), null);
  assert.equal(parseEmbedToken("short"), null);
});

test("referer host drops the path and stores nothing for a bad header", () => {
  assert.equal(refererHost("https://news.example.com/people/jane?x=1"), "news.example.com");
  assert.equal(refererHost("http://localhost:3000/assets/abc"), "localhost");
  assert.equal(refererHost("not a url"), null);
  assert.equal(refererHost(null), null);
});

test("hit logging samples only successful floods", () => {
  assert.equal(shouldRecordEmbedHit({ countInWindow: 2000, served: true }), true);
  assert.equal(shouldRecordEmbedHit({ countInWindow: 2001, served: true }), false);
  assert.equal(shouldRecordEmbedHit({ countInWindow: 2010, served: true }), true);
  assert.equal(shouldRecordEmbedHit({ countInWindow: 5000, served: false }), true);
});

test("preset rules match downloads for SVG and PDF and hide Original for photos", () => {
  assert.deepEqual(embedPresetAllowed("image/jpeg", { format: "jpg", active: true }), { ok: true });
  assert.equal(embedPresetAllowed("image/jpeg", { format: "original", active: true }).ok, false);
  assert.equal(embedPresetAllowed("image/svg+xml", { format: "jpg", active: true }).ok, false);
  assert.deepEqual(embedPresetAllowed("application/pdf", { format: "original", active: true }), { ok: true });
  assert.equal(embedPresetAllowed("image/png", { format: "jpg", active: false }).ok, false);
  const choices = embedPresetChoices(
    [
      { slug: "original", format: "original" },
      { slug: "web-large", format: "jpg" },
      { slug: "social-square", format: "jpg" },
    ],
    "image/jpeg",
  );
  assert.deepEqual(choices.map((preset) => preset.slug), ["web-large", "social-square"]);
  assert.equal(defaultEmbedPresetSlug(choices.map((preset) => preset.slug)), "web-large");
  assert.equal(defaultEmbedPresetSlug(["web-large", "logo-png"], "image/png"), "logo-png");
  assert.equal(defaultEmbedPresetSlug(["web-large", "logo-png"], "image/svg+xml"), "logo-png");
  assert.equal(defaultEmbedPresetSlug(["web-large", "logo-png"], "image/jpeg"), "web-large");
  assert.equal(embedDeliveryExtension("jpg", "image/png"), "jpg");
  assert.equal(embedDeliveryExtension("original", "image/svg+xml"), null);
});

test("snippet is an img tag and never a Cloudinary URL", () => {
  const url = embedPublicUrl("https://assets.autumnlakemarketing.com/", "abc_def-0123456789ABCD", "jpg");
  assert.equal(url, "https://assets.autumnlakemarketing.com/e/abc_def-0123456789ABCD.jpg");
  const snippet = embedSnippet(url, `Lobby "east" <wing> & more`);
  assert.equal(
    snippet,
    `<img src="https://assets.autumnlakemarketing.com/e/abc_def-0123456789ABCD.jpg" alt="Lobby &quot;east&quot; &lt;wing&gt; &amp; more" loading="lazy">`,
  );
  assert.equal(snippet.includes("cloudinary"), false);
  assert.equal(snippet.includes("res.cloudinary.com"), false);
  const alt = normalizeEmbedAlt("  hello   world ");
  assert.equal(alt.ok, true);
  if (alt.ok) assert.equal(alt.value, "hello world");
});

test("serve headers cache for five minutes and blocked headers do not", () => {
  const served = embedServeHeaders("image/jpeg; charset=binary");
  const blocked = embedBlockedHeaders();
  assert.equal(served["Cache-Control"], "public, max-age=300, s-maxage=300");
  assert.equal(served["Content-Type"], "image/jpeg");
  assert.equal(served["Content-Disposition"], "inline");
  assert.equal("Location" in served, false);
  assert.equal(blocked["Cache-Control"], "no-store");
  assert.equal(blocked["Content-Type"], "image/png");
  assert.equal(JSON.stringify(served).includes("cloudinary"), false);
  assert.equal(JSON.stringify(blocked).includes("cloudinary"), false);
  assert.equal(EMBED_PLACEHOLDER_PNG.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(EMBED_PLACEHOLDER_PNG.includes(Buffer.from("res.cloudinary.com")), false);
});

test("origin falls back when the host header is not a host", () => {
  assert.equal(
    requestOriginFromHeaders({ get: (name) => (name === "host" ? "assets.autumnlakemarketing.com" : null) }),
    "https://assets.autumnlakemarketing.com",
  );
  assert.equal(
    requestOriginFromHeaders({ get: (name) => (name === "host" ? "localhost:3000" : null) }),
    "http://localhost:3000",
  );
  assert.equal(
    requestOriginFromHeaders({ get: (name) => (name === "host" ? "evil.com/path" : null) }),
    "https://assets.autumnlakemarketing.com",
  );
});
