import "server-only";
import { NextResponse } from "next/server";
import { coreAssetsEnabled, getFeatureFlags } from "./feature-flags";

export const CORE_TURNED_OFF = "Branding kits are turned off.";

/** 403 JSON when `core_assets_enabled` is off. Call right after `requireRole` in every `/api/core/**` route. */
export async function coreTurnedOff(): Promise<NextResponse | null> {
  const flags = await getFeatureFlags();
  if (coreAssetsEnabled(flags)) return null;
  return NextResponse.json({ error: CORE_TURNED_OFF }, { status: 403 });
}
