/**
 * Light and dark mode. The choice is a per-browser display preference: it lives in localStorage
 * and never reaches the server. With no saved choice the system setting wins (and is followed live).
 * THEME_INIT_SCRIPT runs inline in <head> (app/layout.tsx) so the right theme is on <html> before
 * the first paint; ThemeToggle and the Account page change it.
 */

export type Theme = "light" | "dark";
export type ThemeChoice = Theme | "system";

export const THEME_STORAGE_KEY = "almdam-theme";
export const THEME_CHANGE_EVENT = "almdam-theme-change";

export function parseThemeChoice(value: unknown): ThemeChoice {
  return value === "light" || value === "dark" ? value : "system";
}

export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  if (choice === "system") return systemDark ? "dark" : "light";
  return choice;
}

/** Same rules as resolveTheme, as plain ES5 for the inline <head> script. */
export const THEME_INIT_SCRIPT = `(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)})}catch(e){}if(t!=="light"&&t!=="dark"){try{t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}catch(e){t="light"}}d.setAttribute("data-theme",t)})()`;
