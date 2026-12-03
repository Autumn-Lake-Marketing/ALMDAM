/**
 * Library search polish (Oct 26, 2026, items 1–3), called directly: GET /api/library/facets and
 * GET /api/search/suggest on a database built from every migration (lib/test-support/pg-harness.ts).
 * Faked: only sign-in plumbing and Next's request helpers (lib/test-support/route-harness.ts).
 *
 *   1  A picked creator keeps its display name: the filter counts answer carries the names of the
 *      picked Creator keys even when the words match none of that person's files, so the chip and
 *      checkbox never fall back to the key (an email).
 *   2  Focusing the empty bar asks for suggestions with no words: the answer is the person's own
 *      recent searches (at most three), never anyone else's.
 *   3  Recent searches leave out one- and two-letter searches, gibberish, half-typed words,
 *      duplicates, and searches that found nothing; at most two of the three suggestions are
 *      recent searches while real matches (file names, tags, creators) remain; creators are a
 *      labelled source, by display name, never by email.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedTags, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

type Handler = (request: Request) => Promise<Response>;
type Item = { text: string; kind: string };

describe("Library search polish: creator names, refocus, recent searches", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let facets: { GET: Handler };
  let suggestRoute: { GET: Handler };
  let clearCaches: () => void;
  const people = {} as Record<"ari" | "ann" | "viewer" | "other", SeedUser>;

  async function searched(user: SeedUser, query: string, minutesAgo: number, results = 3) {
    await admin.query(
      `insert into asset_library.search_events (user_id, user_email, query, filters, query_string, result_count, occurred_at)
       values ($1, $2, $3, '{}'::jsonb, $4, $5, now() - make_interval(mins => $6))`,
      [user.id, user.email, query, `q=${encodeURIComponent(query)}`, results, minutesAgo],
    );
  }

  async function suggest(user: SeedUser, q: string): Promise<Item[]> {
    harness.signInAs(user);
    const res = await suggestRoute.GET(jsonRequest(`/api/search/suggest?q=${encodeURIComponent(q)}`, "GET"));
    assert.equal(res.status, 200);
    return ((await res.json()) as { items: Item[] }).items;
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_search_polish");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    people.ari = await seedUser(admin, "ari.polish@autumnlakemarketing.com", "approver");
    people.ann = await seedUser(admin, "ann.polish@autumnhc.net", "contributor");
    people.viewer = await seedUser(admin, "viewer.polish@autumnhc.net", "viewer");
    people.other = await seedUser(admin, "other.polish@autumnhc.net", "viewer");
    await admin.query(`update asset_library.app_users set display_name = 'Ari Winters' where id = $1`, [people.ari.id]);
    await admin.query(`update asset_library.app_users set display_name = 'Ann Lee' where id = $1`, [people.ann.id]);
    for (const user of Object.values(people)) {
      await admin.query(`update asset_library.app_users set display_name = coalesce(display_name, 'Someone') where id = $1`, [user.id]);
    }

    await seedAsset(admin, { filename: "spring-flyer.jpg", uploadedBy: `Ari Winters <${people.ari.email}>` });
    const garden = await seedAsset(admin, { filename: "garden-beds.jpg", uploadedBy: `Ann Lee <${people.ann.email}>` });
    await seedTags(admin, garden, ["garden beds"]);
    await seedAsset(admin, { filename: "gardenia-close-up.jpg", uploadedBy: `Ann Lee <${people.ann.email}>` });

    // The viewer's history, oldest first.
    await searched(people.viewer, "garden party", 300);
    await searched(people.viewer, "Garden Party", 290); // the same search again
    await searched(people.viewer, "garden tour", 280);
    await searched(people.viewer, "garden club", 270);
    await searched(people.viewer, "tv", 260); // two letters
    await searched(people.viewer, "asdfgh", 250); // mashed keys
    await searched(people.viewer, "zebra crossing", 240, 0); // found nothing
    await searched(people.viewer, "lobb", 230); // half of "lobby"
    await searched(people.viewer, "lobby", 220);
    // Someone else's search never comes back to the viewer.
    await searched(people.other, "other person's private words", 10);

    harness = installRouteHarness(db.appUrl);
    facets = load<{ GET: Handler }>("app/api/library/facets/route.ts");
    suggestRoute = load<{ GET: Handler }>("app/api/search/suggest/route.ts");
    const suggestLib = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => suggestLib.clearSuggestCache();
  });

  after(async () => {
    harness?.dropAfter();
    if (admin) await admin.end();
    try {
      const { db: appDb } = load<{ db: () => Pool }>("lib/db.ts");
      await appDb().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
  });

  test("1: a picked creator's display name comes back even when the words match none of their files", async () => {
    harness.signInAs(people.viewer);
    const key = people.ari.email;
    const res = await facets.GET(jsonRequest(`/api/library/facets?q=garden&creator=${encodeURIComponent(key)}`, "GET"));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { creator: { key: string; name: string }[]; creatorNames: Record<string, string> };
    assert.equal(body.creator.some((row) => row.key === key), false, "no file of Ari's matches “garden”");
    assert.deepEqual(body.creatorNames, { [key]: "Ari Winters" });
    assert.ok(body.creator.every((row) => !row.name.includes("@")), "creator rows show names, never emails");
  });

  test("2: the empty bar gets the person's own recent searches, at most three, never anyone else's", async () => {
    clearCaches();
    const items = await suggest(people.viewer, "");
    assert.ok(items.length > 0 && items.length <= 3);
    assert.ok(items.every((item) => item.kind === "recent"));
    assert.deepEqual(
      items.map((item) => item.text),
      ["lobby", "garden club", "garden tour"],
      "newest first; the junk, the half-typed “lobb”, and the search that found nothing are gone",
    );
    assert.deepEqual(await suggest(people.ann, ""), [], "someone with no searches gets nothing");
    assert.ok(!(await suggest(people.viewer, "")).some((item) => item.text.includes("other person")));
  });

  test("3: at most two recent searches, balanced with real matches; duplicates merged", async () => {
    clearCaches();
    const items = await suggest(people.viewer, "gar");
    assert.equal(items.length, 3);
    const recents = items.filter((item) => item.kind === "recent");
    assert.equal(recents.length, 2, `two recent searches, then a real match: ${JSON.stringify(items)}`);
    assert.ok(items.some((item) => item.kind !== "recent"), "a file name, tag, or creator fills the third place");
    const texts = items.map((item) => item.text.toLowerCase());
    assert.equal(new Set(texts).size, texts.length, "no duplicates");
    assert.ok(!(await suggest(people.viewer, "asd")).some((item) => item.text === "asdfgh"), "gibberish is never suggested");
    assert.ok(!(await suggest(people.viewer, "zeb")).some((item) => item.text === "zebra crossing"), "a search that found nothing is never suggested again");
  });

  test("3: creators are suggested by display name, labelled, never by email", async () => {
    clearCaches();
    const items = await suggest(people.other, "ari");
    const ari = items.find((item) => item.text === "Ari Winters");
    assert.ok(ari, JSON.stringify(items));
    assert.equal(ari.kind, "creator");
    for (const q of ["ari.polish", "autumnlake", "@"]) {
      assert.ok((await suggest(people.other, q)).every((item) => !item.text.includes("@")), q);
    }
  });
});
