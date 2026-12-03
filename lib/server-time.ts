/**
 * Server time for this render (ms). Staff pages are dynamic, so this is the request time; the
 * browser compares it with ServerClock to tell how old a page from its cache is (QuietRefresh).
 */
export function serverNow(): number {
  return Date.now();
}
