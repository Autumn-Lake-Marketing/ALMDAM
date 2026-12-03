import { createHash, timingSafeEqual } from "node:crypto";

export type CronAuthResult = { ok: true } | { ok: false; status: 401 | 503; error: string };

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. Fails closed: an unset secret
 * is 503 (misconfigured), a missing or wrong header is 401.
 */
export function checkCronAuthorization(header: string | null, secret: string | undefined): CronAuthResult {
  const expected = secret?.trim();
  if (!expected) return { ok: false, status: 503, error: "CRON_SECRET is not configured." };
  const match = /^Bearer\s+(.+)$/i.exec(header?.trim() ?? "");
  if (!match) return { ok: false, status: 401, error: "Unauthorized." };
  if (!timingSafeEqual(digest(match[1].trim()), digest(expected))) {
    return { ok: false, status: 401, error: "Unauthorized." };
  }
  return { ok: true };
}
