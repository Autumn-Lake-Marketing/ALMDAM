/**
 * Core folder import: walk a logo tree, apply skip rules, map paths to kits.
 * Pure planner — no DB / Cloudinary. Used by scripts/import-core-folder.ts.
 */

import { readdirSync, statSync } from "node:fs";
import { join, posix, sep } from "node:path";
import { parseCoreLayout, withLayoutPrefix } from "./core-layout";

export const IMPORT_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".svg",
  ".pdf",
  ".ai",
  ".eps",
  ".tif",
  ".tiff",
  ".webp",
  ".gif",
]);

const JUNK_EXTS = new Set([".idlk", ".ds_store", ".tmp", ".bak", ".lrprev"]);
const JUNK_NAMES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

const ORIENTATIONS: Record<string, string> = {
  horizontal: "Horizontal",
  stacked: "Stacked",
  vertical: "Vertical",
};

const COLORS: Record<string, string> = {
  black: "Black",
  white: "White",
  orange: "Orange",
  maroon: "Maroon",
  burgundy: "Maroon",
  burgandy: "Maroon",
  "full color": "Full Color",
  "full colour": "Full Color",
  multicolor: "Multicolor",
  "multi color": "Multicolor",
  "multi colour": "Multicolor",
  "one color": "One Color",
  "one colour": "One Color",
  "1 color": "One Color",
};

export type PlannedFile = {
  relPath: string;
  kitName: string;
  label: string;
  layout: string;
  filename: string;
  facilityHint: string | null;
  print: boolean;
};

export type SkippedItem = {
  relPath: string;
  reason: string;
};

export type PlannedKit = {
  name: string;
  facilityHint: string | null;
  files: PlannedFile[];
};

export type ImportPlan = {
  kits: PlannedKit[];
  skipped: SkippedItem[];
};

export type WalkResult = {
  files: string[];
  skippedFolders: SkippedItem[];
};

export type ImportScope = "corporate" | "facility" | "all";

export function compactName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function skipFolderReason(name: string): string | null {
  const c = compactName(name);
  if (!c || c.startsWith(".")) return "hidden/junk";
  if (c === "__macosx") return "junk";
  if (/^logo templates?$/.test(c)) return "Logo Templates";
  if (c === "all facilities") return "All Facilities";
  if (/\boutliers?\b/.test(c)) return "Outliers pack";
  if (/^(cmyk|pms|rgb|pantone)(\s|$)/.test(c)) return "color-space";
  return null;
}

export function isDigitalFolder(name: string): boolean {
  return /^digital logos?$/.test(compactName(name));
}

export function canonicalColor(name: string): string | null {
  return COLORS[compactName(name)] ?? null;
}

export function canonicalOrientation(name: string): string | null {
  return ORIENTATIONS[compactName(name)] ?? null;
}

export function extOf(filename: string): string {
  const i = filename.lastIndexOf(".");
  return i >= 0 ? filename.slice(i).toLowerCase() : "";
}

export function stemOf(filename: string): string {
  const i = filename.lastIndexOf(".");
  return (i >= 0 ? filename.slice(0, i) : filename).toLowerCase();
}

export function mimeFromFilename(filename: string): string {
  switch (extOf(filename)) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".svg":
      return "image/svg+xml";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".tif":
    case ".tiff":
      return "image/tiff";
    case ".pdf":
      return "application/pdf";
    case ".ai":
    case ".eps":
      return "application/postscript";
    default:
      return "application/octet-stream";
  }
}

function toPosix(rel: string): string {
  return rel.split(sep).join(posix.sep);
}

export function walkImportTree(root: string): WalkResult {
  const files: string[] = [];
  const skippedFolders: SkippedItem[] = [];

  function walk(abs: string, rel: string) {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      skippedFolders.push({ relPath: rel || ".", reason: "unreadable directory" });
      return;
    }
    for (const entry of entries) {
      const childRel = rel ? posix.join(rel, entry.name) : entry.name;
      const childAbs = join(abs, entry.name);
      if (entry.isDirectory()) {
        const reason = skipFolderReason(entry.name);
        if (reason) {
          skippedFolders.push({ relPath: childRel, reason });
          continue;
        }
        walk(childAbs, childRel);
        continue;
      }
      if (entry.isFile() || entry.isSymbolicLink()) {
        try {
          if (statSync(childAbs).isFile()) files.push(toPosix(childRel));
        } catch {
          // dangling symlink
        }
      }
    }
  }

  walk(root, "");
  files.sort();
  return { files, skippedFolders };
}

