/**
 * Starts a read alongside the sign-in check instead of after it. The caller still awaits
 * requireRole first and only reads (and shows) the result once access is confirmed. If the
 * check fails the result is dropped, and a rejection is not reported as unhandled.
 */
export function early<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}
