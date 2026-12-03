/**
 * Plain words for the AI apps pages (Account → AI apps, the /connect screen, Help's setup steps,
 * and Settings → Integrations → AI apps). Pure: no database, cookies, DOM, or network.
 *
 * The real level checks stay in lib/ai-levels.ts. This file only names the levels the way a
 * person reads them, works out which setup tab opens first, how a time reads ("2 days ago"), the
 * Cursor settings snippet, and the confirm wording for Disconnect.
 */

import type { ConfirmRequest } from "./confirm-dialog-rules";
import {
  AI_LEVELS,
  AI_LEVELS_AVAILABLE,
  AI_LEVEL_LABEL,
  highestLevel,
  levelRank,
  levelsUpTo,
  type AiLevel,
  type AiLevelLimit,
} from "./ai-levels";

// ---------------------------------------------------------------------------
// Levels in plain words
// ---------------------------------------------------------------------------

/**
 * What each level is called on the pages people read. The technical names (Read, Contribute,
 * Review, Admin) stay in Activity, Settings' audit rows, and what AI apps are told.
 */
export const AI_LEVEL_PLAIN: Record<AiLevel, { name: string; says: string }> = {
  read: {
    name: "Look and download",
    says: "Search ALMDAM, read file details, look at small copies of pictures, and get download links that work for 10 minutes. It can’t change anything.",
  },
  contribute: {
    name: "Upload and suggest",
    says: "Also upload files (they wait for review), suggest tags, make requests, and add files to your own collections.",
  },
  review: {
    name: "Approve and reject",
    says: "Also approve, restrict, or send back files waiting for review, set expiry dates, and manage sharing links and photo releases. It asks you first before anything risky.",
  },
  admin: {
    name: "Run ALMDAM settings",
    says: "Also manage people, roles, settings, collections, and Branding kits, and delete files. It asks you first before every change.",
  },
};

/**
 * One short line per level for the place a person picks them: the /connect approval screen
 * (Oct 29, 2026, item 2: the explanations live where the choice is made, not on Account → AI apps).
 */
export const AI_LEVEL_SHORT_SAYS: Record<AiLevel, string> = {
  read: "Search, see details and small pictures, and get download links that last 10 minutes. Changes nothing.",
  contribute: "Also upload files (they wait for review) and suggest tags.",
  review: "Also approve, restrict, or send back files. Asks you first when it’s risky.",
  admin: "Also manage people and settings, and delete files. Asks you before every change.",
};

/** The technical name of each level, for the "More info" part of the page. */
export const AI_LEVEL_TECH_NAME: Record<AiLevel, string> = {
  read: "Read",
  contribute: "Contribute",
  review: "Review",
  admin: "Admin",
};

/**
 * A cumulative limit in plain words: "No AI access", "Look and download", "Look and download,
 * Upload and suggest", ..., "Everything". Levels include the ones before them.
 */
export function plainLimitLabel(limit: AiLevelLimit): string {
  if (limit === "none") return "No AI access";
  if (limit === "admin") return "Everything";
  return levelsUpTo(limit)
    .map((level) => AI_LEVEL_PLAIN[level].name)
    .join(", ");
}

/** What a granted set of levels may do, in plain words (the highest one decides). */
export function plainLevelsLabel(levels: readonly string[]): string {
  return plainLimitLabel(highestLevel(levels));
}

/** One option in Settings' limit pickers: the plain words, then the technical name. */
export function limitOptionLabel(limit: AiLevelLimit): string {
  if (limit === "none") return "No AI access";
  if (limit === "read") return `${AI_LEVEL_PLAIN.read.name} (${AI_LEVEL_LABEL.read})`;
  if (limit === "admin") return `Everything, up to ${AI_LEVEL_PLAIN.admin.name.toLowerCase()} (${AI_LEVEL_LABEL.admin})`;
  return `Up to ${AI_LEVEL_PLAIN[limit].name.toLowerCase()} (${AI_LEVEL_LABEL[limit]})`;
}

/**
 * Why a level can't be ticked for this person, in plain words, or null when it can. The order
 * matches the checks on /connect: not built yet, above what the role can ever do, else an admin
 * limit.
 */
export function levelChoiceNote(
  level: AiLevel,
  input: { grantable: readonly AiLevel[]; ceiling: AiLevelLimit; available?: readonly AiLevel[] },
): string | null {
  if (input.grantable.includes(level)) return null;
  if (!(input.available ?? AI_LEVELS_AVAILABLE).includes(level)) return "Not available yet";
  if (levelRank(level) > levelRank(input.ceiling)) return "Not for your role";
  return "Limited by an admin";
}

// ---------------------------------------------------------------------------
// Page wording that must stay plain (checked by the test for jargon)
// ---------------------------------------------------------------------------

