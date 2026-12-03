/**
 * Two-step confirmation for AI tools that change or remove a lot. Pure.
 *
 * The first call returns a preview and a `confirm_token`. The second call repeats the same tool
 * with the same arguments plus that token. The token lasts five minutes, works once, and only
 * for the same connection, tool, and arguments.
 */

import { createHash } from "node:crypto";

export const CONFIRM_TTL_MS = 5 * 60 * 1000;
export const CONFIRM_TOKEN_ARG = "confirm_token";

/** JSON with sorted keys so the same arguments always hash the same way. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

/** Hash of the tool and its arguments, without the confirm token itself. */
export function confirmArgsHash(tool: string, args: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...args };
  delete rest[CONFIRM_TOKEN_ARG];
  return createHash("sha256").update(`${tool}\n${canonicalJson(rest)}`, "utf8").digest("hex");
}

export type ConfirmRow = {
  connection_id: string;
  tool: string;
  args_hash: string;
  expires_at: Date | string;
  used_at: Date | string | null;
};

export type ConfirmCheck = "ok" | "missing" | "used" | "expired" | "mismatch";

export function checkConfirmToken(
  row: ConfirmRow | null | undefined,
  expected: { connectionId: string; tool: string; argsHash: string; now: number },
): ConfirmCheck {
  if (!row) return "missing";
  if (row.used_at) return "used";
  if (new Date(row.expires_at).getTime() <= expected.now) return "expired";
  if (row.connection_id !== expected.connectionId || row.tool !== expected.tool || row.args_hash !== expected.argsHash) {
    return "mismatch";
  }
  return "ok";
}

export const CONFIRM_MESSAGES: Record<Exclude<ConfirmCheck, "ok">, string> = {
  missing: "That confirmation code is not valid. Ask again without a code to get a new one.",
  used: "That confirmation code was already used. Ask again without a code to get a new one.",
  expired: "That confirmation code expired after 5 minutes. Ask again without a code to get a new one.",
  mismatch: "That confirmation code was for a different request. Ask again without a code to get a new one.",
};

// ---------------------------------------------------------------------------
// Which calls ask first
// ---------------------------------------------------------------------------

/**
 * Facts about one call that can make it ask first. Tools work these out before changing
 * anything; the rules below turn them into plain reasons for the preview.
 */
export type ConfirmFacts = {
  /** Files (or other items) the call would change. */
  count?: number;
  /** Live share or gallery links on the target collection. */
  liveLinks?: number;
  /** Approving files with an open privacy (PHI) flag, saying a person checked the flagged areas. */
  phiAttested?: boolean;
  /** Unticks a privacy checklist item, or answers that no identifiable people are shown. */
  clearsMark?: boolean;
  /** Ticks a privacy checklist item: records that a person checked the file. */
  attests?: boolean;
  /** Stops keeping a rejected file, so the 30-day deletion applies to it again. */
  stopsKeeping?: boolean;
  /** Why an expiry change is risky: removed, moved earlier, expires now, or archive on expiry. */
  expiryChanges?: readonly string[];
  /** Expired files a change would bring back. */
  restores?: number;
  /** Ways a link would open to more people, for longer, or with more access. */
  widens?: readonly string[];
  /** Turns the AI apps switch off: every connection stops, including the one asking. */
  cutsOffAi?: boolean;
};

export const CONFIRM_TRIGGERS = [
  "live_links",
  "phi_attested",
  "clears_mark",
  "attests",
  "stops_keeping",
  "expiry_change",
  "restores",
  "widens",
  "cuts_off_ai",
] as const;
export type ConfirmTrigger = (typeof CONFIRM_TRIGGERS)[number];

export type ConfirmRule = {
  /** Always asks; the sentence says why. */
  always?: string;
  /** Asks when the call changes more than this many files. */
  above?: number;
  /** Other facts that make this tool ask. */
  when?: readonly ConfirmTrigger[];
};

/**
 * Every AI tool that can ask first, and when. Tools not listed never ask. Reject, revoking a
 * link, detaching a photo release, clearing a privacy flag, closing a request link, and creating
 * any link people outside ALMDAM can open always ask. Bulk changes ask above a count. Edits ask
 * when they remove or shorten an expiry, clear or tick a privacy mark, or widen a link. Answering
 * Yes to "Contains identifiable people" only adds requirements, so it does not ask. Every Admin
 * tool that changes anything always asks, even for one item, and says whether it can be undone.
 */
