import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { CAPABILITY_INFO } from "./access-grant-rules";
import { allToolSpecs, toolCatalog } from "./mcp-catalog";
import { guideMarkdown } from "./mcp-guide";
import { APP_MAP, TOOL_PLACES, describeTool, toolWhoLine } from "./mcp-tool-places";
import { ALL_TOOL_NAMES, ALL_TOOL_RULES, ruleCapabilities } from "./mcp-tool-rules";

const APP_DIR = path.join(__dirname, "..", "app");

/** Whether `/a/<id>/b` is a page: route groups are transparent, `<x>` matches a [dynamic] folder. */
function isPage(urlPath: string): boolean {
  const segments = urlPath.split("?")[0].split("/").filter(Boolean);
  function walk(dir: string, rest: string[]): boolean {
    const children = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    for (const group of children.filter((entry) => /^\(.+\)$/.test(entry.name))) {
      if (walk(path.join(dir, group.name), rest)) return true;
    }
    if (rest.length === 0) return existsSync(path.join(dir, "page.tsx"));
    const [head, ...tail] = rest;
    const dynamic = /^<.+>$/.test(head);
    for (const child of children) {
      const matches = dynamic ? /^\[[^.\]]+\]$/.test(child.name) : child.name === head;
      if (matches && walk(path.join(dir, child.name), tail)) return true;
    }
    return false;
  }
  return walk(APP_DIR, segments);
}

/** Every `/path` named in a sentence (not ids like almdam://, not "w/o"). */
function pathsIn(text: string): string[] {
  return [...text.matchAll(/(?<![\w:/.<])\/(?:[a-z<][\w<>.-]*(?:\/[\w<>.-]+)*)?(?:\?[\w=]+)?/g)]
    .map((match) => match[0].replace(/[.,)]+$/, ""));
}

test("every tool has a place in ALMDAM, and nothing else does", () => {
  assert.deepEqual(Object.keys(TOOL_PLACES).sort(), [...ALL_TOOL_NAMES].sort());
});

test("every page named in a tool's place or the app map exists", () => {
  const named = new Set<string>();
  for (const text of [...Object.values(TOOL_PLACES), ...APP_MAP.flatMap((place) => [place.path, place.what])]) {
    for (const found of pathsIn(text)) named.add(found);
  }
  assert.ok(named.has("/assets/<id>") && named.has("/admin/access") && named.has("/branding/templates"), [...named].join(" "));
  for (const page of named) assert.ok(isPage(page), `${page} is not a page in app/`);
  assert.equal(isPage("/no-such-page"), false, "the checker can fail");
});

test("tool descriptions end with who can use it and where it lives, built from the rule", () => {
  const specs = allToolSpecs();
  assert.equal(specs.length, ALL_TOOL_NAMES.length);
  for (const spec of specs) {
    const lines = spec.description.split("\n");
    const who = lines.filter((line) => line.startsWith("Who can use it:"));
    const where = lines.filter((line) => line.startsWith("Where in ALMDAM:"));
    assert.equal(who.length, 1, `${spec.name}: one who line`);
    assert.equal(where.length, 1, `${spec.name}: one where line`);
    const rule = ALL_TOOL_RULES[spec.name as keyof typeof ALL_TOOL_RULES];
    assert.equal(who[0], toolWhoLine(rule), spec.name);
    assert.equal(lines.at(-1), `Where in ALMDAM: ${TOOL_PLACES[spec.name as keyof typeof TOOL_PLACES]}`, spec.name);
    for (const capability of ruleCapabilities(rule)) {
      assert.ok(who[0].includes(CAPABILITY_INFO[capability].label), `${spec.name} names ${capability}`);
      assert.ok(who[0].includes("Admin → Access"), `${spec.name} says grants can change it`);
    }
  }
  // The catalog's one-line summary is still the tool's own first line.
  assert.ok(toolCatalog().every((entry) => !entry.summary.startsWith("Who can use it")));
});

test("who lines follow the rule: roles for role tools, capabilities for grantable ones", () => {
  assert.equal(
    toolWhoLine(ALL_TOOL_RULES.search_library),
    "Who can use it: Viewers, Contributors, Approvers, and Admins whose AI app has Read access.",
  );
  assert.match(toolWhoLine(ALL_TOOL_RULES.list_collections), /"View Collections" in ALMDAM \(Approvers and Admins by default;/);
  assert.match(toolWhoLine(ALL_TOOL_RULES.start_upload), /"Upload files" .*Contributors, Approvers, and Admins by default/);
  assert.match(toolWhoLine(ALL_TOOL_RULES.approve_assets), /"Use the Review queue" and "Approve uploads"/);
  assert.match(toolWhoLine(ALL_TOOL_RULES.add_tags), /"Edit tags".*Contribute access/);
  assert.equal(toolWhoLine(ALL_TOOL_RULES.list_users), "Who can use it: Admins whose AI app has Admin access.");
  assert.equal(describeTool("nope", "Does a thing.", ALL_TOOL_RULES.get_asset).split("\n").length, 2, "no place, no where line");
});

test("tool titles use ALMDAM's words: Branding, not Core", () => {
  for (const spec of allToolSpecs()) assert.doesNotMatch(spec.title, /\bCore\b/, spec.name);
});

test("find_similar says it compares words, not pictures", () => {
  const spec = allToolSpecs().find((tool) => tool.name === "find_similar");
  assert.ok(spec);
  assert.match(spec.description, /not pictures/);
  assert.match(spec.description, /text embedding/);
  assert.doesNotMatch(spec.description, /look like|looks like/);
});

test("view_asset tells the AI app the size cap, that originals never leave, and where the picture goes", () => {
  const spec = allToolSpecs().find((tool) => tool.name === "view_asset");
  assert.ok(spec);
  assert.match(spec.description, /768 pixels/);
  assert.match(spec.description, /200 KB/);
  assert.match(spec.description, /original file is never sent/);
  assert.match(spec.description, /goes to this AI app and the AI model it uses/);
});

test("the overview guide has the app map, access grants, and the picture rules", () => {
  const text = guideMarkdown("overview") ?? "";
  for (const piece of ["## Where things live", "**Library** (/)", "**Branding** (/branding)", "**Collections** (/collections)", "**Review** (/review)", "**Requests** (/requests)", "**Admin** (/admin)", "Admin → Access", "**Creator**", "**Tags**", "**AI description**", "not a ladder", "view_asset"]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.doesNotMatch(text, /Each role can do everything the roles before it\s+can\./, "the old ladder sentence is gone");
});
