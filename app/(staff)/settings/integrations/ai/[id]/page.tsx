import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { LocalTime } from "@/app/components/LocalTime";
import { AiRecentCalls, AiUsagePanel } from "@/app/components/ai/AiUsage";
import { AiToolSwitchForm } from "@/app/components/ai/AiToolSwitchForm";
import { DisconnectForm } from "@/app/components/ai/DisconnectForm";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { getConnection } from "@/lib/ai-connections";
import { connectionLevelsNow, connectionSwitchView, recentCallViews, usageDisplays } from "@/lib/ai-connection-view";
import { plainLevelsLabel } from "@/lib/ai-apps-page-rules";
import { TOOL_SWITCHES_NOT_READY } from "@/lib/ai-tool-switches";
import { getFeatureFlags } from "@/lib/feature-flags";
import { adminRevokeConnectionAction, adminSaveConnectionToolSwitchesAction } from "../../../ai-connector-actions";
import { revokeReasonLabel } from "@/lib/ai-pause-rules";

export const metadata = { title: "AI connection" };

/**
 * Settings → Integrations → one AI connection: whose it is, its usage and latest calls (never the
 * arguments), and its tool switches. A tool an admin turns off here is locked for the owner.
 */
export default async function AdminAiConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const row = await getConnection(id);
  if (!row) notFound();
  const [flags, usage, calls, levels] = await Promise.all([
    getFeatureFlags(),
    usageDisplays([row.id]),
    recentCallViews(row.id),
    connectionLevelsNow(row, row.role, row.active),
  ]);
  const switches = row.revoked_at
    ? null
    : await connectionSwitchView({ row, role: row.role, active: row.active, flags, viewer: "admin" });
  const own = row.user_id === user.id;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link href="/settings/integrations#ai-connector-access" className="link text-sm">
          ← AI apps
        </Link>
        <h2 className="text-xl font-semibold text-ink">{row.name}</h2>
        <p className="text-sm text-ink-muted">
          {row.kind === "pat" ? `Personal key ${row.token_hint ?? ""}` : "Connected app"} of {row.email} ({row.role}
          {row.active ? "" : ", inactive"}) · added <LocalTime value={row.created_at} />
          {" · last used "}
          {row.last_used_at ? <LocalTime value={row.last_used_at} /> : "never"}
        </p>
        <p className="text-sm text-ink">
          {row.revoked_at ? (
            <>
              Disconnected <LocalTime value={row.revoked_at} />
              {row.revoked_by_email ? ` by ${row.revoked_by_email}` : ""}
              {revokeReasonLabel(row.revoke_reason) ? ` (${revokeReasonLabel(row.revoke_reason)})` : ""}
            </>
          ) : (
            <>
              May do now: <strong>{levels.length > 0 ? plainLevelsLabel(levels) : "Nothing (blocked)"}</strong>
              {levels.length < row.levels.length ? ` (allowed when connecting: ${plainLevelsLabel(row.levels)})` : ""}
            </>
          )}
        </p>
        <p className="text-sm">
          <Link href={`/activity?connection=${row.id}`} className="link">
            Activity for this connection
          </Link>
        </p>
      </div>

      <section className="card overflow-hidden">
        <div className="card-header">
          <h3 className="section-title">Usage</h3>
        </div>
        <div className="card-section">
          <AiUsagePanel usage={usage.get(row.id)} />
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="card-header">
          <h3 className="section-title">Latest calls</h3>
        </div>
        <div className="card-section space-y-2">
          <p className="field-hint">Newest first. What the app sent is never shown here; Activity has the trimmed details.</p>
          <AiRecentCalls calls={calls} />
        </div>
      </section>

      {switches ? (
        <section className="card overflow-hidden" id="tools">
          <div className="card-header">
            <h3 className="section-title">Tools it may use</h3>
          </div>
          <div className="card-section space-y-3">
            <p className="field-hint">
              Untick a tool to turn it off for this connection only.
              {own ? "" : " Tools you turn off here are locked: the owner can’t turn them back on."} Tools turned off for the
              whole role are changed on the AI apps settings. Tools above what this connection may do are not listed.
            </p>
            {switches.ready ? (
              <AiToolSwitchForm
                groups={switches.groups}
                action={adminSaveConnectionToolSwitchesAction}
                hidden={{ id: row.id }}
                openLevels={["read"]}
              />
            ) : (
              <p className="alert alert-warning text-sm">{TOOL_SWITCHES_NOT_READY}</p>
            )}
          </div>
        </section>
      ) : null}

      {!row.revoked_at ? (
        <div className="flex flex-wrap items-center gap-3">
          <DisconnectForm
            action={adminRevokeConnectionAction}
            id={row.id}
            name={row.name}
            kind={row.kind === "pat" ? "pat" : "oauth"}
            owner={own ? null : row.email}
            className="flex flex-wrap items-center gap-3"
          />
          <span className="text-sm text-ink-muted">Stops it at once. The owner can connect again.</span>
        </div>
      ) : null}
    </div>
  );
}
