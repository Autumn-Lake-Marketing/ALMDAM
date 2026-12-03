/**
 * The header's Work menu and the "common work" shortcuts on Admin and Settings (redesign mix,
 * Nov 9, 2026; Bento's Work mega-menu in Atrium colours). Pure: no database, no React.
 *
 * Every link is a page the person can already open, with the same rule the page itself checks
 * (`requireRole` / `requireCapability`) and the same feature switches that hide its nav item or
 * Admin tile (`staffNavHrefEnabled`, Core for Facility details). Nothing here grants anything: a
 * link someone could not open is left out, and the page still runs its own check on every request.
 */

import { hasRole } from "./auth-rules";
import { can, type Access } from "./access-grant-rules";
import { coreAssetsEnabled, staffNavHrefEnabled, type FeatureFlags } from "./feature-flags";

import type { WorkGroup, WorkGroupId, WorkLink } from "./work-menu-shared";

export type { WorkGroup, WorkGroupId, WorkIcon, WorkLink } from "./work-menu-shared";
export { hasWorkItems, workMenuActive, workMenuBadge } from "./work-menu-shared";

export type WorkCounts = { review: number; requests: number };

type Rule = WorkLink & { group: WorkGroupId; allowed: (access: Access, flags: FeatureFlags) => boolean };

const admin = (access: Access) => hasRole(access.role, "admin");

/**
 * The menu, in Bento's order. `allowed` mirrors each page's own check:
 *   /review           requireCapability("review_queue")
 *   /requests         requireCapability("requests"), asset requests on
 *   /releases         requireRole("approver"), photo releases on
 *   /activity         requireRole("admin"), activity log on
 *   /analytics        requireRole("admin"), analytics on
 *   /embeds           requireRole("admin"), embed links on
 *   /admin            requireRole("admin") (the Admin hub; its tab moved into Work, Nov 10, 2026)
 *   /admin/access     requireRole("admin")
 *   /admin/facilities requireRole("admin"); its Admin tile shows only while Branding is on
 *   /admin/links      requireRole("approver"), outside upload links on
 *   /settings         requireRole("admin")
 */
const RULES: Rule[] = [
  { group: "queues", href: "/review", label: "Review", icon: "review", badgeLabel: "awaiting review", allowed: (a) => can(a, "review_queue") },
  { group: "queues", href: "/requests", label: "Requests", icon: "requests", badgeLabel: "new", allowed: (a) => can(a, "requests") },
  { group: "queues", href: "/releases", label: "Releases", icon: "releases", allowed: (a) => hasRole(a.role, "approver") },
  { group: "insights", href: "/activity", label: "Activity", icon: "activity", allowed: admin },
  { group: "insights", href: "/analytics", label: "Analytics", icon: "analytics", allowed: admin },
  { group: "insights", href: "/embeds", label: "Embeds", icon: "embeds", allowed: admin },
  { group: "admin", href: "/admin", label: "Admin", icon: "admin", allowed: admin },
  { group: "admin", href: "/admin/access", label: "People & access", icon: "people", allowed: admin },
  { group: "admin", href: "/admin/facilities", label: "Facilities", icon: "facilities", allowed: (a, f) => admin(a) && coreAssetsEnabled(f) },
  { group: "admin", href: "/admin/links", label: "Upload links", icon: "links", allowed: (a) => hasRole(a.role, "approver") },
  { group: "admin", href: "/settings", label: "Settings", icon: "settings", allowed: admin },
];

const GROUP_LABELS: Record<WorkGroupId, string> = { queues: "Queues", insights: "Insights", admin: "Admin", yours: "Yours" };

/**
 * For someone with no queue, insight, or admin page (most Viewers and Contributors), Work still has
 * a sensible state: their own requests and Help, each only when they can open it
 * (/requests/mine: requireRole("guest") with asset requests on; /help: requireRole("viewer")).
 */
const YOURS: Rule[] = [
  { group: "yours", href: "/requests/mine", label: "My requests", icon: "mine", allowed: () => true },
  { group: "yours", href: "/help", label: "Help", icon: "help", allowed: (a) => hasRole(a.role, "viewer") },
];

/** The Work menu for this person: only groups with at least one link they can open. */
export function workMenuGroups(access: Access, flags: FeatureFlags, counts: WorkCounts): WorkGroup[] {
  const groups: WorkGroup[] = [];
  for (const id of ["queues", "insights", "admin"] as const) {
    const links = RULES.filter((rule) => rule.group === id && rule.allowed(access, flags) && staffNavHrefEnabled(rule.href, flags)).map(
      ({ href, label, icon, badgeLabel }): WorkLink => {
        const badge = href === "/review" ? counts.review : href === "/requests" ? counts.requests : 0;
        return badge > 0 ? { href, label, icon, badge, badgeLabel } : { href, label, icon };
      },
    );
    if (links.length > 0) groups.push({ id, label: GROUP_LABELS[id], links });
  }
  if (groups.length > 0) return groups;
  const yours = YOURS.filter((rule) => rule.allowed(access, flags) && staffNavHrefEnabled(rule.href, flags)).map(
    ({ href, label, icon }): WorkLink => ({ href, label, icon }),
  );
  return yours.length > 0 ? [{ id: "yours", label: GROUP_LABELS.yours, links: yours }] : [];
}

/**
 * Who gets the Work button (the owner, Nov 10, 2026): admins only. Everyone else gets the very same links
 * (the queues they can open, Upload links, or My requests and Help) as plain tabs after Collections,
 * with the Review and Requests counts on the tabs. Nobody gains or loses a page: the links are
 * `workMenuGroups`' either way, and every page still runs its own check.
 */
export function staffWorkNav(access: Access, flags: FeatureFlags, counts: WorkCounts): { tabs: WorkLink[]; groups: WorkGroup[] } {
  const groups = workMenuGroups(access, flags, counts);
  if (admin(access)) return { tabs: [], groups };
  return { tabs: groups.flatMap((group) => group.links), groups: [] };
}

/**
 * The most used work pages, for the row of shortcuts on Admin and Settings (the owner: "be in the overall
 * admin page and settings page but … see some of the more commonly clicked 'work' buttons").
 */
export const WORK_SHORTCUT_HREFS = [
  "/review",
  "/requests",
  "/admin/access",
  "/admin/facilities",
  "/admin/links",
  "/activity",
  "/settings",
] as const;

/** The shortcuts this person can open, in WORK_SHORTCUT_HREFS order, minus the page they are on. */
export function workShortcuts(groups: WorkGroup[], currentHref?: string): WorkLink[] {
  const links = new Map(groups.flatMap((group) => group.links).map((link) => [link.href, link]));
  return WORK_SHORTCUT_HREFS.map((href) => links.get(href)).filter(
    (link): link is WorkLink => Boolean(link) && link?.href !== currentHref,
  );
}
