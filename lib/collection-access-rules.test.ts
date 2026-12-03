import assert from "node:assert/strict";
import { test } from "node:test";
import { roleAccess, type Access } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";
import {
  NO_COLLECTION_RIGHTS,
  accessChangeWords,
  collectionGrantStamp,
  collectionListScope,
  collectionRights,
  facilityChangeRefusal,
  grantLevel,
  mayAddToSomeCollection,
  memberChangeRefusal,
  mergeCollectionGrants,
  reachesCollections,
  seesEveryCollection,
  storedVisibility,
  type CollectionAccessor,
  type CollectionGrant,
} from "./collection-access-rules";
import { callerMeetsRule, READ_TOOL_RULES, REVIEW_TOOL_RULES } from "./mcp-tool-rules";
import { toolWhoLine } from "./mcp-tool-places";

const OPEN = { id: "c-open", visibility: "everyone" };
const LIMITED = { id: "c-limited", visibility: "members" };

function who(role: AppRole, opts: { vc?: boolean; grants?: CollectionGrant[] } = {}): CollectionAccessor {
  const base: Access = roleAccess(role);
  const capabilities = new Set(base.capabilities);
  if (opts.vc === true) capabilities.add("collections");
  if (opts.vc === false) capabilities.delete("collections");
  return { role, capabilities: [...capabilities], collectionGrants: opts.grants ?? [] };
}

test("View Collections keeps its old reach on collections open to everyone", () => {
  // Approvers have it by default: open, download, add, links; never edit or manage.
  const approver = collectionRights(who("approver"), OPEN);
  assert.deepEqual(approver, { via: "general", see: true, download: true, addFiles: true, edit: false, share: true, manage: false });
  // A Viewer given View Collections: open, download, links; adding files needs Contributor and up, as before.
  const viewer = collectionRights(who("viewer", { vc: true }), OPEN);
  assert.equal(viewer.see, true);
  assert.equal(viewer.addFiles, false);
  assert.equal(viewer.share, true);
  // Without View Collections and without being added: nothing.
  assert.deepEqual(collectionRights(who("viewer"), OPEN), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(who("contributor"), OPEN), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(who("approver", { vc: false }), OPEN), NO_COLLECTION_RIGHTS);
});

test("a collection limited to its members is closed to View Collections alone", () => {
  assert.deepEqual(collectionRights(who("approver"), LIMITED), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(who("contributor", { vc: true }), LIMITED), NO_COLLECTION_RIGHTS);
  // Before the migration there is no visibility: it reads as open to everyone.
  assert.equal(collectionRights(who("approver"), { id: "x" }).see, true);
  assert.equal(storedVisibility(undefined), "everyone");
  assert.equal(storedVisibility("members"), "members");
  assert.equal(storedVisibility("bogus"), "everyone");
});

test("Viewer level: open and download only, with or without View Collections", () => {
  const grants = [{ collectionId: LIMITED.id, level: "viewer" as const }];
  for (const role of ["viewer", "contributor", "approver"] as const) {
    const rights = collectionRights(who(role, { vc: false, grants }), LIMITED);
    assert.deepEqual(rights, { via: "viewer", see: true, download: true, addFiles: false, edit: false, share: false, manage: false }, role);
  }
  // Viewer on an open collection plus View Collections keeps what View Collections gives there.
  const both = collectionRights(who("approver", { grants: [{ collectionId: OPEN.id, level: "viewer" }] }), OPEN);
  assert.equal(both.via, "general");
  assert.equal(both.addFiles, true);
  assert.equal(both.share, true);
  // A grant on one collection says nothing about another.
  assert.deepEqual(collectionRights(who("viewer", { grants }), { id: "c-other", visibility: "members" }), NO_COLLECTION_RIGHTS);
});

test("Full access: everything an admin does on that one collection, except admin-only parts", () => {
  const grants = [{ collectionId: LIMITED.id, level: "full" as const }];
  for (const role of ["viewer", "contributor", "approver"] as const) {
    const rights = collectionRights(who(role, { vc: false, grants }), LIMITED);
    assert.deepEqual(rights, { via: "full", see: true, download: true, addFiles: true, edit: true, share: true, manage: false }, role);
  }
});

