import assert from "node:assert/strict";
import test from "node:test";
import { startsPageLoad, type LinkClick } from "./nav-progress";

const here = { origin: "https://assets.autumnlakemarketing.com", pathname: "/", search: "" };
const click = (patch: Partial<LinkClick> = {}): LinkClick => ({
  defaultPrevented: true,
  button: 0,
  modifier: false,
  href: "/review",
  target: "",
  download: false,
  ...patch,
});

test("a Link click to another page starts the bar", () => {
  assert.equal(startsPageLoad(click(), here), true);
  assert.equal(startsPageLoad(click({ href: "https://assets.autumnlakemarketing.com/collections/1" }), here), true);
  assert.equal(startsPageLoad(click({ href: "/?type=image" }), here), true);
});

test("clicks the browser handles itself are skipped", () => {
  assert.equal(startsPageLoad(click({ defaultPrevented: false }), here), false);
  assert.equal(startsPageLoad(click({ modifier: true }), here), false);
  assert.equal(startsPageLoad(click({ button: 1 }), here), false);
  assert.equal(startsPageLoad(click({ target: "_blank" }), here), false);
  assert.equal(startsPageLoad(click({ download: true }), here), false);
});

test("other sites, the same address, and hash links are skipped", () => {
  assert.equal(startsPageLoad(click({ href: "https://example.com/review" }), here), false);
  assert.equal(startsPageLoad(click({ href: "/" }), here), false);
  assert.equal(startsPageLoad(click({ href: "#top" }), here), false);
  assert.equal(startsPageLoad(click({ href: "/review" }), { ...here, pathname: "/review" }), false);
});
