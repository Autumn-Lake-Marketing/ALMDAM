#!/usr/bin/env node
/**
 * Vercel "Ignored Build Step" (vercel.json `ignoreCommand`). Plain Node, no dependencies, so it
 * runs before `npm install`.
 *
 * Vercel's exit codes: 0 = SKIP the build, 1 = BUILD. Anything that goes wrong here (git fails, a
 * commit is missing from the shallow clone, an exception) builds: this script can only ever save a
 * build, never block one that might matter. Prints one reason line for the build log.
 *
 * Rules, in order:
 *  1. Production (VERCEL_ENV or VERCEL_TARGET_ENV = production) always builds, however the
 *     deployment was made (Git push, API, CLI, redeploy). So does anything that is not a preview
 *     (VERCEL_ENV unset or unknown), and the main branch.
 *  2. A dependabot/ branch is skipped.
 *  3. The files changed since the last deployed commit of this branch (VERCEL_GIT_PREVIOUS_SHA)
 *     are listed with git. No list builds: no previous SHA (a branch's first deployment, when
 *     comparing only the tip commit could miss earlier code commits of the same push), git
 *     failed, a commit is not in the clone, or nothing changed.
 *  4. Every changed file docs-only (`isDocsOnlyPath`) is skipped.
 *  5. Everything else builds.
 */
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SKIP = 0;
export const BUILD = 1;

/**
 * Pure: whether a changed path cannot affect the Vercel build or what it serves. Conservative:
 * Markdown and MDX outside `app/` and `public/` (pages and served files), the repo's agent notes,
 * editor and agent folders, and GitHub settings and workflows (CI runs on GitHub, not Vercel).
 * Everything else, including package.json, vercel.json, next.config.*, app/, lib/, public/,
 * scripts/, supabase/, and any .txt, builds.
 */
export function isDocsOnlyPath(path) {
  const p = String(path ?? "").trim().replace(/^\.\/+/, "");
  if (!p || p.includes("..")) return false;
  if (p === "AGENTS.md" || p === "CLAUDE.md") return true;
  if (p.startsWith("docs/")) return true;
  if (p.startsWith(".cursor/") || p.startsWith(".claude/")) return true;
  if (p.startsWith(".github/")) return true;
  if (/\.mdx?$/i.test(p)) return !(p.startsWith("app/") || p.startsWith("public/"));
  return false;
}

/**
 * Pure: the decision from the environment and the changed files (`files` is null when git could
 * not list them). Returns `{ code, reason }`.
 */
export function decideBuild({ env, files }) {
  const vercelEnv = String(env.VERCEL_ENV ?? "").trim();
  const targetEnv = String(env.VERCEL_TARGET_ENV ?? "").trim();
  const branch = String(env.VERCEL_GIT_COMMIT_REF ?? "").trim();
  if (vercelEnv === "production" || targetEnv === "production") return { code: BUILD, reason: "Production deployment: always build." };
  if (vercelEnv !== "preview") return { code: BUILD, reason: `Not a preview deployment (VERCEL_ENV=${vercelEnv || "unset"}): build.` };
  if (branch === "main") return { code: BUILD, reason: "Branch main: always build." };
  if (branch.startsWith("dependabot/")) return { code: SKIP, reason: `Dependabot branch ${branch}: skip the preview build.` };
  if (!Array.isArray(files)) return { code: BUILD, reason: "Could not list the changed files: build to be safe." };
  const changed = files.map((f) => String(f).trim()).filter(Boolean);
  if (changed.length === 0) return { code: BUILD, reason: "No changed files found: build to be safe." };
  const other = changed.find((f) => !isDocsOnlyPath(f));
  if (other) return { code: BUILD, reason: `${changed.length} changed file(s), including ${other}: build.` };
  return { code: SKIP, reason: `Only docs or GitHub settings changed (${changed.length} file(s)): skip the preview build.` };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
}

/** The changed paths since the previous deployed commit, or null when there is none or git cannot say. */
export function changedFiles(env, run = git) {
  try {
    const base = String(env.VERCEL_GIT_PREVIOUS_SHA ?? "").trim();
    // No previous deployment of this branch: build (the push may hold code commits under a docs tip).
    if (!/^[0-9a-f]{7,64}$/i.test(base)) return null;
    // Both commits must be in the (shallow) clone, else git cannot compare them.
    run(["cat-file", "-e", `${base}^{commit}`]);
    run(["cat-file", "-e", "HEAD^{commit}"]);
    // --no-renames lists both sides of a rename (a file moved out of app/ still builds).
    const out = run(["diff", "--name-only", "--no-renames", base, "HEAD"]);
    return out.split("\n").map((line) => line.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

export function main(env = process.env) {
  let decision;
  try {
    decision = decideBuild({ env, files: changedFiles(env) });
  } catch {
    decision = { code: BUILD, reason: "The build check failed: build to be safe." };
  }
  console.log(`[vercel-ignore-build] ${decision.reason}`);
  return decision.code;
}

const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();
if (invokedDirectly) process.exit(main());
