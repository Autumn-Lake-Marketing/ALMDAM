"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { FormResult, SubmitButton } from "@/app/components/ui/SubmitButton";
import { linkCreatorNameAction } from "./actions";
import { confirmBeforeSubmit } from "@/app/components/ui/ConfirmDialog";

type Account = { id: string; name: string; email: string };

/**
 * One typed Creator name on Admin → Creator names: pick the account (a suggested one, or search by
 * display name or email) and link. Asks once before linking; the server checks everything again.
 */
export function LinkCreatorForm({
  nameKey,
  name,
  files,
  suggested,
}: {
  nameKey: string;
  name: string;
  files: number;
  suggested: Account[];
}) {
  const [state, formAction] = useActionState(linkCreatorNameAction, null);
  const [chosen, setChosen] = useState<Account | null>(suggested.length === 1 ? suggested[0] : null);
  const [text, setText] = useState("");
  const [found, setFound] = useState<Account[]>([]);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (!q) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/creators?q=${encodeURIComponent(q)}`, { signal: controller.signal, credentials: "include" })
        .then((res) => (res.ok ? res.json() : { suggestions: [] }))
        .then((data: { suggestions?: { user_id: string | null; name: string; email: string | null }[] }) => {
          setFound(
            (data.suggestions ?? [])
              .filter((s) => s.user_id && s.email)
              .map((s) => ({ id: s.user_id as string, name: s.name, email: s.email as string })),
          );
          setActive(-1);
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  function pick(account: Account) {
    setChosen(account);
    setText("");
    setFound([]);
    setActive(-1);
  }

  const shown = text.trim() ? found : [];
  const fileWord = files === 1 ? "file" : "files";

  return (
    <form
      action={formAction}
      className="space-y-2"
      onSubmit={(event) => {
        if (!chosen) {
          event.preventDefault();
          inputRef.current?.focus();
          return;
        }
        const label = chosen.name === chosen.email ? chosen.email : `${chosen.name} (${chosen.email})`;
        confirmBeforeSubmit(event, {
          title: `Link ${files} ${fileWord} to ${label}?`,
          body: `Those files will list ${chosen.name} as Creator, and “${name}” leaves the Creator filter. There is no Undo.`,
          confirmLabel: "Link to account",
        });
      }}
    >
      <input type="hidden" name="name_key" value={nameKey} />
      <input type="hidden" name="user_id" value={chosen?.id ?? ""} />
      {suggested.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
          <span>Looks like:</span>
          {suggested.map((account) => (
            <button
              key={account.id}
              type="button"
              onClick={() => pick(account)}
              aria-pressed={chosen?.id === account.id}
              className={`chip ${chosen?.id === account.id ? "chip-active" : "hover:bg-subtle"}`}
            >
              {account.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <label className="sr-only" htmlFor={`${listId}-input`}>
            Find the account for “{name}”
          </label>
          <input
            id={`${listId}-input`}
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={shown.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 && shown[active] ? `${listId}-${active}` : undefined}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && shown.length > 0) {
                event.preventDefault();
                setActive((i) => (i + 1) % shown.length);
              } else if (event.key === "ArrowUp" && shown.length > 0) {
                event.preventDefault();
                setActive((i) => (i <= 0 ? shown.length - 1 : i - 1));
              } else if (event.key === "Enter" && shown.length > 0) {
                event.preventDefault();
                pick(shown[active >= 0 ? active : 0]);
              } else if (event.key === "Escape") {
                setFound([]);
              }
            }}
            placeholder={chosen ? `${chosen.name} · search to change` : "Search by name or email"}
            className="field w-full"
          />
          {shown.length > 0 ? (
            <ul id={listId} role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-auto rounded-md border border-border bg-surface py-1 shadow-pop">
              {shown.map((account, index) => (
                <li
                  key={account.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  className={`cursor-pointer px-3 py-1.5 text-sm ${index === active ? "bg-subtle" : ""}`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pick(account);
                  }}
                >
                  <span className="text-ink">{account.name}</span>
                  {account.name !== account.email ? <span className="ml-2 text-xs text-ink-muted">{account.email}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <SubmitButton idle="Link to account" pending="Linking…" className="btn btn-primary btn-sm h-9" disabled={!chosen} />
      </div>
      {chosen ? (
        <p className="text-xs text-ink-muted">
          Linking to <span className="font-medium text-ink">{chosen.name}</span>
          {chosen.name !== chosen.email ? ` (${chosen.email})` : ""}.
        </p>
      ) : null}
      <FormResult state={state} />
    </form>
  );
}