export const CONFIRM_RULES = {
  // Contribute (phase 2)
  add_tags: { above: 10 },
  remove_tags: { above: 1 },
  add_to_collection: { above: 10, when: ["live_links"] },
  fulfill_request: { always: "It creates a link people can open, closes the request, and tells the requester." },
  // Review (phase 3)
  approve_assets: { above: 10, when: ["phi_attested"] },
  restrict_assets: { above: 1 },
  reject_assets: { always: "Rejecting sends a file back to the person who uploaded it." },
  lift_restriction: { above: 1 },
  keep_rejected_file: { when: ["stops_keeping"] },
  set_privacy_check: { when: ["clears_mark", "attests"] },
  clear_phi_flag: { always: "Clearing a privacy flag says a person checked the file and found no private health information." },
  set_expiry: { above: 10, when: ["expiry_change", "restores"] },
  create_upload_link: { always: "It creates a link people outside ALMDAM can use to send files." },
  update_upload_link: { when: ["widens"] },
  create_request_link: { always: "It creates a link people outside ALMDAM can use to send requests." },
  close_request_link: { always: "Closing a request link cannot be undone. Anyone who has it can no longer use it." },
  unlink_release: { always: "Detaching a photo release can block or change approval for the file." },
  create_share_link: { always: "It creates a link that can show files to people outside ALMDAM." },
  update_share_link: { when: ["widens"] },
  revoke_share_link: { always: "Revoking a link cannot be undone. Anyone who has it can no longer open it." },
  // Admin (phase 4): every change asks first, even for one item. Each sentence says whether it
  // can be undone.
  invite_user: { always: "It lets this email sign in with the role you pick. cancel_invite undoes it until they sign in." },
  cancel_invite: { always: "This email can no longer sign in, unless their domain is allowed. invite_user adds it back." },
  change_user_role: { always: "It changes what this person can do in ALMDAM, and the most their AI apps may do. Change the role back to undo it." },
  deactivate_user: { always: "The person cannot sign in, and every AI app they connected stops working. reactivate_user undoes it." },
  reactivate_user: { always: "The person can sign in again with their role. deactivate_user undoes it." },
  set_person_ai_limit: { always: "It changes the most this person's AI apps may do. Set it again to undo it." },
  add_sign_in_domain: { always: "Anyone with an email at this domain can sign in as a Viewer. remove_sign_in_domain undoes it for people who have not signed in yet." },
  remove_sign_in_domain: { always: "New people at this domain can no longer sign in. People who already have an account keep it. add_sign_in_domain undoes it." },
  set_ai_role_limit: { always: "It changes the most an AI app may do for everyone with this role, at once. Set it again to undo it." },
  update_setting: { always: "A setting changes ALMDAM for everyone at once. Change it back to undo it.", when: ["cuts_off_ai"] },
  create_collection: { always: "It adds a collection approvers and admins can see. delete_collection removes it." },
  update_collection: { always: "It changes how the collection shows, including its Featured mark. Edit it again to undo it." },
  add_files_to_collection: { always: "Approved files in the collection show on its live share and gallery links. Undo works for 15 minutes." },
  remove_files_from_collection: { always: "The files leave the collection and its share and gallery links. The files stay in the library. add_files_to_collection puts them back." },
  reorder_collection: { always: "It changes the order people see. Reorder again to undo it." },
  change_collection_owner: { always: "The new owner's AI apps can add files to it. Change the owner again to undo it." },
  archive_collection: { always: "Archiving hides the collection and turns off its live share and gallery links; unarchiving shows it again, but turned-off links stay off." },
  delete_collection: { always: "Deleting a collection cannot be undone. Its share and gallery links stop working. The files stay in the library." },
  create_core_kit: { always: "It adds a Core kit people can download from. delete_core_kit removes it." },
  update_core_kit: { always: "It changes a Core kit people download from. Edit it again to undo it." },
  add_core_kit_file: { always: "It adds a file to a Core kit people download from. remove_core_kit_file undoes it." },
  remove_core_kit_file: { always: "It removes a file from a Core kit. add_core_kit_file puts it back." },
  delete_core_kit: { always: "Deleting a Core kit cannot be undone. Its files stay, but are no longer a kit." },
  import_core_kits: { always: "It copies logos from Dropbox into Core kits in the background. Imported files stay until someone removes them." },
  archive_assets: { always: "Archived files leave the library, downloads, and share links. Undo works for 15 minutes." },
  delete_assets: { always: "Deleting cannot be undone. Every stored copy (previews, sizes, and originals in every version) is removed for good. The library record and its history stay." },
  undo_bulk_change: { always: "It reverses an earlier bulk change for every file in it. An undo cannot be undone; make the change again instead." },
  // Admin (phase 5)
  set_ai_tool_switch: { always: "It changes which tools AI apps can use, from their next call. Switch it again to undo it." },
  create_download_size: { always: "It adds a size everyone sees when they download. update_download_size with active: false turns it off again." },
  update_download_size: { always: "It changes a size everyone downloads with, or turns it on or off. Edit it again to undo it." },
  move_download_size: { always: "It changes the order of sizes in the download menu. Move it back to undo it." },
  copy_older_originals: { always: "It copies a batch of older originals from Supabase Storage to Cloudflare R2 and points the files at the R2 copy. Nothing is deleted and running it again is safe, but there is no undo in ALMDAM." },
  retry_dropbox_copy: { always: "It restarts someone's Dropbox copy with a fresh link; if the file changed in Dropbox, the copy starts over. A finished copy adds a Pending file; there is no undo, so reject or delete that file if it is not wanted." },
} as const satisfies Record<string, ConfirmRule>;

