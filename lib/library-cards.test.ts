import assert from "node:assert/strict";
import { test } from "node:test";
import { brandingCardForClient, collectionCardForClient } from "./library-cards";
import type { MediaDelivery } from "./media-server";

const media = {} as MediaDelivery;

test("a facility Branding card opens the facility's brand page at its layout", () => {
  const card = brandingCardForClient(
    "viewer",
    { id: "ca-1", kit_id: "kit-ruxton", kit_name: "Facility · Ruxton", layout: "Horizontal", versions: 8, cover: null },
    media,
  );
  assert.equal(card.href, "/branding/brand/kit-ruxton?layout=horizontal");
  assert.equal(card.title, "Ruxton · Horizontal");
});

test("a Corporate Branding card opens the Corporate brand page at its layout", () => {
  const card = brandingCardForClient(
    "viewer",
    { id: "ca-2", kit_id: "kit-corp", kit_name: "Corporate · Secondary Stacked", layout: "Secondary Stacked", versions: 3, cover: null },
    media,
  );
  assert.equal(card.href, "/branding/brand/corporate?layout=secondary-stacked");
});

test("a collection card opens the collection", () => {
  const card = collectionCardForClient(
    "approver",
    { id: "coll-1", name: "Ruxton Open House", asset_count: 4, cover: null } as unknown as Parameters<typeof collectionCardForClient>[1],
    media,
  );
  assert.equal(card.href, "/collections/coll-1");
});