test("admins with View Collections see and change every collection, archived ones included", () => {
  const admin = who("admin");
  assert.equal(seesEveryCollection(admin), true);
  for (const collection of [OPEN, LIMITED, { ...LIMITED, archived_at: "2026-10-01" }]) {
    assert.deepEqual(collectionRights(admin, collection), {
      via: "admin",
      see: true,
      download: true,
      addFiles: true,
      edit: true,
      share: true,
      manage: true,
    });
  }
  // An admin whose View Collections was taken away is like anyone else: only what they were added to.
  assert.equal(seesEveryCollection(who("admin", { vc: false })), false);
  assert.equal(collectionRights(who("admin", { vc: false }), OPEN).see, false);
});

test("archived collections are for admins only, even with Full access", () => {
  const archived = { ...LIMITED, archived_at: "2026-10-01" };
  assert.deepEqual(collectionRights(who("approver", { grants: [{ collectionId: LIMITED.id, level: "full" }] }), archived), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(who("approver"), { ...OPEN, archived_at: "2026-10-01" }), NO_COLLECTION_RIGHTS);
});

test("request deliveries follow View Collections only and are never changed here", () => {
  const delivery = { id: "c-delivery", visibility: "members", request_id: "req-1" };
  const rights = collectionRights(who("approver"), delivery);
  assert.equal(rights.see, true);
  assert.equal(rights.share, true);
  assert.equal(rights.addFiles, false);
  assert.equal(rights.edit, false);
  // A grant on a delivery does not count.
  assert.deepEqual(
    collectionRights(who("viewer", { grants: [{ collectionId: delivery.id, level: "full" }] }), delivery),
    NO_COLLECTION_RIGHTS,
  );
  assert.equal(collectionRights(who("admin"), delivery).manage, false);
});

test("Guests reach only the collections they were added to: clean files, downloads with Full access, never changes", () => {
  const viewer = who("guest", { grants: [{ collectionId: LIMITED.id, level: "viewer" }] });
  const full = who("guest", { grants: [{ collectionId: LIMITED.id, level: "full" }] });
  assert.equal(reachesCollections(who("guest")), false);
  assert.equal(reachesCollections(viewer), true);
  assert.equal(grantLevel(full, LIMITED.id), "full");
  assert.deepEqual(collectionRights(viewer, LIMITED), { via: "viewer", see: true, download: false, addFiles: false, edit: false, share: false, manage: false });
  assert.deepEqual(collectionRights(full, LIMITED), { via: "full", see: true, download: true, addFiles: false, edit: false, share: false, manage: false });
  // Nothing wider: other collections (open ones included), archived ones, and request deliveries stay shut.
  assert.deepEqual(collectionRights(full, OPEN), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(full, { ...LIMITED, archived_at: "2026-10-01" }), NO_COLLECTION_RIGHTS);
  assert.deepEqual(collectionRights(full, { ...LIMITED, request_id: "r" }), NO_COLLECTION_RIGHTS);
  assert.equal(mayAddToSomeCollection(full), false);
});

test("reaching Collections: View Collections, or being added to one", () => {
  assert.equal(reachesCollections(who("approver")), true);
  assert.equal(reachesCollections(who("viewer")), false);
  assert.equal(reachesCollections(who("viewer", { grants: [{ collectionId: "c", level: "viewer" }] })), true);
  assert.equal(mayAddToSomeCollection(who("viewer", { grants: [{ collectionId: "c", level: "viewer" }] })), false);
  assert.equal(mayAddToSomeCollection(who("viewer", { grants: [{ collectionId: "c", level: "full" }] })), true);
  assert.equal(mayAddToSomeCollection(who("contributor", { vc: true })), true);
  assert.equal(mayAddToSomeCollection(who("viewer", { vc: true })), false);
});

test("list scope: every collection for admins, else open ones with View Collections plus the ones added", () => {
  assert.deepEqual(collectionListScope(who("admin")), { all: true, everyone: true, ids: [] });
  assert.deepEqual(collectionListScope(who("approver")), { all: false, everyone: true, ids: [] });
  assert.deepEqual(collectionListScope(who("viewer", { grants: [{ collectionId: "a", level: "viewer" }] })), {
    all: false,
    everyone: false,
    ids: ["a"],
  });
  // A Guest lists only the collections they were added to.
  assert.deepEqual(collectionListScope(who("guest", { grants: [{ collectionId: "a", level: "viewer" }] })), {
    all: false,
    everyone: false,
    ids: ["a"],
  });
});

