import assert from "node:assert/strict";
import test from "node:test";
import { libraryHistoryStep, libraryStartFrom, type HistoryEntry, type LibraryHistoryEvent } from "./library-history-rules";
import { readFileSync } from "node:fs";

/** A tiny browser history: entries are URLs, `at` is the current one. */
class FakeHistory {
  entries: string[];
  at = 0;
  entry: HistoryEntry = "settled";
  constructor(start: string) {
    this.entries = [start];
  }
  get url() {
    return this.entries[this.at];
  }
  step(event: LibraryHistoryEvent, url: string) {
    const out = libraryHistoryStep(this.entry, event, url !== this.url);
    this.entry = out.entry;
    if (out.write === "push") {
      this.entries = [...this.entries.slice(0, this.at + 1), url];
      this.at += 1;
    } else if (out.write === "replace") {
      this.entries[this.at] = url;
    }
  }
  back() {
    this.at = Math.max(0, this.at - 1);
    this.step("pop", this.url);
  }
  forward() {
    this.at = Math.min(this.entries.length - 1, this.at + 1);
    this.step("pop", this.url);
  }
}

test("Back returns to the last search, not to each typing pause", () => {
  const h = new FakeHistory("/");
  // Type "flyers" with two pauses, then Enter.
  h.step("typing", "/?q=fly");
  h.step("typing", "/?q=flyers");
  h.step("submit", "/?q=flyers");
  // Type "garden" and press Enter before any pause.
  h.step("submit", "/?q=garden");
  assert.deepEqual(h.entries, ["/", "/?q=flyers", "/?q=garden"]);
  h.back();
  assert.equal(h.url, "/?q=flyers");
  h.back();
  assert.equal(h.url, "/");
  h.forward();
  assert.equal(h.url, "/?q=flyers");
});

test("a filter change pushes; Back undoes just the filter", () => {
  const h = new FakeHistory("/?q=garden");
  h.step("filter", "/?q=garden&facility=bayside");
  h.step("filter", "/?q=garden&facility=bayside&creator=joe");
  h.back();
  assert.equal(h.url, "/?q=garden&facility=bayside");
  h.back();
  assert.equal(h.url, "/?q=garden");
});

test("typing after Back starts a new entry instead of overwriting the one Back landed on", () => {
  const h = new FakeHistory("/");
  h.step("submit", "/?q=flyers");
  h.step("submit", "/?q=garden");
  h.back();
  h.step("typing", "/?q=lobby");
  h.step("typing", "/?q=lobby%20chairs");
  assert.deepEqual(h.entries, ["/", "/?q=flyers", "/?q=lobby%20chairs"]);
  h.back();
  assert.equal(h.url, "/?q=flyers", "the search Back landed on is still there");
});

test("a live search the person never submitted still counts as one entry", () => {
  const h = new FakeHistory("/");
  h.step("typing", "/?q=bench");
  h.step("filter", "/?q=bench&type=image");
  h.back();
  assert.equal(h.url, "/?q=bench");
});

test("nothing changed, nothing written", () => {
  assert.deepEqual(libraryHistoryStep("settled", "typing", false), { write: null, entry: "settled" });
  assert.deepEqual(libraryHistoryStep("draft", "submit", false), { write: null, entry: "settled" });
  assert.deepEqual(libraryHistoryStep("draft", "pop", true), { write: null, entry: "settled" });
});

test("Back from a file: the address bar's search wins over an older render Next handed back (item 6)", () => {
  // Next rendered the Library as first loaded ("") while the address bar says q=logo.
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=logo", snapshotKey: "q=logo", provisional: false }), "snapshot");
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=logo", snapshotKey: "q=bench", provisional: false }), "fetch");
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=logo", snapshotKey: null, provisional: false }), "fetch");
  // They agree (a full load, or Next fetched the right page): the server's grid.
  assert.equal(libraryStartFrom({ propsKey: "q=logo", urlKey: "q=logo", snapshotKey: "q=bench", provisional: false }), "props");
  // On the server there is no address bar; the provisional grid is only a placeholder.
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: null, snapshotKey: null, provisional: false }), "props");
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=logo", snapshotKey: "q=logo", provisional: true }), "props");
});

test("the Library lets Next follow its address bar (no __NA state passed to pushState)", () => {
  // Passing Next's own state made its patched pushState skip the router update, so router.refresh()
  // put an old address back and Back restored the Library as first loaded (item 6).
  const source = readFileSync(new URL("../app/components/library/history.ts", import.meta.url), "utf8");
  assert.match(source, /pushState\(null, "", url\)/);
  assert.match(source, /replaceState\(null, "", url\)/);
  assert.doesNotMatch(source, /history\.state/);
});
