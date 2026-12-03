import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { THEME_INIT_SCRIPT, THEME_STORAGE_KEY, parseThemeChoice, resolveTheme } from "./theme";

test("parseThemeChoice keeps light and dark, anything else is system", () => {
  assert.equal(parseThemeChoice("light"), "light");
  assert.equal(parseThemeChoice("dark"), "dark");
  assert.equal(parseThemeChoice("system"), "system");
  assert.equal(parseThemeChoice(null), "system");
  assert.equal(parseThemeChoice("DARK"), "system");
});

test("resolveTheme follows the system only when nothing was chosen", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

function runInit(stored: string | null, systemDark: boolean, storageThrows = false): string | undefined {
  const attrs: Record<string, string> = {};
  runInNewContext(THEME_INIT_SCRIPT, {
    document: { documentElement: { setAttribute: (name: string, value: string) => (attrs[name] = value) } },
    localStorage: {
      getItem: (key: string) => {
        if (storageThrows) throw new Error("blocked");
        return key === THEME_STORAGE_KEY ? stored : null;
      },
    },
    window: { matchMedia: () => ({ matches: systemDark }) },
  });
  return attrs["data-theme"];
}

test("the inline script applies the same rules before paint", () => {
  assert.equal(runInit("dark", false), "dark");
  assert.equal(runInit("light", true), "light");
  assert.equal(runInit(null, true), "dark");
  assert.equal(runInit(null, false), "light");
  assert.equal(runInit("purple", true), "dark");
  assert.equal(runInit(null, true, true), "dark");
});
