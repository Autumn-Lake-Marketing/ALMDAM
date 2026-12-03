import Link from "next/link";
import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { DisconnectForm } from "@/app/components/ai/DisconnectForm";
import { TimeAgo } from "@/app/components/ai/TimeAgo";
import type { AppRole } from "@/lib/auth-rules";
import type { AiConnectionListRow } from "@/lib/ai-connections";
import type { AiOverrideRow } from "@/lib/ai-connector-settings";
import {
  AI_LEVEL_LIMITS,
  AI_LIMIT_ROLES,
  effectiveLevels,
  levelRank,
  limitChoicesForRole,
  personCeiling,
  type AiLevelLimit,
} from "@/lib/ai-levels";
import { PLAIN_LEVELS, limitOptionLabel, plainLevelsLabel, plainLimitLabel } from "@/lib/ai-apps-page-rules";
import type { SwitchGroupView, ToolSwitchRole } from "@/lib/ai-tool-access";
import type { UsageDisplay } from "@/lib/ai-usage-rules";
import { TOOL_SWITCHES_NOT_READY } from "@/lib/ai-tool-switches";
import { AiUsageCell } from "@/app/components/ai/AiUsage";
import { AiToolSwitchForm } from "@/app/components/ai/AiToolSwitchForm";
import {
  adminRevokeConnectionAction,
  saveAiOverrideAction,
  saveAiRoleLimitsAction,
  saveRoleToolSwitchesAction,
} from "./ai-connector-actions";

const ROLE_LABEL: Record<(typeof AI_LIMIT_ROLES)[number], string> = {
  viewer: "Viewer",
  contributor: "Contributor",
  approver: "Approver",
  admin: "Admin",
};

/**
 * Settings → Integrations → What AI apps may do: the most an AI app may do for each role, a limit
 * for one person (more or less than their role, never above what the role can do), single tools
 * turned off per role, and every live connection with its usage, a link to its tools, and
 * Disconnect (which asks first with ALMDAM's confirm box). Every action calls
 * requireRole("admin"). Levels show their plain names (as people see them on Account → AI apps)
 * with the technical name beside them.
 */
