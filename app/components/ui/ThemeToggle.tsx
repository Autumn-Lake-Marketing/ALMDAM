"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import {
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
  parseThemeChoice,
  resolveTheme,
  type Theme,
  type ThemeChoice,
} from "@/lib/theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function readChoice(): ThemeChoice {
  try {
    return parseThemeChoice(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

function systemDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

function apply(choice: ThemeChoice) {
  document.documentElement.setAttribute("data-theme", resolveTheme(choice, systemDark()));
}

/** Saves the choice ("system" forgets it) and applies it to every open tab of this page. */
export function setThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    /* private mode: the theme still changes for this page */
  }
  apply(choice);
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia(DARK_QUERY);
  const onSystem = () => {
    if (readChoice() === "system") apply("system");
    onChange();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    apply(readChoice());
    onChange();
  };
  media.addEventListener("change", onSystem);
  window.addEventListener("storage", onStorage);
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  return () => {
    media.removeEventListener("change", onSystem);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  };
}

function currentTheme(): Theme {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, readChoice, (): ThemeChoice => "system");
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, (): Theme => "light");
}

/**
 * The inline script in app/layout.tsx already set the theme before paint; this re-applies it after
 * React's development remount clears <html> attributes. Used by the staff header's account menu.
 */
export function useReapplyTheme() {
  useLayoutEffect(() => {
    apply(readChoice());
  }, []);
}

const OPTIONS: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "Match my device", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** Account page picker: Light, Dark, or back to following the device setting. */
export function ThemePicker() {
  const choice = useThemeChoice();
  return (
    <div className="segmented" role="radiogroup" aria-label="Appearance">
      {OPTIONS.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={choice === value}
          onClick={() => setThemeChoice(value)}
        >
          <Icon aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}
