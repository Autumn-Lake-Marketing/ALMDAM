import "server-only";

import type { AppRole } from "./auth-rules";
import type { AiLevel } from "./ai-levels";
import { AI_TOOL_WORDS } from "./ai-audit";
import { READ_TOOLS, type AnyToolSpec } from "./mcp-tools";
import { CONTRIBUTE_TOOLS } from "./mcp-contribute-tools";
import { REVIEW_TOOLS } from "./mcp-review-tools";
import { ADMIN_TOOLS } from "./mcp-admin-tools";
import { describeTool } from "./mcp-tool-places";

/**
 * Every AI tool's spec, and a plain catalog of them for Settings and AI connections: the same
 * titles and descriptions the AI app sees in tools/list. Each description ends with who can use
 * the tool (from its rule, so it follows access grants) and where the same thing lives in ALMDAM
 * (lib/mcp-tool-places.ts). Built on first use, so tool modules can import this file without a
 * load-order loop.
 */

let allSpecs: readonly AnyToolSpec[] | null = null;

export function allToolSpecs(): readonly AnyToolSpec[] {
  allSpecs ??= [...READ_TOOLS, ...CONTRIBUTE_TOOLS, ...REVIEW_TOOLS, ...ADMIN_TOOLS].map((spec) => ({
    ...spec,
    description: describeTool(spec.name, spec.description, spec),
  }));
  return allSpecs;
}

export type ToolCatalogEntry = {
  name: string;
  title: string;
  /** First line of the tool's description: what it does. */
  summary: string;
  level: AiLevel;
  minRole: AppRole;
  write: boolean;
};

let catalog: ToolCatalogEntry[] | null = null;

export function toolCatalog(): readonly ToolCatalogEntry[] {
  catalog ??= allToolSpecs().map((spec) => ({
    name: spec.name,
    title: spec.title,
    summary: spec.description.split("\n")[0]?.trim() ?? "",
    level: spec.level,
    minRole: spec.minRole,
    write: Boolean(spec.write),
  }));
  return catalog;
}

export function catalogEntry(name: string): ToolCatalogEntry | null {
  return toolCatalog().find((entry) => entry.name === name) ?? null;
}

/** Plain title for a tool name, for usage lists. Guide pages and unknown names get words. */
export function toolTitle(name: string): string {
  if (name === "read_resource") return "Read a guide page";
  return catalogEntry(name)?.title ?? AI_TOOL_WORDS[name] ?? name;
}