export function AiConnectorPanel({
  enabled,
  roleLimits,
  overrides,
  connections,
  overrideIds,
  usage,
  toolsOff,
  roleSwitches,
}: {
  enabled: boolean;
  roleLimits: Record<AppRole, AiLevelLimit>;
  overrides: AiOverrideRow[];
  connections: AiConnectionListRow[];
  /** user_id → override, to show what each connection may do right now. */
  overrideIds: Record<string, AiLevelLimit>;
  /** connection id → usage. */
  usage: Record<string, UsageDisplay>;
  /** connection id → tools switched off on it. */
  toolsOff: Record<string, number>;
  roleSwitches: { ready: boolean; roles: Record<ToolSwitchRole, SwitchGroupView[]> };
}) {
  return (
    <div className="space-y-6">
      {!enabled ? (
        <p className="text-sm text-ink-muted">
          AI apps are turned off. You can set limits now; no app connects or works until the switch above is on. Connected
          apps are kept and start working again then.
        </p>
      ) : null}

      <div className="space-y-2">
        <h4 className="text-sm font-medium text-ink">The most an AI app may do, by role</h4>
        <p className="field-hint">
          People see these as plain choices when they connect, and each includes the ones before it:{" "}
          {PLAIN_LEVELS.map((level) => `${level.name} (${level.tech})`).join(", ")}. A person can allow less when they
          connect, never more. With Run ALMDAM settings, every change asks the person to confirm first. An app keeps what it
          was given when it connected; to get more it connects again. Guests can never connect.
        </p>
        <NoticeForm action={saveAiRoleLimitsAction} className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            {AI_LIMIT_ROLES.map((role) => (
              <label key={role} className="text-sm">
                <span className="mb-1 block text-ink-muted">{ROLE_LABEL[role]}</span>
                <select name={`limit_${role}`} defaultValue={roleLimits[role]} className="field w-full">
                  {limitChoicesForRole(role).map((limit) => (
                    <option key={limit} value={limit}>
                      {limitOptionLabel(limit)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <SubmitButton idle="Save role limits" pending="Saving…" className="btn btn-secondary btn-sm" />
        </NoticeForm>
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <h4 className="text-sm font-medium text-ink">Limits for one person</h4>
        <p className="field-hint">
          Replaces their role’s limit, up or down. It can never go past what they can do: Viewers up to Look and download,
          Contributors up to Upload and suggest, Approvers up to Approve and reject, or higher when an access grant gives them
          the Review queue or Upload (Admin, Access).
        </p>
        {overrides.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {overrides.map((row) => {
              const ceiling = personCeiling(row.role as AppRole, row.capabilities);
              const capped = levelRank(row.max_level) > levelRank(ceiling);
              return (
                <li key={row.user_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0">
                    <span className="font-medium text-ink">{row.email}</span>{" "}
                    <span className="text-ink-muted">
                      ({row.role}
                      {row.active ? "" : ", inactive"}) · {plainLimitLabel(row.max_level)}
                      {capped ? ` (they stop at ${plainLimitLabel(ceiling)})` : ""}
                    </span>
                  </span>
                  <NoticeForm action={saveAiOverrideAction} className="flex items-center gap-2">
                    <input type="hidden" name="email" value={row.email} />
                    <input type="hidden" name="max_level" value="role" />
                    <SubmitButton idle="Use role limit" pending="Saving…" className="btn btn-ghost btn-sm" />
                  </NoticeForm>
                </li>
              );
            })}
          </ul>
        ) : null}
        <NoticeForm action={saveAiOverrideAction} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem_auto] sm:items-end">
          <label className="text-sm">
            <span className="mb-1 block text-ink-muted">Email</span>
            <input name="email" type="email" required placeholder="name@autumnhc.net" className="field w-full" />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-ink-muted">Most an AI app may do</span>
            <select name="max_level" defaultValue="read" className="field w-full">
              {AI_LEVEL_LIMITS.map((limit) => (
                <option key={limit} value={limit}>
                  {limitOptionLabel(limit)}
                </option>
              ))}
              <option value="role">Same as their role</option>
            </select>
          </label>
          <SubmitButton idle="Save" pending="Saving…" className="btn btn-secondary btn-sm" />
        </NoticeForm>
      </div>

      <div className="space-y-2 border-t border-border pt-4" id="ai-tool-switches">
        <h4 className="text-sm font-medium text-ink">Tools AI apps may use, by role</h4>
        <p className="field-hint">
          Untick a tool to turn it off for the AI apps of everyone with that role, on their next call. The names and
          descriptions are what the AI app sees. Turning a tool on never gives an app more than the person allowed and their
          role can do. To turn tools off for one app or key, open its Details and tools below.
        </p>
        {roleSwitches.ready ? (
          <div className="space-y-2">
            {AI_LIMIT_ROLES.map((role) => {
              const groups = roleSwitches.roles[role] ?? [];
              const off = groups.reduce((n, group) => n + group.tools.filter((tool) => !tool.on).length, 0);
              return (
                <details key={role} className="rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">
                    {ROLE_LABEL[role]}s{off > 0 ? ` (${off} off)` : ""}
                    {roleLimits[role] === "none" ? <span className="ml-2 text-xs font-normal text-ink-muted">No AI access now</span> : null}
                  </summary>
                  <div className="border-t border-border p-3">
                    <AiToolSwitchForm
                      groups={groups}
                      action={saveRoleToolSwitchesAction}
                      hidden={{ role }}
                      saveLabel={`Save tools for ${ROLE_LABEL[role]}s`}
                    />
                  </div>
                </details>
              );
            })}
          </div>
        ) : (
          <p className="text-sm text-ink-muted">{TOOL_SWITCHES_NOT_READY}</p>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <h4 className="text-sm font-medium text-ink">Connected AI apps and keys ({connections.length})</h4>
        {connections.length === 0 ? (
          <p className="text-sm text-ink-muted">Nothing is connected.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col">App or key</th>
                  <th scope="col">May do now</th>
                  <th scope="col">Use</th>
                  <th scope="col">Last used</th>
                  <th scope="col">
                    <span className="sr-only">Disconnect</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {connections.map((row) => {
                  const now = effectiveLevels({
                    granted: row.levels,
                    role: row.role,
                    active: row.active,
                    roleLimits,
                    override: overrideIds[row.user_id] ?? null,
                  });
                  return (
                    <tr key={row.id}>
                      <td className="whitespace-nowrap">
                        {row.email}
                        <span className="block text-xs text-ink-muted">
                          {row.role}
                          {row.active ? "" : ", inactive"}
                        </span>
                      </td>
                      <td>
                        {row.name}
                        <span className="block text-xs text-ink-muted">
                          {row.kind === "pat" ? `Personal key ${row.token_hint ?? ""}` : "AI app"}
                        </span>
                      </td>
                      <td>
                        {now.length > 0 ? plainLevelsLabel(now) : "Nothing (blocked)"}
                        {(toolsOff[row.id] ?? 0) > 0 ? (
                          <span className="block text-xs text-ink-muted">{toolsOff[row.id]} tools turned off</span>
                        ) : null}
                      </td>
                      <td>
                        <AiUsageCell usage={usage[row.id]} />
                        <Link href={`/settings/integrations/ai/${row.id}`} className="link block text-xs">
                          Details and tools
                        </Link>
                      </td>
                      <td className="whitespace-nowrap text-ink-muted">
                        <TimeAgo value={row.last_used_at} never="Not used yet" />
                        <Link href={`/activity?connection=${row.id}`} className="link block text-xs">
                          Activity
                        </Link>
                      </td>
                      <td className="text-right">
                        <DisconnectForm
                          action={adminRevokeConnectionAction}
                          id={row.id}
                          name={row.name}
                          kind={row.kind === "pat" ? "pat" : "oauth"}
                          owner={row.email}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
