/**
 * When an open tab asks whether the person's access changed (M4). Pure: no browser or network.
 *
 * Role and grant checks run on the server on every request, so a change applies to the next
 * request at once. What can be out of date is the page on screen: the staff layout (tabs, Upload)
 * is not re-rendered on a client navigation, and pages can come from the browser's page cache.
 * AccessWatcher asks `GET /api/account/access` for the current stamp after each navigation and when
 * the tab comes back into view, and refreshes the router (layout, page, and page cache) when it
 * differs from the stamp the layout was rendered with.
 */

/** No more than one check this often (a burst of navigations is one check). */
export const ACCESS_CHECK_MIN_GAP_MS = 2_000;
/** After a refresh for a change, wait this long before refreshing again (no loops). */
export const ACCESS_REFRESH_MIN_GAP_MS = 5_000;

export function accessCheckDue(lastCheckAt: number | null, now: number): boolean {
  return lastCheckAt === null || now - lastCheckAt >= ACCESS_CHECK_MIN_GAP_MS;
}

export type AccessCheckAnswer = { status: number; stamp?: string | null };

/**
 * Whether to refresh: signed out (401) and deactivated (403) refresh too, so the server sends the
 * sign-in page; a different stamp means the role or grants changed. Network errors and other
 * statuses do nothing.
 */
export function accessRefreshNeeded(input: {
  rendered: string;
  answer: AccessCheckAnswer;
  lastRefreshAt: number | null;
  now: number;
}): boolean {
  if (input.lastRefreshAt !== null && input.now - input.lastRefreshAt < ACCESS_REFRESH_MIN_GAP_MS) return false;
  const { status, stamp } = input.answer;
  if (status === 401 || status === 403) return true;
  if (status !== 200 || !stamp) return false;
  return stamp !== input.rendered;
}
