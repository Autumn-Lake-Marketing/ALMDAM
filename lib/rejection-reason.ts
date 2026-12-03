export const REJECTION_REASON_MAX = 2000;

export function parseRejectionReason(
  value: unknown,
): { ok: true; reason: string } | { ok: false; error: string } {
  if (typeof value !== "string") return { ok: false, error: "A reason is required." };
  const reason = value.trim();
  if (!reason) return { ok: false, error: "A reason is required." };
  if (reason.length > REJECTION_REASON_MAX) {
    return { ok: false, error: `Reason must be ${REJECTION_REASON_MAX} characters or fewer.` };
  }
  return { ok: true, reason };
}
