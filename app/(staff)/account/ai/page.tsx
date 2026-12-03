import Link from "next/link";
import { connection } from "next/server";
import { Bot, ChevronDown, KeyRound, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { LocalTime } from "@/app/components/LocalTime";
import { AiSetupGuides } from "@/app/components/ai/AiSetupGuides";
import { AiUsageCell } from "@/app/components/ai/AiUsage";
import { DisconnectForm } from "@/app/components/ai/DisconnectForm";
import { TimeAgo } from "@/app/components/ai/TimeAgo";
import { requireRole, requestOrigin } from "@/lib/auth";
import { listUserConnections } from "@/lib/ai-connections";
import { getAiOverride, getAiRoleLimits } from "@/lib/ai-connector-settings";
import {
  AI_LEVELS,
  AI_LEVEL_MIN_ROLE,
  AI_LEVEL_SCOPE,
  effectiveLevels,
  grantableLevels,
  personCeiling,
  personLimit,
} from "@/lib/ai-levels";
import {
  AI_APPS_CANNOT_CONNECT,
  AI_APPS_PAUSED_MESSAGE,
  AI_APPS_PROMISES,
  AI_APPS_WHAT_IS_THIS,
  PLAIN_LEVELS,
  levelChoiceNote,
  plainLevelsLabel,
} from "@/lib/ai-apps-page-rules";
import { redirectHostLabel } from "@/lib/ai-oauth-rules";
import { PAT_EXPIRY_CHOICES } from "@/lib/ai-tokens";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { AI_SETUP_GUIDES } from "@/lib/help-content";
import { usageDisplays } from "@/lib/ai-connection-view";
import { revokeReasonLabel } from "@/lib/ai-pause-rules";
import { revokeMyConnectionAction } from "./actions";
import { PersonalKeyForm } from "./personal-key-form";

export const metadata = { title: "AI apps" };

/**
 * Account → AI apps, readable in ten seconds (Oct 29, 2026, item 2): one line on what it is, the
 * address with Copy, one tab per app with two to four short steps (the same AI_SETUP_GUIDES as Help
 * and almdam://guide/ai-setup), Your connections with Disconnect (admins also get a link to
 * Disconnect everyone in Settings), and everything else folded under "More info": what an app may
 * see and do, the levels, use per connection, past connections, the technical details, and
 * personal keys. Level choices are explained where they are made, on /connect. Open to every
 * signed-in person (guests see why they cannot connect). Disconnect works even while an admin has
 * AI apps turned off.
 */
export default async function AiAppsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const app = typeof sp.app === "string" ? sp.app : null;
  const [flags, roleLimits, override, rows, origin] = await Promise.all([
    getFeatureFlags(),
    getAiRoleLimits(),
    getAiOverride(user.id),
    listUserConnections(user.id),
    requestOrigin(),
  ]);
  const on = aiConnectorEnabled(flags);
  const limit = personLimit({ role: user.role, roleLimits, override, capabilities: user.capabilities });
  const grantable = grantableLevels(limit);
  const ceiling = personCeiling(user.role, user.capabilities);
  const address = `${origin}/api/mcp`;
  const live = rows.filter((row) => !row.revoked_at);
  const past = rows.filter((row) => row.revoked_at);
  const usage = await usageDisplays(live.map((row) => row.id));

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader title="AI apps" back={{ href: "/account", label: "Account" }} />
      {!on ? (
        <p className="alert alert-warning text-sm" role="status">
          {AI_APPS_PAUSED_MESSAGE}
        </p>
      ) : null}
      <p className="text-sm text-ink">{AI_APPS_WHAT_IS_THIS}</p>

      {grantable.length > 0 ? (
        <section id="ai-setup" className="scroll-mt-[var(--header-h)]" aria-label="Connect an app">
          <AiSetupGuides guides={AI_SETUP_GUIDES} address={address} initial={app} />
        </section>
      ) : (
        <p className="text-sm text-ink-muted">{AI_APPS_CANNOT_CONNECT}</p>
      )}

      <section className="card overflow-hidden" aria-labelledby="ai-apps-yours">
        <div className="card-header flex flex-wrap items-center justify-between gap-2">
          <h2 id="ai-apps-yours" className="section-title">
            Your connections
          </h2>
          {user.role === "admin" ? (
            <Link href="/settings/integrations#ai-disconnect-everyone" className="link text-sm">
              Disconnect everyone
            </Link>
          ) : null}
        </div>
        {live.length === 0 ? (
          <p className="card-section text-sm text-ink-muted">None yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {live.map((row) => {
              const now = effectiveLevels({
                granted: row.levels,
                role: user.role,
                active: true,
                roleLimits,
                override,
                capabilities: user.capabilities,
              });
              const reduced = now.length < row.levels.length;
              const key = row.kind === "pat";
              return (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="flex items-center gap-2 font-medium text-ink">
                      {key ? (
                        <KeyRound className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                      ) : (
                        <Bot className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                      )}
                      <Link href={`/account/ai/${row.id}`} className="truncate hover:underline">
                        {row.name}
                      </Link>
                    </p>
                    <p className="text-xs text-ink-muted">
                      {plainLevelsLabel(reduced ? now : row.levels) || "Nothing for now"} · last used{" "}
                      <TimeAgo value={row.last_used_at} never="never" />
                      {key && row.token_expires_at ? (
                        <>
                          {" "}
                          · stops <LocalTime value={row.token_expires_at} />
                        </>
                      ) : null}
                    </p>
                  </div>
                  <DisconnectForm action={revokeMyConnectionAction} id={row.id} name={row.name} kind={key ? "pat" : "oauth"} />
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <details id="technical" className="card group scroll-mt-[var(--header-h)] overflow-hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-5 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
          More info
          <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="space-y-5 border-t border-border p-5 text-sm">
          <ul className="space-y-1.5 text-ink">
            {AI_APPS_PROMISES.map((promise) => (
              <li key={promise} className="flex gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                {promise}
              </li>
            ))}
          </ul>
          {grantable.length > 0 ? (
            <div className="space-y-2">
              <h3 className="font-medium text-ink">What you can let an app do</h3>
              <ul className="space-y-2">
                {PLAIN_LEVELS.map((level) => {
                  const note = levelChoiceNote(level.id, { grantable, ceiling });
                  return (
                    <li key={level.id}>
                      <span className={`flex flex-wrap items-center gap-2 font-medium ${note ? "text-ink-muted" : "text-ink"}`}>
                        {level.name}
                        <span className="badge">{note ?? "You can allow this"}</span>
                      </span>
                      <span className="block text-ink-muted">{level.says}</span>
                    </li>
                  );
                })}
              </ul>
              <p className="text-ink-muted">You pick these when you connect. Each includes the ones above it.</p>
            </div>
          ) : null}
          {live.length > 0 ? (
            <div className="space-y-1">
              <h3 className="font-medium text-ink">Use per connection</h3>
              <ul className="space-y-1">
                {live.map((row) => (
                  <li key={row.id} className="flex flex-wrap gap-x-2 text-ink-muted">
                    <span className="font-medium text-ink">{row.name}</span>
                    <span>
                      connected <TimeAgo value={row.created_at} />
                      {row.kind === "pat" ? "" : row.redirect_uri ? ` · ${redirectHostLabel(row.redirect_uri)}` : ""}
                      {row.kind === "pat" ? ` · personal key ${row.token_hint ?? ""}`.trimEnd() : ""} ·{" "}
                    </span>
                    <AiUsageCell usage={usage.get(row.id)} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {past.length > 0 ? (
            <div className="space-y-1">
              <h3 className="font-medium text-ink">Disconnected in the last 30 days</h3>
              <ul className="space-y-1 text-ink-muted">
                {past.map((row) => (
                  <li key={row.id}>
                    {row.name} ({row.kind === "pat" ? "personal key" : "app"}) — disconnected{" "}
                    {row.revoked_at ? <LocalTime value={row.revoked_at} /> : null}
                    {row.revoked_by_email && row.revoked_by_email !== user.email ? ` by ${row.revoked_by_email}` : ""}
                    {revokeReasonLabel(row.revoke_reason) ? ` (${revokeReasonLabel(row.revoke_reason)})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="space-y-2">
            <h3 className="font-medium text-ink">How apps reach ALMDAM</h3>
            <p className="text-ink-muted">
              ALMDAM is a remote MCP server (Streamable HTTP, JSON responses) at <code>{address}</code>. Apps that support
              remote MCP with OAuth find the sign-in by themselves: the first call answers 401 with a{" "}
              <code>WWW-Authenticate</code> header that points to <code>/.well-known/oauth-protected-resource</code>, the app
              registers itself (dynamic client registration), sends you to <code>/connect</code>, and exchanges the code with
              PKCE (S256). Access tokens last 1 hour; refresh tokens rotate and last 30 days. ALMDAM stores only a hash of each
              token.
            </p>
            <p className="text-ink-muted">
              While an admin has AI apps turned off, ALMDAM answers 503 with <code>Retry-After</code> (never 401), so apps wait
              instead of asking you to sign in again. Connecting the same app again replaces its earlier connection. An app can
              read <code>almdam://me</code> to see who it acts for, and <code>almdam://guide/ai-setup</code> for these steps.
            </p>
          </div>
          <div className="space-y-2">
            <h3 className="font-medium text-ink">Levels</h3>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">On this page</th>
                    <th scope="col">Level</th>
                    <th scope="col">OAuth scope</th>
                    <th scope="col">Needs role</th>
                  </tr>
                </thead>
                <tbody>
                  {PLAIN_LEVELS.map((level) => (
                    <tr key={level.id}>
                      <td>{level.name}</td>
                      <td>{level.tech}</td>
                      <td>
                        <code>{AI_LEVEL_SCOPE[level.id]}</code>
                      </td>
                      <td>{AI_LEVEL_MIN_ROLE[level.id]} or higher</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-ink-muted">
              What a call may do is the smallest of what you ticked, an admin’s limit for you or your role, and what your role can
              do. It is checked again on every call.
            </p>
          </div>
          <div className="space-y-2" id="personal-keys">
            <h3 className="font-medium text-ink">Personal keys</h3>
            <p className="text-ink-muted">
              For a script or an app that can’t sign in, such as Grok Bot. It sends the key as{" "}
              <code>Authorization: Bearer &lt;key&gt;</code> to <code>{address}</code>. A key acts as you, up to what you tick.
              Treat it like a password. You can have up to 10 at a time; each shows up under Your connections. See the “Other”
              tab above (More info) for Grok Bot and the command line.
            </p>
            {grantable.length === 0 ? (
              <p className="text-ink">Your account can’t make a personal key right now.</p>
            ) : !on ? (
              <p className="text-ink">Personal keys can’t be made while AI apps are turned off.</p>
            ) : (
              <PersonalKeyForm
                levels={AI_LEVELS.map((level) => {
                  const plain = PLAIN_LEVELS.find((item) => item.id === level)!;
                  return {
                    id: level,
                    label: `${plain.name} (${plain.tech})`,
                    description: plain.says,
                    enabled: grantable.includes(level),
                    note: level === "read" ? "Always included" : levelChoiceNote(level, { grantable, ceiling }),
                  };
                })}
                expiryChoices={PAT_EXPIRY_CHOICES.map((days) => ({
                  value: days == null ? "never" : String(days),
                  label: days == null ? "Never (not recommended)" : `In ${days} days`,
                }))}
              />
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
