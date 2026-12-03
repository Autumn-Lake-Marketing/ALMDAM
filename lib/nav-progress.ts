/** What NavProgress needs to know about a click on a link. */
export type LinkClick = {
  /** Next's <Link> calls preventDefault when it takes the navigation over. */
  defaultPrevented: boolean;
  button: number;
  modifier: boolean;
  href: string;
  target: string;
  download: boolean;
};

/**
 * True when the click starts a client navigation to another page of this site, so the top bar
 * should run. Plain anchors, downloads, new tabs, other sites, and the current address are skipped.
 */
export function startsPageLoad(click: LinkClick, current: { origin: string; pathname: string; search: string }): boolean {
  if (!click.defaultPrevented || click.button !== 0 || click.modifier || click.download) return false;
  if (click.target && click.target !== "_self") return false;
  let url: URL;
  try {
    url = new URL(click.href, `${current.origin}${current.pathname}${current.search}`);
  } catch {
    return false;
  }
  if (url.origin !== current.origin) return false;
  return url.pathname !== current.pathname || url.search !== current.search;
}
