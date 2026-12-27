import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizationServerMetadata,
  checkAuthorizeRequest,
  cleanClientName,
  parseClientRegistration,
  protectedResourceMetadata,
  readAuthorizeParams,
  redirectHostLabel,
  redirectWithParams,
  resourceMatches,
  validateRedirectUri,
  wwwAuthenticate,
} from "./ai-oauth-rules";

const ORIGIN = "https://assets.autumnlakemarketing.com";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("redirect URIs: https, loopback http, and app schemes only", () => {
  const ok = [
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "http://localhost:33418/callback",
    "http://127.0.0.1:6274/oauth/callback",
    "cursor://anysphere.cursor-retrieval/oauth/user-almdam/callback",
    "https://example.com/cb?tenant=1",
  ];
  const bad = [
    "http://evil.example.com/cb",
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "https://claude.ai/cb#frag",
    "https://user:pass@claude.ai/cb",
    "https://claude.ai/c b",
    "not a url",
    "",
    `https://example.com/${"a".repeat(2100)}`,
    42,
  ];
  for (const value of ok) assert.equal(validateRedirectUri(value), value, value);
  for (const value of bad) assert.equal(validateRedirectUri(value), null, String(value).slice(0, 40));
});

test("client registration", () => {
  const good = parseClientRegistration({
    client_name: "Claude <script>",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.value.client_name, "Claude script");
    assert.deepEqual(good.value.redirect_uris, ["https://claude.ai/api/mcp/auth_callback"]);
    assert.equal(good.value.token_endpoint_auth_method, "none");
  }
  const cases: { body: unknown; error: string }[] = [
    { body: null, error: "invalid_client_metadata" },
    { body: { redirect_uris: [] }, error: "invalid_redirect_uri" },
    { body: { redirect_uris: ["http://evil.example.com/cb"] }, error: "invalid_redirect_uri" },
    { body: { redirect_uris: ["https://a.example/cb"], grant_types: ["client_credentials"] }, error: "invalid_client_metadata" },
    { body: { redirect_uris: ["https://a.example/cb"], grant_types: ["refresh_token"] }, error: "invalid_client_metadata" },
    { body: { redirect_uris: ["https://a.example/cb"], response_types: ["token"] }, error: "invalid_client_metadata" },
    { body: { redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "private_key_jwt" }, error: "invalid_client_metadata" },
    { body: { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`) }, error: "invalid_redirect_uri" },
  ];
  for (const row of cases) {
    const got = parseClientRegistration(row.body);
    assert.equal(got.ok, false, JSON.stringify(row.body));
    if (!got.ok) assert.equal(got.error, row.error, JSON.stringify(row.body));
  }
  assert.equal(cleanClientName(""), "AI app");
  assert.equal(cleanClientName("  Cursor\n\tIDE "), "Cursor IDE");
});

test("authorize request checks", () => {
  const client = { client_id: "c1", redirect_uris: ["https://claude.ai/cb"] };
  const base = readAuthorizeParams(
    new URLSearchParams({
      client_id: "c1",
      redirect_uri: "https://claude.ai/cb",
      response_type: "code",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "xyz",
      resource: `${ORIGIN}/api/mcp`,
    }),
  );
  assert.deepEqual(checkAuthorizeRequest(base, client, ORIGIN), { kind: "ok", redirectUri: "https://claude.ai/cb" });
  assert.equal(checkAuthorizeRequest(base, null, ORIGIN).kind, "fatal");
  assert.equal(checkAuthorizeRequest({ ...base, redirect_uri: "https://evil.example/cb" }, client, ORIGIN).kind, "fatal");
  assert.equal(checkAuthorizeRequest({ ...base, redirect_uri: "" }, client, ORIGIN).kind, "ok");
  assert.equal(
    checkAuthorizeRequest({ ...base, redirect_uri: "" }, { ...client, redirect_uris: ["https://a/1", "https://a/2"] }, ORIGIN).kind,
    "fatal",
  );
  const errors: [Partial<typeof base>, string][] = [
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge: "" }, "invalid_request"],
    [{ resource: "https://other.example/api/mcp" }, "invalid_target"],
  ];
  for (const [patch, error] of errors) {
    const got = checkAuthorizeRequest({ ...base, ...patch }, client, ORIGIN);
    assert.equal(got.kind, "redirect_error", error);
    if (got.kind === "redirect_error") assert.equal(got.error, error);
  }
});

test("resource, redirect, and discovery helpers", () => {
  assert.equal(resourceMatches(undefined, ORIGIN), true);
  assert.equal(resourceMatches(`${ORIGIN}/api/mcp/`, ORIGIN), true);
  assert.equal(resourceMatches(ORIGIN, ORIGIN), true);
  assert.equal(resourceMatches("https://evil.example/api/mcp", ORIGIN), false);
  assert.equal(
    redirectWithParams("https://claude.ai/cb?x=1", { code: "abc", state: "s t", empty: "" }),
    "https://claude.ai/cb?x=1&code=abc&state=s+t",
  );
  assert.equal(redirectHostLabel("https://claude.ai/api/cb"), "claude.ai");
  assert.equal(redirectHostLabel("http://localhost:3000/cb"), "localhost:3000");
  assert.equal(redirectHostLabel("cursor://anysphere.cursor-retrieval/cb"), "cursor://anysphere.cursor-retrieval");
  const resource = protectedResourceMetadata(ORIGIN);
  assert.equal(resource.resource, `${ORIGIN}/api/mcp`);
  assert.deepEqual(resource.authorization_servers, [ORIGIN]);
  const server = authorizationServerMetadata(ORIGIN);
  assert.equal(server.authorization_endpoint, `${ORIGIN}/connect`);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);
  assert.match(wwwAuthenticate(ORIGIN), /resource_metadata="https:\/\/assets\.autumnlakemarketing\.com\/\.well-known\/oauth-protected-resource"/);
  assert.match(
    wwwAuthenticate(ORIGIN, { code: "invalid_token", description: 'Bad "token"' }),
    /error="invalid_token", error_description="Bad token"/,
  );
});
