/**
 * Vercel savings (Nov 22, 2026): the Ignored Build Step (scripts/vercel-ignore-build.mjs) and the
 * Git deployment rules in vercel.json. Exit 0 = skip, 1 = build. Production always builds; every
 * doubt builds.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { BUILD, SKIP, changedFiles, decideBuild, isDocsOnlyPath } from "../scripts/vercel-ignore-build.mjs";

const ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "vercel-ignore-build.mjs");
const preview = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/something" };

describe("vercel ignore build: the decision", () => {
  test("production always builds, whatever changed (Git push, API, redeploy)", () => {
    for (const files of [["README.md"], [], null, ["docs/x.md"]]) {
      assert.equal(decideBuild({ env: { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }, files }).code, BUILD);
      assert.equal(decideBuild({ env: { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "dependabot/npm/x" }, files }).code, BUILD);
      assert.equal(decideBuild({ env: { VERCEL_ENV: "production" }, files }).code, BUILD, "an API deploy with no branch");
      assert.equal(decideBuild({ env: { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "production" }, files }).code, BUILD);
    }
  });

  test("anything that is not clearly a preview builds; main always builds", () => {
    assert.equal(decideBuild({ env: {}, files: ["README.md"] }).code, BUILD, "VERCEL_ENV unset");
    assert.equal(decideBuild({ env: { VERCEL_ENV: "development" }, files: ["README.md"] }).code, BUILD);
    assert.equal(decideBuild({ env: { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "main" }, files: ["README.md"] }).code, BUILD);
  });

  test("dependabot branches skip", () => {
    const d = decideBuild({ env: { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "dependabot/npm_and_yarn/next-16.4.0" }, files: ["package.json"] });
    assert.equal(d.code, SKIP);
    assert.match(d.reason, /Dependabot/);
  });

  test("docs-only changes skip; mixed changes build", () => {
    assert.equal(decideBuild({ env: preview, files: ["CLAUDE.md", "AGENTS.md", "scripts/README.md", "docs/a/b.png", ".github/workflows/ci.yml", ".cursor/rules/x.mdc", ".claude/notes.json"] }).code, SKIP);
    assert.equal(decideBuild({ env: preview, files: ["CLAUDE.md", "lib/assets.ts"] }).code, BUILD);
    const d = decideBuild({ env: preview, files: ["README.md", "app/page.tsx"] });
    assert.equal(d.code, BUILD);
    assert.match(d.reason, /app\/page\.tsx/);
  });

  test("build files always build: vercel.json, package.json, next.config, public, supabase, scripts", () => {
    for (const file of ["vercel.json", "package.json", "package-lock.json", "next.config.ts", "public/brand/logo.png", "public/notes.md", "app/help.mdx", "app/x.md", "supabase/migrations/x.sql", "scripts/vercel-ignore-build.mjs", "app/fonts/LICENSE-manrope.txt", "notes.txt", "proxy.ts", ".env.example"]) {
      assert.equal(isDocsOnlyPath(file), false, file);
      assert.equal(decideBuild({ env: preview, files: ["README.md", file] }).code, BUILD, file);
    }
  });

  test("git failure, a missing commit, or an empty list builds", () => {
    assert.equal(decideBuild({ env: preview, files: null }).code, BUILD);
    assert.equal(decideBuild({ env: preview, files: undefined }).code, BUILD);
    assert.equal(decideBuild({ env: preview, files: [] }).code, BUILD);
    assert.equal(decideBuild({ env: preview, files: ["", "  "] }).code, BUILD);
    assert.equal(changedFiles({ VERCEL_GIT_PREVIOUS_SHA: "abc1234" }, () => {
      throw new Error("fatal: not a valid object");
    }), null);
    assert.equal(changedFiles({ VERCEL_GIT_PREVIOUS_SHA: "not a sha; rm -rf /" }, () => "x\n"), null, "an odd SHA is never passed to git");
    let ran = false;
    assert.equal(changedFiles({}, () => {
      ran = true;
      return "README.md\n";
    }), null, "no previous SHA (a branch's first deployment): build");
    assert.equal(ran, false);
    const calls: string[][] = [];
    const files = changedFiles({ VERCEL_GIT_PREVIOUS_SHA: "abc1234" }, (args) => {
      calls.push(args);
      return args[0] === "diff" ? "README.md\napp/page.tsx\n" : "";
    });
    assert.deepEqual(files, ["README.md", "app/page.tsx"]);
    assert.ok(calls.some((args) => args.join(" ") === "diff --name-only --no-renames abc1234 HEAD"));
  });

  test("quoted or odd paths build", () => {
    assert.equal(isDocsOnlyPath('"app/caf\\303\\251.md"'), false);
    assert.equal(isDocsOnlyPath("docs/../app/page.tsx"), false);
  });
});

describe("vercel ignore build: the script in a real git checkout", () => {
  function repo(): { dir: string; sha: (rev: string) => string; commit: (files: Record<string, string>) => void } {
    const dir = mkdtempSync(path.join(tmpdir(), "vercel-ignore-"));
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    run(["init", "-q"]);
    run(["config", "user.email", "test@example.com"]);
    run(["config", "user.name", "Test"]);
    const commit = (files: Record<string, string>) => {
      for (const [file, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), body);
      }
      run(["add", "-A"]);
      run(["commit", "-q", "-m", "c"]);
    };
    return { dir, sha: (rev) => run(["rev-parse", rev]), commit };
  }

  function runScript(cwd: string, env: Record<string, string>): { status: number | null; out: string } {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd, env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
    return { status: result.status, out: result.stdout.trim() };
  }

  test("docs-only skips, code builds, production builds, a missing previous SHA builds", () => {
    const r = repo();
    try {
      r.commit({ "app/page.tsx": "a", "README.md": "a" });
      const first = r.sha("HEAD");
      r.commit({ "README.md": "b", "docs/plan.md": "b" });
      const skipped = runScript(r.dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: first });
      assert.equal(skipped.status, 0, skipped.out);
      assert.match(skipped.out, /^\[vercel-ignore-build\] Only docs/);
      assert.equal(runScript(r.dir, { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main", VERCEL_GIT_PREVIOUS_SHA: first }).status, 1);
      assert.equal(runScript(r.dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: "0123456789abcdef0123456789abcdef01234567" }).status, 1, "not in the clone");
      assert.equal(runScript(r.dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x" }).status, 1, "no previous SHA (first deployment of a branch): build, even with a docs-only tip");
      r.commit({ "app/page.tsx": "c" });
      assert.equal(runScript(r.dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: first }).status, 1);
      // A rename out of app/ into docs/ lists both sides, so it builds.
      const beforeMove = r.sha("HEAD");
      execFileSync("git", ["mv", "app/page.tsx", "docs/page.md"], { cwd: r.dir });
      execFileSync("git", ["commit", "-q", "-m", "mv"], { cwd: r.dir });
      assert.equal(runScript(r.dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_PREVIOUS_SHA: beforeMove }).status, 1);
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  });

  test("outside a git checkout it builds", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vercel-ignore-nogit-"));
    try {
      const out = runScript(dir, { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", GIT_CEILING_DIRECTORIES: path.dirname(dir) });
      assert.equal(out.status, 1, out.out);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("vercel.json: Git deployment rules", () => {
  const config = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8")) as {
    ignoreCommand: string;
    git: { deploymentEnabled: Record<string, boolean> };
    github: { autoJobCancelation: boolean };
    crons: { path: string; schedule: string }[];
  };

  test("the ignore command runs the committed script and fits Vercel's 256 characters", () => {
    assert.equal(config.ignoreCommand, "node scripts/vercel-ignore-build.mjs");
    assert.ok(config.ignoreCommand.length <= 256);
    assert.equal(config.github.autoJobCancelation, true);
  });

  test("bot branches are off; main, design, and human branches are not matched by any off rule", () => {
    const off = Object.entries(config.git.deploymentEnabled).filter(([, on]) => !on).map(([glob]) => glob);
    assert.deepEqual(off.sort(), ["claude/**", "codex/**", "copilot/**", "cursor/**", "dependabot/**", "gemini/**", "grok/**", "pr-assets/**", "t3/**"]);
    assert.equal(config.git.deploymentEnabled.main, true);
    assert.equal(config.git.deploymentEnabled["design/**"], true);
    // Every off rule is a `<prefix>/**` glob, so only branches under that prefix match it.
    for (const glob of off) assert.match(glob, /^[a-z0-9-]+\/\*\*$/);
    const prefixes = off.map((glob) => glob.slice(0, -2));
    for (const branch of ["main", "design/mix-nov9", "feat/upload", "fix/x", "vercel-savings-nov22-e", "ui/thing", "perf/a", "cursorless/x", "my-claude/x"]) {
      assert.equal(prefixes.some((prefix) => branch.startsWith(prefix)), false, branch);
    }
  });

  test("the crons are unchanged", () => {
    assert.deepEqual(config.crons, [
      { path: "/api/cron/photo-releases", schedule: "0 6 * * *" },
      { path: "/api/cron/asset-expiry", schedule: "15 6 * * *" },
      { path: "/api/cron/ai-backfill", schedule: "30 6 * * *" },
      { path: "/api/cron/dropbox-r2-jobs", schedule: "45 6 * * *" },
      { path: "/api/cron/rejected-cleanup", schedule: "0 7 * * *" },
    ]);
  });
});
