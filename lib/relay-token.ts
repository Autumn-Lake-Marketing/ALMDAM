import "server-only";
import { timingSafeEqual } from "node:crypto";
import { db } from "./db";

/**
 * True when `token` is the database relay's token (20261022120000_media_parity_lane_relay.sql:
 * one row the database makes; pg_net sends it in `X-Almdam-Relay`). Background lane routes accept
 * it instead of CRON_SECRET. Compared in constant time; false when the row is missing.
 */
export async function relayTokenMatches(token: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  try {
    const { rows } = await db().query<{ token: string }>(`select token from asset_library.media_parity_relay where id = 1`);
    const stored = rows[0]?.token;
    if (!stored || stored.length !== token.length) return false;
    return timingSafeEqual(Buffer.from(stored), Buffer.from(token));
  } catch {
    return false;
  }
}
