import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Bot, KeyRound } from "lucide-react";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { LocalTime } from "@/app/components/LocalTime";
import { AiRecentCalls, AiUsagePanel } from "@/app/components/ai/AiUsage";
import { AiToolSwitchForm } from "@/app/components/ai/AiToolSwitchForm";
import { DisconnectForm } from "@/app/components/ai/DisconnectForm";
import { TimeAgo } from "@/app/components/ai/TimeAgo";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { isUuid } from "@/lib/assets";
import { getConnection } from "@/lib/ai-connections";
import { connectionLevelsNow, connectionSwitchView, recentCallViews, usageDisplays } from "@/lib/ai-connection-view";
import { plainLevelsLabel } from "@/lib/ai-apps-page-rules";
import { redirectHostLabel } from "@/lib/ai-oauth-rules";
import { TOOL_SWITCHES_NOT_READY } from "@/lib/ai-tool-switches";
import { getFeatureFlags } from "@/lib/feature-flags";
import { revokeReasonLabel } from "@/lib/ai-pause-rules";
import { revokeMyConnectionAction, saveMyToolSwitchesAction } from "../actions";

export const metadata = { title: "AI app" };

/**
 * One of your own AI apps or personal keys: how much it is used, its latest calls (never the
 * arguments), and which tools it may use. You can turn tools off for it, and back on unless an
 * admin turned them off. It can never use more than its level and your role allow.
 */
export default async function MyAiConnectionPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const row = await getConnection(id);
  if (!row || row.user_id !== user.id) notFound();
  const [flags, usage, calls, levels] = await Promise.all([
    getFeatureFlags(),
    usageDisplays([row.id]),
    recentCallViews(row.id),
    connectionLevelsNow(row, user.role, true),
  ]);
  // An admin may change admin locks on their own connection here too, as in Settings.
  const viewer = hasRole(user.role, "admin") ? "admin" : "owner";
  const switches = row.revoked_at ? null : await connectionSwitchView({ row, role: user.role, active: true, flags, viewer });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title={row.name}
        subtitle={row.kind === "pat" ? "Personal key" : `AI app${row.redirect_uri ? ` · ${redirectHostLabel(row.redirect_uri)}` : ""}`}
        back={{ href: "/account/ai", label: "AI apps" }}
      />

      <section className="card card-section space-y-1 text-sm">
        <p className="flex items-center gap-2 text-ink">
          {row.kind === "pat" ? <KeyRound className="h-4 w-4 text-ink-muted" aria-hidden /> : <Bot className="h-4 w-4 text-ink-muted" aria-hidden />}
          {row.revoked_at ? (
            <span>
              Disconnected <LocalTime value={row.revoked_at} />
              {revokeReasonLabel(row.revoke_reason) ? ` (${revokeReasonLabel(row.revoke_reason)})` : ""}
            </span>
          ) : (
            <span>
              May do now: <strong>{levels.length > 0 ? plainLevelsLabel(levels) : "Nothing (an admin limit or your role blocks it)"}</strong>
              {levels.length < row.levels.length ? ` (you allowed ${plainLevelsLabel(row.levels)})` : ""}
            </span>
          )}
        </p>
        <p className="text-ink-muted">
          {row.kind === "pat" ? "Made " : "Connected "}
          <TimeAgo value={row.created_at} />
          {" · last used "}
          <TimeAgo value={row.last_used_at} never="never" />
        </p>
      </section>

      <section className="card overflow-hidden">
        <div className="card-header">
          <h2 className="section-title">How much it’s used</h2>
        </div>
        <div className="card-section">
          <AiUsagePanel usage={usage.get(row.id)} />
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="card-header">
          <h2 className="section-title">What it did lately</h2>
        </div>
        <div className="card-section space-y-2">
          <p className="field-hint">What it asked ALMDAM to do, newest first. What it sent is never shown here.</p>
          <AiRecentCalls calls={calls} />
        </div>
      </section>

      {switches ? (
        <section className="card overflow-hidden" id="tools">
          <div className="card-header">
            <h2 className="section-title">What it may use</h2>
          </div>
          <div className="card-section space-y-3">
            <p className="field-hint">
              Untick something to turn it off for this app only. The app no longer sees it, and is told it is off if it tries.
              You can turn your own choices back on. Ones an admin turned off can only be turned back on by an admin. Things
              above what you allowed when you connected are not listed: connect the app again to allow more.
            </p>
            {switches.ready ? (
              <AiToolSwitchForm
                groups={switches.groups}
                action={saveMyToolSwitchesAction}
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
        <section className="card card-section flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-ink-muted">
            Disconnect stops {row.kind === "pat" ? "this key" : "this app"} at once.{" "}
            {row.kind === "pat" ? "Anything that uses it needs a new key." : "To use it again, connect it again."}
          </p>
          <DisconnectForm
            action={revokeMyConnectionAction}
            id={row.id}
            name={row.name}
            kind={row.kind === "pat" ? "pat" : "oauth"}
          />
        </section>
      ) : null}

      <p className="text-sm text-ink-muted">
        Setting up an app? See the{" "}
        <Link href="/account/ai#ai-setup" className="link">
          step-by-step setup
        </Link>
        .
      </p>
    </div>
  );
}