export type ConfirmTool = keyof typeof CONFIRM_RULES;

export function isConfirmTool(tool: string): tool is ConfirmTool {
  return Object.prototype.hasOwnProperty.call(CONFIRM_RULES, tool);
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function triggerReasons(trigger: ConfirmTrigger, facts: ConfirmFacts): string[] {
  switch (trigger) {
    case "live_links":
      return (facts.liveLinks ?? 0) > 0
        ? [`The collection has ${plural(facts.liveLinks ?? 0, "live share or gallery link")}, so approved files added to it show there.`]
        : [];
    case "phi_attested":
      return facts.phiAttested
        ? ["ALMDAM flagged possible private health information. Approving says a person checked the flagged areas."]
        : [];
    case "clears_mark":
      return facts.clearsMark ? ["It clears a privacy mark, or answers that no identifiable people are shown."] : [];
    case "attests":
      return facts.attests ? ["It records that a person checked this file in ALMDAM. Only confirm if they did."] : [];
    case "stops_keeping":
      return facts.stopsKeeping ? ["The file's stored copies will be deleted 30 days after it was rejected, unless someone keeps it again."] : [];
    case "expiry_change":
      return [...(facts.expiryChanges ?? [])];
    case "restores": {
      // Bringing expired files back is lifting a restriction, which asks above the same count.
      const restores = facts.restores ?? 0;
      return restores > CONFIRM_RULES.lift_restriction.above
        ? [`It brings ${plural(restores, "expired file")} back, like lifting a restriction.`]
        : [];
    }
    case "widens":
      return [...(facts.widens ?? [])];
    case "cuts_off_ai":
      return facts.cutsOffAi
        ? ["It turns off AI apps for everyone. Every AI connection stops at once, including this one, and only an admin in ALMDAM can turn it back on."]
        : [];
  }
}

/** Plain reasons this call must be confirmed first. Empty: it can run straight away. */
export function confirmReasons(tool: string, facts: ConfirmFacts = {}): string[] {
  if (!isConfirmTool(tool)) return [];
  const rule: ConfirmRule = CONFIRM_RULES[tool];
  const reasons: string[] = [];
  if (rule.always) reasons.push(rule.always);
  if (rule.above !== undefined && (facts.count ?? 0) > rule.above) {
    reasons.push(`It changes ${plural(facts.count ?? 0, "file")} at once (more than ${rule.above}).`);
  }
  for (const trigger of rule.when ?? []) reasons.push(...triggerReasons(trigger, facts));
  return reasons;
}

export function needsConfirmation(tool: string, facts: ConfirmFacts = {}): boolean {
  return confirmReasons(tool, facts).length > 0;
}