export const AI_APPS_PAUSED_MESSAGE = "AI apps are turned off right now. Your connections are kept, and you can still disconnect them.";

export const AI_APPS_PAUSED_DISCONNECT_NOTE = "You can still disconnect an app below.";

export const AI_APPS_WHAT_IS_THIS = "Connect an AI app so it can find and pull files you can see.";

export const AI_APPS_PROMISES: readonly string[] = [
  "It only ever sees what you can see in ALMDAM.",
  "You choose what it may do when you connect it. It can never do more than you can.",
  "You can disconnect it here any time. It stops working at once.",
];

export const AI_APPS_CANNOT_CONNECT = "Your account can’t connect an AI app right now. Ask an admin if you need one.";

/** Words the main text of these pages and the setup steps must not use (they go under "For technical users"). */
export const AI_JARGON = ["MCP", "OAuth", "token", "tokens", "client", "clients", "endpoint", "endpoints", "PAT", "scope", "scopes"] as const;

/**
 * Jargon words in a piece of page text. Words inside “curly quotes” are a vendor's own button or
 * menu label (“Tools & MCP”) and are allowed, as are web addresses and file names like mcp.json.
 */
export function jargonIn(text: string): string[] {
  const outsideQuotes = text
    .replace(/“[^”]*”/g, " ")
    .replace(/\bhttps?:\/\/\S+/gi, " ")
    .replace(/[\w./~-]*mcp\.json\b/gi, " ");
  const found = new Set<string>();
  for (const word of AI_JARGON) {
    if (new RegExp(`\\b${word}\\b`, "i").test(outsideQuotes)) found.add(word.toLowerCase().replace(/s$/, ""));
  }
  return [...found];
}

// ---------------------------------------------------------------------------
// Setup tabs
// ---------------------------------------------------------------------------

/** The tab that opens first: the one named in ?app= or the address' #ai-setup-<id>, else the first. */
export function setupTabFrom(value: string | null | undefined, ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  const wanted = (value ?? "").trim().toLowerCase().replace(/^#?ai-setup-/, "");
  if (wanted === "grok" && ids.includes("other")) return "other";
  return ids.includes(wanted) ? wanted : ids[0];
}

/**
 * Keyboard in a tablist (WAI-ARIA tabs, automatic activation): Left / Right move and wrap, Home
 * and End jump to the ends. Returns the new index, or null for keys the tablist does not use.
 */
export function nextTabIndex(index: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** Swaps the production address in a setup step for the one this page runs on (Previews, local). */
export function withAddress(text: string, from: string, to: string): string {
  return from && to && from !== to ? text.split(from).join(to) : text;
}

/** Cursor's mcp.json entry for ALMDAM. Cursor signs in through ALMDAM, so no key or headers. */
export function cursorConfigSnippet(address: string): string {
  return JSON.stringify({ mcpServers: { almdam: { url: address } } }, null, 2);
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"} ago`;
}

/** "just now", "5 minutes ago", "3 hours ago", "yesterday", "4 days ago", "2 weeks ago", "3 months ago", "over a year ago". */
export function timeAgo(iso: string | null | undefined, now: number, never = "Never"): string {
  if (!iso) return never;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return never;
  const diff = Math.max(0, now - then);
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return count(Math.floor(diff / MINUTE), "minute");
  if (diff < DAY) return count(Math.floor(diff / HOUR), "hour");
  const days = Math.floor(diff / DAY);
  if (days === 1) return "yesterday";
  if (days < 14) return count(days, "day");
  if (days < 60) return count(Math.floor(days / 7), "week");
  if (days < 365) return count(Math.floor(days / 30), "month");
  return "over a year ago";
}

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------

/** What ALMDAM's confirm box says before Disconnect. `owner` is set when an admin disconnects someone else's. */
export function disconnectConfirm(input: { name: string; kind: "oauth" | "pat"; owner?: string | null }): ConfirmRequest {
  const name = input.name.trim() || (input.kind === "pat" ? "this key" : "this app");
  const whose = input.owner ? ` It belongs to ${input.owner}.` : "";
  if (input.kind === "pat") {
    return {
      title: `Disconnect ${name}?`,
      body: `This personal key stops working at once, and it can’t be turned back on. Anything that uses it needs a new key.${whose}`,
      confirmLabel: "Disconnect",
      tone: "danger",
    };
  }
  return {
    title: `Disconnect ${name}?`,
    body: `${name} stops working with ALMDAM at once. To use it again, connect it again.${whose}`,
    confirmLabel: "Disconnect",
    tone: "danger",
  };
}

/** Every level, in order, for lists on the pages. */
export const PLAIN_LEVELS = AI_LEVELS.map((level) => ({ id: level, ...AI_LEVEL_PLAIN[level], tech: AI_LEVEL_TECH_NAME[level] }));
