import assert from "node:assert/strict";
import test from "node:test";
import { AI_SETUP_GUIDES, ALMDAM_MCP_URL, HELP_SECTIONS } from "./help-content";
import { GUIDE_TOPICS, guideMarkdown, guideUri } from "./mcp-guide";
import { ADMIN_TOOL_NAMES } from "./mcp-tool-rules";
import { cursorConfigSnippet, jargonIn } from "./ai-apps-page-rules";

test("every help section is a guide topic, plus the overview", () => {
  const ids = GUIDE_TOPICS.map((topic) => topic.id);
  assert.equal(ids[0], "overview");
  for (const section of HELP_SECTIONS) assert.ok(ids.includes(section.id), section.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(guideUri("library"), "almdam://guide/library");
});

test("guide pages render from help content", () => {
  for (const topic of GUIDE_TOPICS) {
    const text = guideMarkdown(topic.id);
    assert.ok(text && text.length > 40, topic.id);
  }
  assert.match(guideMarkdown("overview") ?? "", /never\s+sent to an AI app/);
  assert.match(guideMarkdown("integrations") ?? "", /## AI apps/);
  assert.equal(guideMarkdown("nope"), null);
});

test("the AI uploads guide explains the upload flow with the real thresholds", () => {
  const ids = GUIDE_TOPICS.map((topic) => topic.id);
  assert.equal(ids[1], "ai-uploads");
  const text = guideMarkdown("ai-uploads") ?? "";
  for (const piece of [
    "start_upload",
    "finish_upload",
    "get_upload_status",
    "on_duplicate",
    "upload_anyway",
    "add_version",
    "confirm_token",
    "10 MB",
    "100 MB",
    "100 GB",
    "48 hours",
    "import_from_dropbox",
    "Pending",
  ]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.match(guideMarkdown("overview") ?? "", /Every level has tools today \(Read, Contribute, Review, and Admin\)/);
  assert.match(guideMarkdown("overview") ?? "", /almdam:\/\/guide\/ai-admin/);
});

test("the AI review guide explains the queue, the confirm step, and what is never allowed", () => {
  const ids = GUIDE_TOPICS.map((topic) => topic.id);
  assert.equal(ids[2], "ai-review");
  const text = guideMarkdown("ai-review") ?? "";
  for (const piece of [
    "list_review_queue",
    "get_review_item",
    "approve_assets",
    "restrict_assets",
    "reject_assets",
    "lift_restriction",
    "keep_rejected_file",
    "set_privacy_check",
    "clear_phi_flag",
    "phi_checked",
    "set_expiry",
    "create_upload_link",
    "create_request_link",
    "create_share_link",
    "revoke_share_link",
    "link_release",
    "unlink_release",
    "needs_confirmation",
    "confirm_token",
    "5 minutes",
    "30 days",
    "more than 1 file",
    "more than 10 files",
    "Never allowed",
    "on your own",
  ]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.match(guideMarkdown("overview") ?? "", /almdam:\/\/guide\/ai-review/);
});

test("the AI admin guide lists every admin tool, the confirm step, and what is never allowed", () => {
  const ids = GUIDE_TOPICS.map((topic) => topic.id);
  assert.equal(ids[3], "ai-admin");
  const text = guideMarkdown("ai-admin") ?? "";
  for (const tool of ADMIN_TOOL_NAMES) assert.ok(text.includes(`**${tool}**`), tool);
  for (const piece of [
    "needs_confirmation",
    "confirm_token",
    "5 minutes",
    "even for one",
    "last active admin",
    "including this one",
    "only whether each one is set",
    "cannot be undone",
    "## Never allowed",
  ]) {
    assert.ok(text.includes(piece), piece);
  }
  assert.match(guideMarkdown("ai-review") ?? "", /almdam:\/\/guide\/ai-admin/);
});

test("setup guides: Help, Account → AI apps, and almdam://guide/ai-setup come from the same entries", () => {
  const ids = GUIDE_TOPICS.map((topic) => topic.id);
  assert.ok(ids.includes("ai-setup"));
  const text = guideMarkdown("ai-setup") ?? "";
  assert.deepEqual(
    AI_SETUP_GUIDES.map((guide) => guide.id),
    ["cursor", "claude", "chatgpt", "other"],
  );
  for (const guide of AI_SETUP_GUIDES) {
    assert.ok(text.includes(`## ${guide.app}`), guide.id);
    assert.ok(guide.steps.length >= 2 && guide.steps.length <= 4, `${guide.id} has two to four numbered steps`);
    guide.steps.forEach((step, index) => assert.ok(text.includes(`${index + 1}. ${step}`), `${guide.id} step ${index + 1}`));
    for (const step of guide.revoke) assert.ok(text.includes(step), `${guide.id} revoke`);
    assert.ok(text.includes(guide.levels), `${guide.id} levels`);
    assert.ok(guide.revoke.some((step) => /Disconnect/.test(step)), `${guide.id} says how to disconnect in ALMDAM`);
    // The address is said once, at the top of the guide (and above the tabs on the pages).
    if (guide.snippet) assert.ok(text.includes(guide.snippet), `${guide.id} snippet`);
    if (guide.technical) {
      assert.ok(text.includes(`### ${guide.technical.title}`), `${guide.id} technical title`);
      for (const step of guide.technical.steps) assert.ok(text.includes(step), `${guide.id} technical step`);
      if (guide.technical.snippet) assert.ok(text.includes(guide.technical.snippet), `${guide.id} technical snippet`);
    }
    // Plain words: the main text uses no jargon except a vendor's own labels in “quotes”.
    for (const piece of [guide.how, ...guide.steps, guide.levels, ...guide.revoke, guide.note]) {
      assert.deepEqual(jargonIn(piece), [], `${guide.id}: ${piece}`);
    }
  }
  assert.equal(ALMDAM_MCP_URL, "https://assets.autumnlakemarketing.com/api/mcp");
  assert.ok(text.indexOf(ALMDAM_MCP_URL) < text.indexOf("## Cursor"), "the address comes before the steps");
  const cursor = AI_SETUP_GUIDES.find((guide) => guide.id === "cursor");
  assert.equal(cursor?.snippet, cursorConfigSnippet(ALMDAM_MCP_URL), "Cursor gets its settings file entry");
  // Apps that cannot sign in (Grok Bot, scripts) use a personal key header, folded under the Other app tab.
  const other = AI_SETUP_GUIDES.find((guide) => guide.id === "other");
  assert.ok(other?.technical?.steps.some((step) => step.includes("Authorization: Bearer almdam_pat_")), "a personal key header for apps that can't sign in");
  assert.ok(other?.technical?.title.includes("Grok Bot"), "Grok Bot is named under Other app");
  assert.ok(!/almdam_pat_[A-Za-z0-9]{8,}/.test(text), "no real-looking key in the guide");
  assert.match(text, /“Look and download” is Read/);
});
