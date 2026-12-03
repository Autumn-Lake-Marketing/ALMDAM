/**
 * Who may run each Library bulk action (POST /api/assets/bulk), in one place for the route and the
 * bulk bar (decisions of Oct 25, 2026, item 7: buttons follow real access, role plus grants).
 * Pure: no database or network.
 *
 * Each action needs a role, or grantable capabilities (lib/access-grant-rules.ts). Tags change after
 * upload only with Edit tags (Approvers and Admins by default; data model phase 2, M2); contributors
 * add tags while uploading their own files, never afterwards. Approve needs the Review queue and
 * Approve uploads, as on the Review page. Re-run AI tags needs Approver, the same as the file page's
 * Re-run AI tags (POST /api/assets/[id]/ai-tags).
 */

import { hasRole, type AppRole } from "./auth-rules";
import { APPROVE_CAPABILITIES, can, type Access, type Capability } from "./access-grant-rules";

export const BULK_ACTIONS = [
  "add_tags",
  "remove_tags",
  "add_to_collection",
  "approve",
  "archive",
  "ai_tags",
  "download",
  "set_expiry",
] as const;

export type BulkAction = (typeof BULK_ACTIONS)[number];

export function isBulkAction(value: string): value is BulkAction {
  return (BULK_ACTIONS as readonly string[]).includes(value);
}

export const BULK_ACTION_NEED: Readonly<Record<BulkAction, AppRole | readonly Capability[]>> = {
  add_tags: ["edit_tags"],
  remove_tags: ["edit_tags"],
  add_to_collection: "contributor",
  approve: APPROVE_CAPABILITIES,
  archive: "approver",
  ai_tags: "approver",
  download: "viewer",
  set_expiry: "approver",
};

/** Whether this person may run the action (the route answers 403 otherwise). Flags are checked separately. */
export function bulkActionAllowed(access: Access, action: BulkAction): boolean {
  const need = BULK_ACTION_NEED[action];
  if (typeof need === "string") return hasRole(access.role, need);
  return need.every((capability) => can(access, capability));
}
