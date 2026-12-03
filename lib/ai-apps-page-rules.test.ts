import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiSetupGuides } from "../app/components/ai/AiSetupGuides";
import {
  AI_APPS_CANNOT_CONNECT,
  AI_APPS_PAUSED_DISCONNECT_NOTE,
  AI_APPS_PAUSED_MESSAGE,
  AI_APPS_PROMISES,
  AI_APPS_WHAT_IS_THIS,
  AI_LEVEL_PLAIN,
  AI_LEVEL_TECH_NAME,
  PLAIN_LEVELS,
  cursorConfigSnippet,
  disconnectConfirm,
  jargonIn,
  levelChoiceNote,
  limitOptionLabel,
  nextTabIndex,
  plainLevelsLabel,
  plainLimitLabel,
  setupTabFrom,
  timeAgo,
  withAddress,
} from "./ai-apps-page-rules";
import { AI_LEVELS, AI_LEVEL_LIMITS } from "./ai-levels";
import { AI_SETUP_GUIDES, ALMDAM_MCP_URL } from "./help-content";

test("every level has a plain name, a plain sentence, and its technical name", () => {
  assert.deepEqual(
    AI_LEVELS.map((level) => AI_LEVEL_PLAIN[level].name),
    ["Look and download", "Upload and suggest", "Approve and reject", "Run ALMDAM settings"],
  );
  assert.deepEqual(
    AI_LEVELS.map((level) => AI_LEVEL_TECH_NAME[level]),
    ["Read", "Contribute", "Review", "Admin"],
  );
  assert.deepEqual(
    PLAIN_LEVELS.map((level) => level.id),
    [...AI_LEVELS],
  );
  for (const level of AI_LEVELS) {
    assert.deepEqual(jargonIn(AI_LEVEL_PLAIN[level].name), [], level);
    assert.deepEqual(jargonIn(AI_LEVEL_PLAIN[level].says), [], level);
  }
});

test("limits and granted sets read in plain words, levels included cumulatively", () => {
  assert.equal(plainLimitLabel("none"), "No AI access");
  assert.equal(plainLimitLabel("read"), "Look and download");
  assert.equal(plainLimitLabel("contribute"), "Look and download, Upload and suggest");
  assert.equal(plainLimitLabel("review"), "Look and download, Upload and suggest, Approve and reject");
  assert.equal(plainLimitLabel("admin"), "Everything");
  assert.equal(plainLevelsLabel(["read", "contribute"]), "Look and download, Upload and suggest");
  assert.equal(plainLevelsLabel([]), "No AI access");
  assert.equal(plainLevelsLabel(["nonsense"]), "No AI access");
  for (const limit of AI_LEVEL_LIMITS) assert.ok(limitOptionLabel(limit).length > 0, limit);
  assert.equal(limitOptionLabel("read"), "Look and download (Read)");
  assert.equal(limitOptionLabel("contribute"), "Up to upload and suggest (Read + Contribute)");
  assert.match(limitOptionLabel("admin"), /^Everything/);
});

test("why a level can't be ticked follows the /connect order: not built, role, then admin limit", () => {
  const grantable = ["read", "contribute"] as const;
  assert.equal(levelChoiceNote("read", { grantable: [...grantable], ceiling: "review" }), null);
  assert.equal(levelChoiceNote("contribute", { grantable: [...grantable], ceiling: "review" }), null);
  assert.equal(levelChoiceNote("review", { grantable: [...grantable], ceiling: "review" }), "Limited by an admin");
  assert.equal(levelChoiceNote("admin", { grantable: [...grantable], ceiling: "review" }), "Not for your role");
  assert.equal(
    levelChoiceNote("admin", { grantable: [...grantable], ceiling: "admin", available: ["read", "contribute", "review"] }),
    "Not available yet",
  );
});

