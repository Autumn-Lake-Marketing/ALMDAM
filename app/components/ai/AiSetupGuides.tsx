"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { CopyButton } from "@/app/components/ai/CopyButton";
import { ALMDAM_MCP_URL, type AiSetupGuide } from "@/lib/help-content";
import { nextTabIndex, setupTabFrom, withAddress } from "@/lib/ai-apps-page-rules";

function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

const HASH_PREFIX = "#ai-setup-";

/**
 * The ALMDAM address with Copy, then step-by-step setup, one tab per app (Cursor, Claude, ChatGPT,
 * Other): two to four short steps, Cursor's settings with Copy, and everything else folded under
 * "More info" (Oct 29, 2026, item 2). Account → AI apps and Help both draw this from
 * AI_SETUP_GUIDES, which almdam://guide/ai-setup also sends to AI apps.
 *
 * Tabs follow the WAI-ARIA tabs pattern: a tablist, Left / Right / Home / End move between tabs
 * (and open them), the open tab is the only one in the Tab order, and each panel is labelled by
 * its tab. An address ending in #ai-setup-<app> opens that tab. Panels keep the ids
 * `ai-setup-<app>`, so only one of these is drawn per page.
 */
export function AiSetupGuides({
  guides,
  address = ALMDAM_MCP_URL,
  initial,
  label = "Pick your AI app",
}: {
  guides: readonly AiSetupGuide[];
  /** The address shown in the steps and copied; this page's own when it is not production. */
  address?: string;
  /** The tab to open first (?app=…); the first tab when missing. */
  initial?: string | null;
  label?: string;
}) {
  const baseId = useId();
  const ids = guides.map((guide) => guide.id as string);
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
  const hashTab = hash.startsWith(HASH_PREFIX) ? setupTabFrom(hash, ids) : null;
  // A tab picked by hand wins until the address' #ai-setup-<app> changes again.
  const [picked, setPicked] = useState<{ id: string; hash: string } | null>(null);
  const active =
    picked && picked.hash === hash && ids.includes(picked.id) ? picked.id : (hashTab ?? setupTabFrom(initial, ids));
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (hashTab) document.getElementById(`ai-setup-${hashTab}`)?.scrollIntoView({ block: "nearest" });
  }, [hashTab]);

  if (guides.length === 0) return null;

  function pick(id: string) {
    setPicked({ id, hash: window.location.hash });
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = nextTabIndex(index, event.key, guides.length);
    if (next == null) return;
    event.preventDefault();
    const id = guides[next].id;
    pick(id);
    tabRefs.current.get(id)?.focus();
  }

  const swap = (text: string) => withAddress(text, ALMDAM_MCP_URL, address);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink">ALMDAM address</span>
        <code className="break-all rounded border border-border bg-subtle px-2 py-1 text-xs">{address}</code>
        <CopyButton text={address} label="Copy address" />
      </div>
      <div>
        <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 border-b border-border">
          {guides.map((guide, index) => {
            const selected = guide.id === active;
            return (
              <button
                key={guide.id}
                ref={(element) => {
                  if (element) tabRefs.current.set(guide.id, element);
                  else tabRefs.current.delete(guide.id);
                }}
                id={`${baseId}-tab-${guide.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`ai-setup-${guide.id}`}
                tabIndex={selected ? 0 : -1}
                className={selected ? "btn btn-primary btn-sm rounded-b-none" : "btn btn-ghost btn-sm rounded-b-none"}
                onClick={() => pick(guide.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                {guide.app}
              </button>
            );
          })}
        </div>
        {guides.map((guide) => (
          <div
            key={guide.id}
            id={`ai-setup-${guide.id}`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-${guide.id}`}
            tabIndex={0}
            hidden={guide.id !== active}
            className="scroll-mt-[var(--header-h)] space-y-3 rounded-b-lg border border-t-0 border-border p-4 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <ol className="list-decimal space-y-1 pl-5">
              {guide.steps.map((step) => (
                <li key={step}>{swap(step)}</li>
              ))}
            </ol>
            {guide.snippet ? (
              <div className="flex flex-wrap items-start gap-2">
                <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border border-border bg-subtle px-3 py-2 text-xs leading-snug">
                  <code>{swap(guide.snippet)}</code>
                </pre>
                <CopyButton text={swap(guide.snippet)} label={guide.snippetLabel ?? "Copy"} />
              </div>
            ) : null}
            <details className="group text-ink">
              <summary className="cursor-pointer text-xs font-medium text-ink-muted">More info</summary>
              <div className="mt-2 space-y-3">
                <p className="text-ink-muted">{swap(guide.how)}</p>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">What to tick</p>
                  <p className="mt-1">{guide.levels}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">To disconnect</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {guide.revoke.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                </div>
                <p className="text-xs text-ink-muted">{guide.note}</p>
                {guide.technical ? (
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="font-medium text-ink">{guide.technical.title}</p>
                    <ol className="list-decimal space-y-2 pl-5">
                      {guide.technical.steps.map((step) => (
                        <li key={step}>{swap(step)}</li>
                      ))}
                    </ol>
                    {guide.technical.snippet ? (
                      <div className="space-y-2">
                        <pre className="overflow-x-auto rounded-md border border-border bg-subtle p-3 text-xs">
                          <code>{swap(guide.technical.snippet)}</code>
                        </pre>
                        <CopyButton text={swap(guide.technical.snippet)} label="Copy command" />
                      </div>
                    ) : null}
                    {guide.technical.note ? <p className="text-xs text-ink-muted">{guide.technical.note}</p> : null}
                  </div>
                ) : null}
              </div>
            </details>
          </div>
        ))}
      </div>
    </div>
  );
}
