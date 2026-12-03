"use client";

/** Last Library grid this tab rendered, so Back can paint it before the server answers. */
let current: { props: object } | null = null;

export function rememberLibrary(props: object): void {
  current = { props };
}

export function readLibrary(): { props: object } | null {
  return current;
}
