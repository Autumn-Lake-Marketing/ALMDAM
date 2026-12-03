import "server-only";

import type { Access } from "./access-grant-rules";
import { shortRequestDay, utcDay } from "./asset-request-rules";
import type { StaffRequest } from "./asset-requests";
import { listGuestAccessFiles } from "./guest-access-requests";
import {
  GUEST_ACCESS_LEVEL_LABEL,
  guestDecisionLabel,
  staysWatermarkedNote,
  type GuestAccessFileView,
} from "./guest-access-request-rules";
import { mediaDelivery } from "./media-delivery";
import { presentForPerson } from "./media-server";

/**
 * The files of a guest's access request as the request page shows them (batch 10-28, item 3): a
 * picture drawn for whoever is looking (clean for the queue; for the guest, clean only where it was
 * shared with them), what was asked, the answer, and whether approving still leaves it watermarked.
 * `forGuest` words the answers for the guest and leaves out who answered.
 */
export async function guestAccessFileViews(
  row: Pick<StaffRequest, "id" | "requester_user_id">,
  viewer: Access,
  options: { forGuest?: boolean } = {},
): Promise<GuestAccessFileView[]> {
  const files = await listGuestAccessFiles(row.id, row.requester_user_id);
  if (files.length === 0) return [];
  const media = await mediaDelivery({ assetIds: files.map((file) => file.asset_id) });
  const today = utcDay();
  return files.map((file) => {
    const shown = presentForPerson(viewer, { ...file, id: file.asset_id }, media);
    const when = file.decided_at ? shortRequestDay(file.decided_at.slice(0, 10), today) : "";
    const by = file.decided_by_email?.split("@")[0] ?? "";
    const decided =
      file.decision === "pending"
        ? null
        : options.forGuest
          ? guestDecisionLabel(file.decision, file.level)
          : `${file.decision === "approved" ? "Approved" : "Denied"}${by ? ` by ${by}` : ""}${when ? ` · ${when}` : ""}`;
    // What the guest already has matters only while the file waits for an answer.
    const current = file.decision === "pending" && file.current_level
      ? file.current_level === "full"
        ? options.forGuest
          ? "You can see it clean and download it"
          : "Already sees it clean and can download it"
        : options.forGuest
          ? "You can see it clean"
          : "Already sees it clean"
      : null;
    return {
      assetId: file.asset_id,
      filename: file.filename,
      thumb: shown.media.grid,
      asked: GUEST_ACCESS_LEVEL_LABEL[file.level],
      decision: file.decision,
      decided,
      note: staysWatermarkedNote({
        status: file.status,
        expired: Boolean(file.expired_at) || file.restriction_reason === "asset_expired",
      }),
      current,
      ...(file.decision === "approved"
        ? file.current_level
          ? { access: "live" as const, accessEnds: file.current_expires_at }
          : { access: "ended" as const, accessEnds: null }
        : {}),
    };
  });
}
