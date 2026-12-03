/**
 * Staff notifications. Inserts are deduped. Slack is optional and never throws.
 * Each successful insert is also written to the activity log.
 */

import { buildAuditSummary, logAudit, type AuditEntityType } from "./audit";
import { db } from "./db";
import { activeUsersWithCapability } from "./access-grants";
import type { Capability } from "./access-grant-rules";
import { getFeatureFlags } from "./feature-flags";
import { isMissingRelation } from "./pg-errors";
import {
  buildSlackText,
  dedupeKey,
  isNotificationKind,
  notificationTitle,
  preferenceKey,
  shouldSendBell,
  type NotificationKind,
  type RequestNotice,
} from "./notification-rules";

/**
 * Who gets a notification: a role group, the people who can do one capability right now (role
 * default or access grant, e.g. the Review queue), or user ids.
 */
export type NotifyRecipient = "approvers" | "admins" | { capability: Capability } | readonly string[];

export type NotifyInput = {
  kind: NotificationKind;
  recipients: NotifyRecipient;
  title?: string;
  linkPath?: string | null;
  entity?: { type?: string | null; id?: string | null };
  dedupeKey?: string | null;
  days?: number | null;
  openCount?: number | null;
  day?: string | null;
  origin?: string | null;
  requestNotice?: RequestNotice | null;
  displayTitle?: string | null;
  count?: number | null;
  host?: string | null;
};

const ROLE_SQL: Record<"approvers" | "admins", string> = {
  approvers: `role in ('approver', 'admin')`,
  admins: `role = 'admin'`,
};

function entityTypeFor(kind: NotificationKind, given: string | null | undefined): AuditEntityType {
  if (
    given === "asset" ||
    given === "release" ||
    given === "collection" ||
    given === "share_link" ||
    given === "gallery_link" ||
    given === "user" ||
    given === "setting" ||
    given === "upload_link" ||
    given === "preset" ||
    given === "embed_link" ||
    given === "request" ||
    given === "request_link"
  ) {
    return given;
  }
  if (kind.startsWith("asset") || kind === "review_pending") return "asset";
  if (kind.startsWith("release")) return "release";
  if (kind === "share_link_opened") return "share_link";
  return "setting";
}

async function resolveRecipients(recipients: NotifyRecipient): Promise<{ id: string; email: string }[]> {
  if (typeof recipients === "object" && "capability" in recipients) {
    return activeUsersWithCapability(recipients.capability);
  }
  if (recipients !== "approvers" && recipients !== "admins") {
    const ids = recipients.filter((id) => typeof id === "string" && id.trim());
    if (ids.length === 0) return [];
    const { rows } = await db().query<{ id: string; email: string }>(
      `select id::text as id, email
         from asset_library.app_users
        where active and id = any($1::uuid[])`,
      [ids],
    );
    return rows;
  }
  const { rows } = await db().query<{ id: string; email: string }>(
    `select id::text as id, email
       from asset_library.app_users
      where active and ${ROLE_SQL[recipients]}`,
  );
  return rows;
}

function scheduleAfter(task: () => Promise<void>): void {
  void import("next/server")
    .then(({ after }) => {
      try {
        after(() => {
          void task().catch((error) => console.error("[notifications]", error));
        });
      } catch (error) {
        console.error("[notifications]", error);
      }
    })
    .catch((error) => console.error("[notifications]", error));
}

async function postSlack(text: string, webhook: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    if (!response.ok) console.error(`[notifications] slack status ${response.status}`);
  } catch (error) {
    console.error("[notifications] slack", error instanceof Error ? error.name : "failed");
  } finally {
    clearTimeout(timer);
  }
}

async function withoutOptOuts(
  people: { id: string; email: string }[],
  key: string,
): Promise<{ id: string; email: string }[]> {
  if (people.length === 0) return people;
  try {
    const { rows } = await db().query<{ user_id: string }>(
      `select user_id::text as user_id
         from asset_library.notification_preferences
        where user_id = any($1::uuid[])
          and kind = $2
          and in_app = false`,
      [people.map((person) => person.id), key],
    );
    const off = new Set(rows.map((row) => row.user_id));
    return people.filter((person) => !off.has(person.id));
  } catch (error) {
    if (isMissingRelation(error)) return people;
    throw error;
  }
}