test("grants from a person and a facility merge, the stronger level winning", () => {
  assert.deepEqual(
    mergeCollectionGrants([
      { collection_id: "b", level: "viewer" },
      { collection_id: "a", level: "viewer" },
      { collection_id: "a", level: "full" },
      { collection_id: "b", level: "viewer" },
      { collection_id: "c", level: "none" },
      { collection_id: "d", level: "bogus" },
    ]),
    [
      { collectionId: "a", level: "full" },
      { collectionId: "b", level: "viewer" },
    ],
  );
  assert.equal(collectionGrantStamp([]), "");
  assert.equal(
    collectionGrantStamp([
      { collectionId: "b", level: "viewer" },
      { collectionId: "a", level: "full" },
    ]),
    "a:f,b:v",
  );
});

test("who can be added: active people, Guests included; never a request delivery", () => {
  const collection = { request_id: null };
  assert.equal(memberChangeRefusal({ target: { role: "viewer", active: true }, level: "full", collection }), null);
  assert.equal(memberChangeRefusal({ target: { role: "guest", active: true }, level: "viewer", collection }), null);
  assert.equal(memberChangeRefusal({ target: { role: "guest", active: true }, level: "full", collection }), null);
  assert.match(memberChangeRefusal({ target: { role: "viewer", active: false }, level: "viewer", collection }) ?? "", /deactivated/);
  assert.match(memberChangeRefusal({ target: null, level: "viewer", collection }) ?? "", /not found/);
  // Removing works for anyone, deactivated included.
  assert.equal(memberChangeRefusal({ target: { role: "viewer", active: false }, level: "none", collection }), null);
  assert.match(memberChangeRefusal({ target: { role: "viewer", active: true }, level: "viewer", collection: { request_id: "r" } }) ?? "", /request/);
  assert.match(memberChangeRefusal({ target: { role: "viewer", active: true }, level: "viewer", collection: null }) ?? "", /collection was not found/);
  assert.equal(facilityChangeRefusal({ facility: { id: "f" }, collection }), null);
  assert.match(facilityChangeRefusal({ facility: null, collection }) ?? "", /facility/);
});

test("changes in plain words for Activity and the panel", () => {
  assert.equal(
    accessChangeWords({ kind: "visibility", from: "everyone", to: "members" }),
    "Who can see this: Everyone with View Collections → Only people added to it",
  );
  assert.equal(accessChangeWords({ kind: "person", subject: "Dana", from: "none", to: "full" }), "Added Dana (Full access)");
  assert.equal(accessChangeWords({ kind: "person", subject: "Dana", from: "full", to: "viewer" }), "Dana: Full access → Viewer");
  assert.equal(accessChangeWords({ kind: "person", subject: "Dana", from: "viewer", to: "none" }), "Removed Dana");
  assert.equal(accessChangeWords({ kind: "facility", subject: "everyone at Riverside", from: "none", to: "viewer" }), "Added everyone at Riverside (Viewer)");
});

test("AI collection tools open to people added to a collection, and say so", () => {
  const added = { role: "viewer" as const, capabilities: roleAccess("viewer").capabilities, collectionGrants: [{ collectionId: "c", level: "viewer" as const }] };
  assert.equal(callerMeetsRule(READ_TOOL_RULES.list_collections, added), true);
  assert.equal(callerMeetsRule(READ_TOOL_RULES.get_collection, added), true);
  assert.equal(callerMeetsRule(REVIEW_TOOL_RULES.list_share_links, { ...added, role: "approver", capabilities: [] }), true);
  // Without a grant and without View Collections, still refused.
  assert.equal(callerMeetsRule(READ_TOOL_RULES.list_collections, { role: "viewer", capabilities: roleAccess("viewer").capabilities }), false);
  // Guests never.
  assert.equal(callerMeetsRule(READ_TOOL_RULES.list_collections, { ...added, role: "guest", capabilities: [] }), false);
  // Other capabilities are unchanged by collection grants.
  assert.equal(callerMeetsRule(REVIEW_TOOL_RULES.list_review_queue, { ...added, role: "viewer" }), false);
  assert.match(toolWhoLine(READ_TOOL_RULES.list_collections), /or who were added to a collection/);
  assert.doesNotMatch(toolWhoLine(REVIEW_TOOL_RULES.list_review_queue), /added to a collection/);
});