test("the page's own words have no jargon, are short, and the paused message is one line", () => {
  // Oct 29, 2026 (item 2): the page reads in ten seconds; the off notice is one short line.
  assert.equal(AI_APPS_PAUSED_MESSAGE, "AI apps are turned off right now. Your connections are kept, and you can still disconnect them.");
  assert.equal(AI_APPS_WHAT_IS_THIS, "Connect an AI app so it can find and pull files you can see.");
  for (const text of [AI_APPS_PAUSED_MESSAGE, AI_APPS_WHAT_IS_THIS]) assert.ok(text.length <= 100, text);
  for (const text of [AI_APPS_PAUSED_MESSAGE, AI_APPS_PAUSED_DISCONNECT_NOTE, AI_APPS_WHAT_IS_THIS, AI_APPS_CANNOT_CONNECT, ...AI_APPS_PROMISES]) {
    assert.deepEqual(jargonIn(text), [], text);
  }
  assert.ok(AI_APPS_PROMISES.some((line) => /only ever sees what you can see/.test(line)));
  assert.ok(AI_APPS_PROMISES.some((line) => /disconnect/i.test(line)));
});

test("jargonIn finds technical words but allows vendor labels in quotes, addresses, and file names", () => {
  assert.deepEqual(jargonIn("Paste the OAuth client ID and the access token."), ["oauth", "token", "client"]);
  assert.deepEqual(jargonIn("Add an MCP server."), ["mcp"]);
  assert.deepEqual(jargonIn("Open “Tools & MCP”, then edit ~/.cursor/mcp.json."), []);
  assert.deepEqual(jargonIn(`Paste ${ALMDAM_MCP_URL} into the box.`), []);
  assert.deepEqual(jargonIn("Pick the scopes for this endpoint and your PAT."), ["endpoint", "pat", "scope"]);
});

test("setup tabs: Cursor, Claude, ChatGPT, Other; two to four very short steps each", () => {
  assert.deepEqual(
    AI_SETUP_GUIDES.map((guide) => guide.app),
    ["Cursor", "Claude", "ChatGPT", "Other"],
  );
  for (const guide of AI_SETUP_GUIDES) {
    assert.ok(guide.steps.length >= 2 && guide.steps.length <= 4, `${guide.id}: ${guide.steps.length} steps`);
    for (const step of guide.steps) assert.ok(step.length <= 110, `${guide.id} step is short: ${step}`);
  }
});

test("setup tabs: ?app= or #ai-setup-<app> picks one", () => {
  const ids = AI_SETUP_GUIDES.map((guide) => guide.id);
  assert.deepEqual(ids, ["cursor", "claude", "chatgpt", "other"]);
  assert.equal(setupTabFrom(null, ids), "cursor");
  assert.equal(setupTabFrom("", ids), "cursor");
  assert.equal(setupTabFrom("Claude", ids), "claude");
  assert.equal(setupTabFrom("#ai-setup-chatgpt", ids), "chatgpt");
  assert.equal(setupTabFrom("ai-setup-other", ids), "other");
  // Old links to the Grok Bot guide land on Other app, which now covers it.
  assert.equal(setupTabFrom("#ai-setup-grok", ids), "other");
  assert.equal(setupTabFrom("nope", ids), "cursor");
  assert.equal(setupTabFrom("claude", []), null);
});

test("arrow keys move between tabs and wrap; Home and End jump; other keys do nothing", () => {
  assert.equal(nextTabIndex(0, "ArrowRight", 4), 1);
  assert.equal(nextTabIndex(3, "ArrowRight", 4), 0);
  assert.equal(nextTabIndex(0, "ArrowLeft", 4), 3);
  assert.equal(nextTabIndex(2, "Home", 4), 0);
  assert.equal(nextTabIndex(1, "End", 4), 3);
  assert.equal(nextTabIndex(1, "ArrowDown", 4), null);
  assert.equal(nextTabIndex(1, "Enter", 4), null);
  assert.equal(nextTabIndex(0, "ArrowRight", 0), null);
});

test("the address in the steps follows the page it is shown on", () => {
  const step = `Paste the ALMDAM address: ${ALMDAM_MCP_URL}.`;
  assert.equal(withAddress(step, ALMDAM_MCP_URL, "http://localhost:3000/api/mcp"), "Paste the ALMDAM address: http://localhost:3000/api/mcp.");
  assert.equal(withAddress(step, ALMDAM_MCP_URL, ALMDAM_MCP_URL), step);
  assert.equal(withAddress(step, ALMDAM_MCP_URL, ""), step);
});

