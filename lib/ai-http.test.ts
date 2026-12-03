import assert from "node:assert/strict";
import test from "node:test";
import { basicClientCredentials, ipKey, readFormOrJson } from "./ai-http";

test("HTTP Basic client credentials", () => {
  const header = `Basic ${Buffer.from("almdam_client_1:s%3Acret").toString("base64")}`;
  assert.deepEqual(basicClientCredentials(header), { clientId: "almdam_client_1", clientSecret: "s:cret" });
  assert.equal(basicClientCredentials("Bearer x"), null);
  assert.equal(basicClientCredentials(`Basic ${Buffer.from("nocolon").toString("base64")}`), null);
  assert.equal(basicClientCredentials(null), null);
});

test("form and JSON bodies", async () => {
  const form = new Request("https://x/t", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=authorization_code&code=abc",
  });
  assert.deepEqual(await readFormOrJson(form), { grant_type: "authorization_code", code: "abc" });
  const json = new Request("https://x/t", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "refresh_token", n: 1 }),
  });
  assert.deepEqual(await readFormOrJson(json), { grant_type: "refresh_token" });
  const bad = new Request("https://x/t", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.deepEqual(await readFormOrJson(bad), {});
});

test("IP keys are hashed, stable, and never the raw address", () => {
  const a = ipKey(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }));
  assert.equal(a, ipKey(new Headers({ "x-forwarded-for": "203.0.113.9" })));
  assert.equal(a.includes("203.0.113.9"), false);
  assert.notEqual(a, ipKey(new Headers({ "x-forwarded-for": "203.0.113.10" })));
});
