import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CANCEL_DEFAULT_LABEL, CONFIRM_DEFAULT_LABEL, confirmKeyAction, confirmWording } from "./confirm-dialog-rules";
import { ConfirmDialogView } from "../app/components/ui/ConfirmDialog";

const ROOT = path.join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(tsx?|jsx?)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Drops // and block comments so a comment that names confirm() does not count. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

test("no production UI code calls the browser's confirm(), alert(), or prompt() (Oct 27, item 5)", () => {
  const offenders: string[] = [];
  const dirs = ["app", "components"].map((dir) => path.join(ROOT, dir)).filter((dir) => {
    try {
      return statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
  for (const file of dirs.flatMap(sourceFiles)) {
    const code = withoutComments(readFileSync(file, "utf8"));
    const lines = code.split("\n");
    lines.forEach((line, index) => {
      if (/\b(window|globalThis|self)\s*\.\s*(confirm|alert|prompt)\b/.test(line) || /(^|[^.\w$])(confirm|alert|prompt)\s*\(/.test(line)) {
        offenders.push(`${path.relative(ROOT, file)}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], "use confirmDialog from app/components/ui/ConfirmDialog.tsx instead");
});

test("the dialog is mounted once in the root layout, so every page can ask", () => {
  const layout = readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8");
  assert.match(layout, /<ConfirmHost \/>/);
});

test("the dialog's wording fills in defaults", () => {
  assert.deepEqual(confirmWording({ title: "Archive this file?" }), {
    title: "Archive this file?",
    body: null,
    confirmLabel: CONFIRM_DEFAULT_LABEL,
    cancelLabel: CANCEL_DEFAULT_LABEL,
    tone: "primary",
  });
  assert.equal(confirmWording({ title: "  " }).title, "Are you sure?");
  assert.equal(confirmWording({ title: "Delete?", tone: "danger", confirmLabel: "Delete" }).confirmLabel, "Delete");
});

test("keyboard: Escape cancels, Enter presses the main button unless another button has focus, Tab wraps", () => {
  const base = { shiftKey: false, onCancelButton: false, onOtherButton: false, atFirst: false, atLast: false };
  assert.equal(confirmKeyAction({ ...base, key: "Escape" }), "cancel");
  assert.equal(confirmKeyAction({ ...base, key: "Enter" }), "confirm");
  assert.equal(confirmKeyAction({ ...base, key: "Enter", onCancelButton: true }), null, "Enter on Cancel cancels natively");
  assert.equal(confirmKeyAction({ ...base, key: "Enter", onOtherButton: true }), null);
  assert.equal(confirmKeyAction({ ...base, key: "Tab", atLast: true }), "focus-first");
  assert.equal(confirmKeyAction({ ...base, key: "Tab", shiftKey: true, atFirst: true }), "focus-last");
  assert.equal(confirmKeyAction({ ...base, key: "Tab" }), null, "Tab inside moves normally");
  assert.equal(confirmKeyAction({ ...base, key: "a" }), null);
});

test("the dialog is an accessible modal alert dialog with a titled, described panel", () => {
  const html = renderToStaticMarkup(
    createElement(ConfirmDialogView, {
      request: { title: "Delete this release?", body: "This cannot be undone.", confirmLabel: "Delete release", tone: "danger" },
      onConfirm: () => undefined,
      onCancel: () => undefined,
    }),
  );
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /aria-modal="true"/);
  const labelled = html.match(/aria-labelledby="([^"]+)"/)?.[1];
  const described = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(labelled && html.includes(`id="${labelled}"`), "the title labels the dialog");
  assert.ok(described && html.includes(`id="${described}"`), "the body describes it");
  assert.match(html, />Delete release</);
  assert.match(html, />Cancel</);
  assert.match(html, /btn-danger-solid/, "a destructive choice looks destructive");
});
