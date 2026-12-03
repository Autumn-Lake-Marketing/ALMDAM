/**
 * Redesign mix (Nov 9, 2026): the header's Work menu and the Admin / Settings shortcut row only
 * list pages the person can already open, with each page's own rule and feature switch.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { roleDefaults, type Access, type Capability } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from "./feature-flags";
import { hasWorkItems, staffWorkNav, workMenuActive, workMenuBadge, workMenuGroups, workShortcuts } from "./work-menu-rules";

const ROOT = join(__dirname, "..");
const source = (file: string) => readFileSync(join(ROOT, file), "utf8");

function person(role: AppRole, change: { add?: Capability[]; remove?: Capability[] } = {}): Access {
  const caps = new Set<Capability>(roleDefaults(role));
  for (const cap of change.add ?? []) caps.add(cap);
  for (const cap of change.remove ?? []) caps.delete(cap);
  return { role, capabilities: [...caps] };
}

const flags = (off: Partial<FeatureFlags> = {}): FeatureFlags => ({ ...DEFAULT_FEATURE_FLAGS, ...off });
const counts = { review: 7, requests: 3 };
const hrefs = (access: Access, f = flags()) => workMenuGroups(access, f, counts).flatMap((g) => g.links.map((l) => l.href));

test("guests, viewers, and contributors with no work pages get their own requests and Help instead", () => {
  assert.deepEqual(hrefs(person("guest")), ["/requests/mine"], "guests cannot open Help");
  for (const role of ["viewer", "contributor"] as AppRole[]) {
    const groups = workMenuGroups(person(role), flags(), counts);
    assert.deepEqual(groups.map((g) => [g.id, g.links.map((l) => l.label)]), [["yours", ["My requests", "Help"]]], role);
    assert.equal(hasWorkItems(groups), false, role);
    assert.equal(workMenuBadge(groups), 0, role);
  }
  // Requests off: only Help; a guest is left with nothing, so there is no Work button at all.
  assert.deepEqual(hrefs(person("viewer"), flags({ asset_requests_enabled: false })), ["/help"]);
  assert.deepEqual(workMenuGroups(person("guest"), flags({ asset_requests_enabled: false }), counts), []);
  // Anyone with a real work page gets no personal group.
  assert.equal(hrefs(person("approver")).includes("/requests/mine"), false);
});

test("approvers get the queues and upload links; admins get every group in Bento's order", () => {
  assert.deepEqual(hrefs(person("approver")), ["/review", "/requests", "/releases", "/admin/links"]);
  const groups = workMenuGroups(person("admin"), flags(), counts);
  assert.deepEqual(
    groups.map((g) => [g.label, g.links.map((l) => l.label)]),
    [
      ["Queues", ["Review", "Requests", "Releases"]],
      ["Insights", ["Activity", "Analytics", "Embeds"]],
      ["Admin", ["Admin", "People & access", "Facilities", "Upload links", "Settings"]],
    ],
  );
});

test("capabilities, not roles, decide the queues", () => {
  // A Viewer given See Requests gets Requests; the Review queue cannot be given below Approver.
  assert.deepEqual(hrefs(person("viewer", { add: ["requests"] })), ["/requests"]);
  // An Approver with the queues taken away keeps Releases and Upload links only.
  assert.deepEqual(hrefs(person("approver", { remove: ["review_queue", "requests"] })), ["/releases", "/admin/links"]);
});

test("feature switches hide links the same way the nav and Admin tiles do", () => {
  const off = flags({
    asset_requests_enabled: false,
    photo_releases_enabled: false,
    activity_log_enabled: false,
    analytics_enabled: false,
    embed_links_enabled: false,
    public_upload_links_enabled: false,
    core_assets_enabled: false,
  });
  assert.deepEqual(hrefs(person("admin"), off), ["/review", "/admin", "/admin/access", "/settings"]);
  // A group with nothing left is dropped.
  assert.deepEqual(
    workMenuGroups(person("admin"), off, counts).map((g) => g.id),
    ["queues", "admin"],
  );
});

test("counts: Review and Requests carry their numbers, the button shows the total", () => {
  const groups = workMenuGroups(person("admin"), flags(), counts);
  const review = groups[0].links.find((l) => l.href === "/review");
  assert.equal(review?.badge, 7);
  assert.equal(review?.badgeLabel, "awaiting review");
  assert.equal(workMenuBadge(groups), 10);
  // Someone without Requests does not count its queue.
  assert.equal(workMenuBadge(workMenuGroups(person("approver", { remove: ["requests"] }), flags(), counts)), 7);
  // Nothing waiting: no numbers at all.
  const quiet = workMenuGroups(person("admin"), flags(), { review: 0, requests: 0 });
  assert.equal(quiet.flatMap((g) => g.links).some((l) => "badge" in l), false);
});

test("shortcuts: the common work pages, in order, without the page you are on", () => {
  const groups = workMenuGroups(person("admin"), flags(), counts);
  assert.deepEqual(
    workShortcuts(groups).map((l) => l.label),
    ["Review", "Requests", "People & access", "Facilities", "Upload links", "Activity", "Settings"],
  );
  assert.equal(
    workShortcuts(groups, "/settings").some((l) => l.href === "/settings"),
    false,
  );
  assert.deepEqual(
    workShortcuts(workMenuGroups(person("approver"), flags(), counts)).map((l) => l.href),
    ["/review", "/requests", "/admin/links"],
  );
});

test("the Work button lights up on its own pages", () => {
  const groups = workMenuGroups(person("admin"), flags(), counts);
  assert.equal(workMenuActive("/analytics", groups), true);
  assert.equal(workMenuActive("/admin/access/abc", groups), true);
  assert.equal(workMenuActive("/collections", groups), false);
  assert.equal(workMenuActive("/admin", groups), true, "the Admin hub is in Work since Nov 10, 2026");
});

test("Review, Requests, Releases, and Admin are reached from Work, with the counts, and every one stays gated", () => {
  const groups = workMenuGroups(person("admin"), flags(), { review: 16, requests: 2 });
  const links = groups.flatMap((g) => g.links);
  for (const href of ["/review", "/requests", "/releases", "/admin"]) assert.ok(links.some((l) => l.href === href), href);
  assert.equal(links.find((l) => l.href === "/review")?.badge, 16);
  assert.equal(links.find((l) => l.href === "/requests")?.badge, 2);
  assert.equal(workMenuBadge(groups), 18);
  // Admin only for admins; an approver keeps Review, Requests, Releases.
  assert.equal(hrefs(person("approver")).includes("/admin"), false);
});

test("the tab row starts Library, Branding, Collections; the Work menu is for admins; Admin and Settings show the shortcuts", () => {
  const layout = source("app/(staff)/layout.tsx");
  const nav = layout.slice(layout.indexOf("const NAV"), layout.indexOf("];", layout.indexOf("const NAV")));
  assert.deepEqual([...nav.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]), ["/", "/branding", "/collections", "/upload"]);
  // The nav tests walk `items` (tabs) and `groups` (Work); the Work menu never takes `items`.
  assert.match(layout, /<StaffNav items=\{tabs\}/);
  assert.match(layout, /work\.groups\.length > 0 \? <WorkMenu groups=\{work\.groups\} \/> : null/);
  assert.match(layout, /staffWorkNav\(user, flags, \{ review: reviewBadge, requests: requestBadge \}\)/);
  assert.match(layout, /\.\.\.work\.tabs\.map/);
  assert.match(source("app/(staff)/admin/page.tsx"), /<WorkShortcuts/);
  assert.match(source("app/(staff)/settings/layout.tsx"), /<WorkShortcuts/);
});

test("Work button is admin only; everyone else gets the same links as tabs, with counts", () => {
  // Admins: the Work menu, no extra tabs.
  const adminNav = staffWorkNav(person("admin"), flags(), counts);
  assert.deepEqual(adminNav.tabs, []);
  assert.deepEqual(adminNav.groups, workMenuGroups(person("admin"), flags(), counts));
  // Everyone else: no Work button, and exactly the links Work would have held, in its order.
  for (const role of ["guest", "viewer", "contributor", "approver"] as AppRole[]) {
    const nav = staffWorkNav(person(role), flags(), counts);
    assert.deepEqual(nav.groups, [], `${role} has no Work button`);
    assert.deepEqual(nav.tabs.map((l) => l.href), hrefs(person(role)), role);
  }
  // Approvers: Review and Requests carry their counts on the tabs.
  const approver = staffWorkNav(person("approver"), flags(), counts).tabs;
  assert.deepEqual(approver.map((l) => [l.href, l.badge ?? 0]), [["/review", 7], ["/requests", 3], ["/releases", 0], ["/admin/links", 0]]);
  // Viewers and contributors keep My requests and Help; a Viewer granted See Requests gets Requests.
  assert.deepEqual(staffWorkNav(person("viewer"), flags(), counts).tabs.map((l) => l.label), ["My requests", "Help"]);
  assert.deepEqual(staffWorkNav(person("viewer", { add: ["requests"] }), flags(), counts).tabs.map((l) => l.href), ["/requests"]);
  // An Approver given nothing extra never gets an admin-only page as a tab.
  for (const href of ["/admin", "/admin/access", "/settings", "/activity"]) {
    assert.equal(approver.some((l) => l.href === href), false, href);
  }
  // A guest with requests off has no work links at all: no tab, no button.
  assert.deepEqual(staffWorkNav(person("guest"), flags({ asset_requests_enabled: false }), counts), { tabs: [], groups: [] });
});

test("the tab row lights the longest match, so /requests/mine is not also Requests", () => {
  const nav = source("app/components/ui/StaffNav.tsx");
  assert.match(nav, /function currentTab/);
  assert.match(nav, /const active = item\.href === current;/);
});

test("the client Work menu never imports the server-side rules (feature flags reach the database)", () => {
  const menu = source("app/components/ui/WorkMenu.tsx");
  assert.match(menu, /^"use client";/);
  assert.doesNotMatch(menu, /from "[^"]*(?:work-menu-rules|feature-flags|\/db)"/);
  const shared = source("lib/work-menu-shared.ts");
  assert.doesNotMatch(shared, /^import (?!type )/m, "only type imports in the shared module");
});
