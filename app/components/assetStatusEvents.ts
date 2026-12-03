"use client";

import { useEffect, useState } from "react";

/**
 * A decision on the file page shows at once (Nov 12, 2026 speed list, item 7): the Review card
 * announces the status it is saving, the header shows it, and the card takes it back (null) if
 * the save fails. The server's own status wins as soon as the page refreshes.
 */
const EVENT = "almdam-asset-status";

type Detail = { assetId: string; status: string | null };

export function announceAssetStatus(assetId: string, status: string | null): void {
  window.dispatchEvent(new CustomEvent<Detail>(EVENT, { detail: { assetId, status } }));
}

/** The status announced for this file since the server last drew it, or null. */
export function useAnnouncedStatus(assetId: string, serverStatus: string): string | null {
  const [state, setState] = useState<{ status: string | null; server: string }>({ status: null, server: serverStatus });
  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<Detail>).detail;
      if (detail?.assetId === assetId) setState((before) => ({ ...before, status: detail.status }));
    };
    window.addEventListener(EVENT, onEvent);
    return () => window.removeEventListener(EVENT, onEvent);
  }, [assetId]);
  // A new server status replaces whatever was announced.
  if (state.server !== serverStatus) {
    setState({ status: null, server: serverStatus });
    return null;
  }
  return state.status;
}