function skipFileReason(filename: string): string | null {
  const lower = filename.toLowerCase();
  if (JUNK_NAMES.has(lower) || filename.startsWith("~$")) return "junk";
  const ext = extOf(filename);
  if (JUNK_EXTS.has(ext) || ext === ".idlk") return "junk (.idlk)";
  if (!IMPORT_EXTS.has(ext)) return `unsupported type (${ext || "no extension"})`;
  return null;
}

function parseFilenameHints(filename: string): { orientation: string | null; color: string | null } {
  const compact = compactName(stemOf(filename).replace(/[^a-z0-9]+/g, " "));
  let orientation: string | null = null;
  let color: string | null = null;
  for (const [key, label] of Object.entries(ORIENTATIONS)) {
    if (new RegExp(`\\b${key}\\b`).test(compact)) orientation = label;
  }
  for (const [key, label] of Object.entries(COLORS)) {
    if (new RegExp(`\\b${key}\\b`).test(compact)) color = label;
  }
  return { orientation, color };
}

function rootKind(name: string): "corporate" | "facility" | null {
  const c = compactName(name);
  if (c === "corporate logos") return "corporate";
  if (c === "facility logos") return "facility";
  return null;
}

function buildLabel(opts: {
  digital: boolean;
  orientation: string | null;
  extras: string[];
  color: string | null;
  print: boolean;
  filename: string;
}): string {
  const parts: string[] = [];
  if (opts.digital) parts.push("Digital");
  if (opts.orientation) parts.push(opts.orientation);
  for (const extra of opts.extras) {
    if (opts.orientation && canonicalOrientation(extra) === opts.orientation) continue;
    if (opts.color && canonicalColor(extra) === opts.color) continue;
    parts.push(extra);
  }
  if (opts.color) parts.push(opts.color);
  if (opts.print) parts.push("Print");
  const label = parts.join(" · ").trim();
  if (label) return label.slice(0, 64);
  const stem = stemOf(opts.filename).replace(/[_-]+/g, " ").trim();
  return (stem || "variant").slice(0, 64);
}

type Mapped = PlannedFile & { dirname: string; stem: string; ext: string };

function mapPath(relPath: string, scope: ImportScope): Mapped | SkippedItem {
  const segments = relPath.split(posix.sep).filter(Boolean);
  const filename = segments.pop();
  if (!filename) return { relPath, reason: "empty path" };

  for (const seg of segments) {
    const reason = skipFolderReason(seg);
    if (reason) return { relPath, reason: `${reason} (${seg})` };
  }

  const fileReason = skipFileReason(filename);
  if (fileReason) return { relPath, reason: fileReason };

  let kind: "corporate" | "facility" | null = null;
  let rest = segments;
  if (segments[0]) {
    const k = rootKind(segments[0]);
    if (k) {
      kind = k;
      rest = segments.slice(1);
    }
  }
  if (!kind) return { relPath, reason: "not under Corporate Logos or Facility Logos" };
  if (scope !== "all" && kind !== scope) {
    return { relPath, reason: `skipped by --only=${scope}` };
  }

  const kitKey = rest[0];
  if (!kitKey) return { relPath, reason: "missing layout or facility folder" };

  const tail = rest.slice(1);
  let digital = isDigitalFolder(kitKey);
  let color: string | null = null;
  const extras: string[] = [];
  for (const seg of tail) {
    if (isDigitalFolder(seg)) {
      digital = true;
      continue;
    }
    const col = canonicalColor(seg);
    if (col) {
      color = col;
      continue;
    }
    extras.push(seg);
  }

  const hints = parseFilenameHints(filename);

  if (!color) color = hints.color;

  let kitName: string;
  let facilityHint: string | null;
  if (kind === "corporate") {
    facilityHint = "Corporate";
    if (isDigitalFolder(kitKey)) {
      const oriForKit =
        (tail[0] ? canonicalOrientation(tail[0]) : null) ?? hints.orientation;
      kitName = oriForKit ? `Corporate · ${oriForKit}` : "Corporate · Digital";
    } else {
      kitName = `Corporate · ${kitKey}`;
    }
  } else {
    facilityHint = kitKey;
    kitName = `Facility · ${kitKey}`;
  }

  const layout = parseCoreLayout(filename, kitName, digital ? "digital" : "", ...extras);
  const keptExtras = extras.filter((extra) => {
    if (canonicalColor(extra)) return false;
    const parsed = parseCoreLayout(extra);
    if (parsed === "Digital" || parsed === "Other") return true;
    return false;
  });
  const label = withLayoutPrefix(
    layout,
    buildLabel({
      digital: false,
      orientation: null,
      extras: keptExtras,
      color,
      print: false,
      filename,
    }),
  );

  return {
    relPath,
    kitName,
    label,
    layout,
    filename,
    facilityHint,
    print: false,
    dirname: segments.join(posix.sep),
    stem: stemOf(filename),
    ext: extOf(filename),
  };
}

