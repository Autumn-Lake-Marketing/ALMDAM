/**
 * The Work menu's shapes and the two helpers its client component needs (redesign mix). No imports
 * beyond types, so the browser bundle never pulls in server code. The rules that decide which links
 * a person gets are in lib/work-menu-rules.ts (server and tests).
 */

export type WorkGroupId = "queues" | "insights" | "admin" | "yours";

export type WorkIcon =
  | "review"
  | "requests"
  | "releases"
  | "activity"
  | "analytics"
  | "embeds"
  | "people"
  | "facilities"
  | "links"
  | "settings"
  | "admin"
  | "mine"
  | "help";

export type WorkLink = {
  href: string;
  label: string;
  icon: WorkIcon;
  /** Count shown beside the label (Review waiting, new Requests); 0 or missing shows none. */
  badge?: number;
  /** Words read after the count, for screen readers ("7 awaiting review"). */
  badgeLabel?: string;
};

export type WorkGroup = { id: WorkGroupId; label: string; links: WorkLink[] };

/** Groups that hold real work (queues, insights, admin), not the personal fallback. */
export function hasWorkItems(groups: WorkGroup[]): boolean {
  return groups.some((group) => group.id !== "yours" && group.links.length > 0);
}

/** The number on the Work button: everything waiting in the queues the person can open. */
export function workMenuBadge(groups: WorkGroup[]): number {
  return groups.flatMap((group) => group.links).reduce((sum, link) => sum + (link.badge ?? 0), 0);
}

/** Pages that light up the Work button (the person is on one of its destinations). */
export function workMenuActive(pathname: string, groups: WorkGroup[]): boolean {
  return groups.some((group) => group.links.some((link) => pathname === link.href || pathname.startsWith(`${link.href}/`)));
}
