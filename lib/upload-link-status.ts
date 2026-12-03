/**
 * Public upload-link status. Auto-approve stays pending while the photo-release
 * checklist is required, so a drop cannot skip Review.
 */

export function uploadLinkRecordStatus(input: {
  autoApprove: boolean;
  checklistRequired: boolean;
}): "pending" | "approved" {
  if (input.autoApprove && !input.checklistRequired) return "approved";
  return "pending";
}