function isMapped(row: Mapped | SkippedItem): row is Mapped {
  return "kitName" in row;
}

/** Map relative paths to kits/variants. `relPaths` are posix paths from the import root. */
export function planCoreImport(
  relPaths: string[],
  opts?: { only?: ImportScope },
): ImportPlan {
  const scope = opts?.only ?? "all";
  const mapped: Mapped[] = [];
  const skipped: SkippedItem[] = [];

  for (const rel of relPaths) {
    const row = mapPath(toPosix(rel), scope);
    if (isMapped(row)) mapped.push(row);
    else skipped.push(row);
  }

  const byDirStem = new Map<string, Mapped[]>();
  for (const row of mapped) {
    const key = `${row.dirname}\0${row.stem}`;
    const list = byDirStem.get(key) ?? [];
    list.push(row);
    byDirStem.set(key, list);
  }

  const kept: Mapped[] = [];
  for (const group of byDirStem.values()) {
    const hasPng = group.some((g) => g.ext === ".png");
    for (const row of group) {
      const digital = /\bdigital ·/i.test(row.label) || /(^|\/)digital logos?(\/|$)/i.test(row.relPath);
      if (hasPng && (row.ext === ".jpg" || row.ext === ".jpeg")) {
        skipped.push({ relPath: row.relPath, reason: "JPG when PNG exists for the same stem" });
        continue;
      }
      if (row.ext === ".pdf") {
        if (hasPng && digital) {
          skipped.push({
            relPath: row.relPath,
            reason: "PDF when PNG exists (Digital Logos — PNG is primary)",
          });
          continue;
        }
        row.print = true;
        if (!/ · Print$/.test(row.label)) {
          row.label = `${row.label} · Print`.slice(0, 64);
        }
      }
      kept.push(row);
    }
  }

  const kits = new Map<string, PlannedKit>();
  for (const row of kept) {
    let kit = kits.get(row.kitName);
    if (!kit) {
      kit = { name: row.kitName, facilityHint: row.facilityHint, files: [] };
      kits.set(row.kitName, kit);
    }
    kit.files.push(row);
  }

  const kitList = [...kits.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const kit of kitList) {
    kit.files.sort((a, b) => a.label.localeCompare(b.label) || a.relPath.localeCompare(b.relPath));
  }

  skipped.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { kits: kitList, skipped };
}

export type ImportPlanSummary = {
  kitCount: number;
  fileCount: number;
  kits: { name: string; files: { relPath: string; label: string; layout: string }[] }[];
  skipped: SkippedItem[];
  other: { relPath: string; kitName: string; label: string }[];
};

/** Preview counts. Layout "Other" is listed on its own so those files are easy to see. */
export function summarizeImportPlan(plan: ImportPlan): ImportPlanSummary {
  const kits = plan.kits.map((kit) => ({
    name: kit.name,
    files: kit.files.map((file) => ({ relPath: file.relPath, label: file.label, layout: file.layout })),
  }));
  const other = plan.kits.flatMap((kit) =>
    kit.files
      .filter((file) => file.layout === "Other")
      .map((file) => ({ relPath: file.relPath, kitName: kit.name, label: file.label })),
  );
  return {
    kitCount: plan.kits.length,
    fileCount: plan.kits.reduce((n, kit) => n + kit.files.length, 0),
    kits,
    skipped: plan.skipped,
    other,
  };
}

export function formatPlan(plan: ImportPlan, extraSkipped: SkippedItem[] = []): string {
  const lines: string[] = [];
  const allSkipped = [...extraSkipped, ...plan.skipped];
  const fileCount = plan.kits.reduce((n, k) => n + k.files.length, 0);
  lines.push(`Kits: ${plan.kits.length}  files: ${fileCount}  skipped: ${allSkipped.length}`);
  for (const kit of plan.kits) {
    lines.push("");
    lines.push(`${kit.name}  (${kit.files.length} variant${kit.files.length === 1 ? "" : "s"})`);
    for (const f of kit.files) {
      lines.push(`  ${f.label.padEnd(36)} ${f.relPath}`);
    }
  }
  if (allSkipped.length > 0) {
    lines.push("");
    lines.push("Skipped:");
    for (const s of allSkipped) {
      lines.push(`  [${s.reason}] ${s.relPath}`);
    }
  }
  return lines.join("\n");
}