/** Insert notifications. No-op when the module is off. Slack posts only when configured. */
export async function notify(input: NotifyInput): Promise<{ inserted: number }> {
  if (!isNotificationKind(input.kind)) return { inserted: 0 };
  if (!shouldSendBell({ kind: input.kind, requestNotice: input.requestNotice })) return { inserted: 0 };
  const flags = await getFeatureFlags();
  if (!flags.notifications_enabled) return { inserted: 0 };

  const people = await withoutOptOuts(
    await resolveRecipients(input.recipients),
    preferenceKey(input.kind, input.requestNotice),
  );
  if (people.length === 0) return { inserted: 0 };

  const title =
    input.title?.trim() ||
    notificationTitle({
      kind: input.kind,
      entityId: input.entity?.id,
      days: input.days,
      openCount: input.openCount,
      day: input.day,
      requestNotice: input.requestNotice,
      displayTitle: input.displayTitle,
      count: input.count,
      host: input.host,
    });
  const linkPath = input.linkPath ?? null;
  const entityType = input.entity?.type ?? null;
  const entityId = input.entity?.id ?? null;
  const key = input.dedupeKey ?? (entityId ? dedupeKey(input.kind, [entityId]) : null);

  const params: unknown[] = [];
  const tuples: string[] = [];
  for (const person of people) {
    const base = params.length;
    params.push(person.id, input.kind, title, linkPath, entityType, entityId, key);
    tuples.push(
      `($${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`,
    );
  }

  const conflict = key
    ? `on conflict (recipient_user_id, dedupe_key) where dedupe_key is not null do nothing`
    : "";
  let inserted: { id: string }[] = [];
  try {
    const result = await db().query<{ id: string }>(
      `insert into asset_library.notifications
         (recipient_user_id, kind, title, link_path, entity_type, entity_id, dedupe_key)
       values ${tuples.join(", ")}
       ${conflict}
       returning id::text as id`,
      params,
    );
    inserted = result.rows;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42P01") return { inserted: 0 };
    throw error;
  }

  if (inserted.length === 0) return { inserted: 0 };

  logAudit({
    actorEmail: "system:notifications",
    action: "notification.sent",
    entityType: entityTypeFor(input.kind, entityType),
    entityId,
    assetId: entityTypeFor(input.kind, entityType) === "asset" ? entityId : null,
    count: inserted.length,
    summary: buildAuditSummary({
      action: "notification.sent",
      actorEmail: "system:notifications",
      count: inserted.length,
      detail: input.kind,
    }),
    after: { kind: input.kind, dedupe_key: key },
  });

  const webhook = process.env.SLACK_WEBHOOK_URL?.trim();
  if (flags.slack_notifications_enabled && webhook) {
    const text = buildSlackText({
      kind: input.kind,
      entityId,
      linkPath,
      origin: input.origin,
    });
    scheduleAfter(() => postSlack(text, webhook));
  }

  return { inserted: inserted.length };
}

export function slackIsConfigured(): boolean {
  return Boolean(process.env.SLACK_WEBHOOK_URL?.trim());
}

export type NotificationItem = {
  id: string;
  kind: string;
  title: string;
  link_path: string | null;
  created_at: string;
  read_at: string | null;
};

/**
 * The bell list: this person's own notices, newest first, and how many are unread.
 * Shared by `GET /api/notifications` and the AI connector's `list_notifications`.
 */
export async function listNotificationsForUser(
  userId: string,
  options: { limit: number; since?: Date | null },
): Promise<{ items: NotificationItem[]; unread: number }> {
  const params: unknown[] = [userId];
  let sinceSql = "";
  if (options.since && !Number.isNaN(options.since.getTime())) {
    params.push(options.since.toISOString());
    sinceSql = `and created_at > $${params.length}::timestamptz`;
  }
  params.push(options.limit);
  const { rows } = await db().query<NotificationItem>(
    `select id::text as id, kind, title, link_path, created_at::text as created_at, read_at::text as read_at
       from asset_library.notifications
      where recipient_user_id = $1::uuid
        ${sinceSql}
      order by created_at desc
      limit $${params.length}`,
    params,
  );
  const { rows: unreadRows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.notifications
      where recipient_user_id = $1::uuid and read_at is null`,
    [userId],
  );
  return { items: rows, unread: unreadRows[0]?.n ?? 0 };
}
