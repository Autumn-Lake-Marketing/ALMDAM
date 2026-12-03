import { LocalTime } from "@/app/components/LocalTime";
import { refusedWords, type UsageDisplay } from "@/lib/ai-usage-rules";

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** One short line for a table cell: "12 today · 240 in 30 days", plus refusals. */
export function AiUsageCell({ usage }: { usage: UsageDisplay | undefined }) {
  const summary = usage?.summary;
  if (!summary || summary.last30 === 0) return <span className="text-ink-muted">No calls in 30 days</span>;
  const refused = refusedWords(summary.refused);
  return (
    <span>
      {summary.today.toLocaleString("en-US")} today · {summary.last30.toLocaleString("en-US")} in 30 days
      {refused ? <span className="block text-xs text-ink-muted">{refused}</span> : null}
    </span>
  );
}

/** Full usage: calls, reads and changes, refusals, errors, top tools, and the limits right now. */
export function AiUsagePanel({ usage }: { usage: UsageDisplay | undefined }) {
  const summary = usage?.summary;
  const live = usage?.live;
  return (
    <div className="space-y-3 text-sm">
      {!summary || summary.last30 === 0 ? (
        <p className="text-ink-muted">No calls in the last 30 days.</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2">
            {[
              { label: "Today", value: summary.today },
              { label: "Last 7 days", value: summary.last7 },
              { label: "Last 30 days", value: summary.last30 },
            ].map((item) => (
              <div key={item.label} className="rounded-lg border border-border px-3 py-2">
                <dt className="text-xs text-ink-muted">{item.label}</dt>
                <dd className="text-lg font-semibold text-ink">{item.value.toLocaleString("en-US")}</dd>
              </div>
            ))}
          </dl>
          <ul className="space-y-1 text-ink">
            <li>
              Last 30 days: {plural(summary.reads, "read")} · {plural(summary.writes, "change")}
              {summary.confirms > 0 ? ` (${summary.confirms.toLocaleString("en-US")} only asked the person to confirm)` : ""}
            </li>
            <li>{refusedWords(summary.refused) || "Nothing refused"}</li>
            {summary.errors > 0 ? <li>{plural(summary.errors, "call")} hit an error</li> : null}
            {summary.lastCallAt ? (
              <li className="text-ink-muted">
                Last call <LocalTime value={summary.lastCallAt} />
              </li>
            ) : null}
          </ul>
          {usage && usage.topTools.length > 0 ? (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">Most used (30 days)</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                {usage.topTools.map((row) => (
                  <li key={row.tool}>
                    {row.title} <span className="text-ink-muted">({row.count.toLocaleString("en-US")})</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </>
      )}
      {live ? (
        <p className="text-xs text-ink-muted">
          Right now: {live.callsThisMinute.used} of {live.callsThisMinute.limit} calls this minute ·{" "}
          {live.changesThisMinute.used} of {live.changesThisMinute.limit} changes this minute ·{" "}
          {live.downloadLinksToday.used} of {live.downloadLinksToday.limit} download links today. Days are UTC days.
        </p>
      ) : null}
    </div>
  );
}

export type RecentCallView = { at: string; title: string; result: string };

/** The latest calls: when, which tool, and how it went. Never the arguments. */
export function AiRecentCalls({ calls }: { calls: readonly RecentCallView[] }) {
  if (calls.length === 0) return <p className="text-sm text-ink-muted">No calls yet.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Tool</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call, index) => (
            <tr key={`${call.at}-${index}`}>
              <td className="whitespace-nowrap text-ink-muted">
                <LocalTime value={call.at} />
              </td>
              <td>{call.title}</td>
              <td>{call.result}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