test("Cursor's settings snippet is valid JSON with the address and no key", () => {
  const snippet = cursorConfigSnippet(ALMDAM_MCP_URL);
  assert.deepEqual(JSON.parse(snippet), { mcpServers: { almdam: { url: ALMDAM_MCP_URL } } });
  assert.ok(!/headers|Bearer|almdam_pat_/.test(snippet));
  assert.equal(AI_SETUP_GUIDES.find((guide) => guide.id === "cursor")?.snippet, snippet);
});

test("times read like a person says them", () => {
  const now = Date.parse("2026-10-28T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  assert.equal(timeAgo(null, now), "Never");
  assert.equal(timeAgo(undefined, now, "Not used yet"), "Not used yet");
  assert.equal(timeAgo("not a date", now), "Never");
  assert.equal(timeAgo(ago(20_000), now), "just now");
  assert.equal(timeAgo(ago(-5 * minute), now), "just now");
  assert.equal(timeAgo(ago(1 * minute), now), "1 minute ago");
  assert.equal(timeAgo(ago(5 * minute), now), "5 minutes ago");
  assert.equal(timeAgo(ago(3 * hour), now), "3 hours ago");
  assert.equal(timeAgo(ago(30 * hour), now), "yesterday");
  assert.equal(timeAgo(ago(2 * day), now), "2 days ago");
  assert.equal(timeAgo(ago(13 * day), now), "13 days ago");
  assert.equal(timeAgo(ago(15 * day), now), "2 weeks ago");
  assert.equal(timeAgo(ago(90 * day), now), "3 months ago");
  assert.equal(timeAgo(ago(400 * day), now), "over a year ago");
});

test("Disconnect asks first, in plain words, as a danger action", () => {
  const app = disconnectConfirm({ name: "Claude", kind: "oauth" });
  assert.equal(app.title, "Disconnect Claude?");
  assert.equal(app.confirmLabel, "Disconnect");
  assert.equal(app.tone, "danger");
  assert.match(app.body ?? "", /stops working with ALMDAM at once/);
  const key = disconnectConfirm({ name: "Weekly report", kind: "pat" });
  assert.match(key.body ?? "", /personal key stops working at once/);
  const admin = disconnectConfirm({ name: "Cursor", kind: "oauth", owner: "jane@autumnhc.net" });
  assert.match(admin.body ?? "", /belongs to jane@autumnhc\.net/);
  assert.equal(disconnectConfirm({ name: "  ", kind: "oauth" }).title, "Disconnect this app?");
  for (const request of [app, key, admin]) assert.deepEqual(jargonIn(`${request.title} ${request.body}`), []);
});

test("the setup tabs render as an accessible tablist with one open panel", () => {
  const html = renderToStaticMarkup(
    createElement(AiSetupGuides, { guides: AI_SETUP_GUIDES, address: "http://localhost:3000/api/mcp", initial: "claude" }),
  );
  assert.match(html, /role="tablist"/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 4);
  assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1);
  assert.match(html, /aria-selected="true"[^>]*aria-controls="ai-setup-claude"/);
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 4);
  assert.match(html, /<div id="ai-setup-claude" role="tabpanel"(?![^>]*hidden)[^>]*>/);
  assert.match(html, /<div id="ai-setup-cursor" role="tabpanel"[^>]*hidden/);
  // The steps show this page's own address; Cursor's settings and the Other app command have Copy buttons with a status.
  assert.ok(html.includes("http://localhost:3000/api/mcp"));
  assert.ok(!html.includes(ALMDAM_MCP_URL));
  assert.match(html, /Copy settings/);
  assert.match(html, /Copy command/);
  assert.match(html, /role="status"/);
  assert.match(html, /For apps that can(’|&#x27;|')t sign in \(Grok Bot, scripts\)/);
  // The address shows once, above the tabs, with Copy; the long parts of each tab are folded away.
  assert.match(html, /Copy address/);
  assert.equal((html.match(/<summary[^>]*>More info<\/summary>/g) ?? []).length, 4);
});
