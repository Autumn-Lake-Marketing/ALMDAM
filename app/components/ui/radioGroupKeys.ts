import type { KeyboardEvent } from "react";
import { nextRadioIndex } from "@/lib/brand-studio-rules";

/**
 * Arrow keys for a group of `role="radio"` buttons (WAI-ARIA radio pattern): put it on the
 * `role="radiogroup"` element. Focus moves to the next or previous enabled choice and picks it,
 * as native radios do. Pair it with `radioTabIndex`, so Tab stops once on the group.
 */
export function onRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const radios = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')).filter(
    (radio) => !radio.hasAttribute("disabled") && radio.getAttribute("aria-disabled") !== "true",
  );
  const active = document.activeElement;
  const current = radios.findIndex((radio) => radio === active || radio.contains(active));
  const next = nextRadioIndex(current, radios.length, event.key);
  if (next == null) return;
  event.preventDefault();
  radios[next].focus();
  radios[next].click();
}

/** One Tab stop per group: the checked choice (the studio always has one picked). */
export function radioTabIndex(checked: boolean): 0 | -1 {
  return checked ? 0 : -1;
}
