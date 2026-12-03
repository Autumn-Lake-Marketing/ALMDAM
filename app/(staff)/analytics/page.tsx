import Link from "next/link";
import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { loadAnalytics, parseAnalyticsQuery, type AnalyticsSnapshot, type IdleAssetRow, type SearchStat } from "@/lib/analytics";
import {
  analyticsExportHref,
  analyticsHref,
  parseAnalyticsTab,
  periodDelta,
  type AnalyticsRange,
  type AnalyticsTab,
} from "@/lib/analytics-rules";
import { analyticsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { LocalTime } from "@/app/components/LocalTime";
import { DownloadChart } from "@/app/components/analytics/DownloadChart";
import { downloadCountLabel } from "@/lib/analytics-rules";
import { ExportMenu } from "@/app/components/analytics/ExportMenu";

export const metadata = { title: "Analytics" };

const ADMIN_BACK = { href: "/admin", label: "Admin" };

function first(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function RangeLinks({ range, tab, idle }: { range: AnalyticsRange; tab: AnalyticsTab; idle: "never" | "stale" }) {
  const options: { id: AnalyticsRange; label: string }[] = [
    { id: "30", label: "Last 30 days" },
    { id: "90", label: "90 days" },
    { id: "all", label: "All time" },
  ];
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Time range">
      {options.map((option) => {
        const on = option.id === range;
        return (
          <Link
            key={option.id}
            href={analyticsHref({ range: option.id, tab, idle })}
            className={on ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
            aria-current={on ? "page" : undefined}
          >
            {option.label}
          </Link>
        );
      })}
    </div>
  );
}

function Stat({
  label,
  value,
  previous,
  helpId,
}: {
  label: string;
  value: number;
  previous: number | null;
  helpId: string;
}) {
  const delta = periodDelta(value, previous);
  return (
    <div className="card p-4">
      <p className="flex items-center gap-1 text-sm text-ink-muted">
        {label}
        <InfoTip id={helpId} label={`About ${label}`} />
      </p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-ink">{value.toLocaleString()}</p>
      {delta ? <p className="mt-1 text-xs text-ink-muted">{delta}</p> : null}
    </div>
  );
}

function AssetLink({ id, title }: { id: string; title: string }) {
  return (
    <Link href={`/assets/${id}`} className="font-medium text-ink hover:underline">
      {title}
    </Link>
  );
}

function IdleTable({ rows, showLast }: { rows: IdleAssetRow[]; showLast: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-ink-muted">No files in this list yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Approved</th>
            {showLast ? <th scope="col">Last download</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                <AssetLink id={row.id} title={row.title} />
              </td>
              <td>{row.approvedAt ? <LocalTime value={row.approvedAt} /> : "—"}</td>
              {showLast ? <td>{row.lastDownload ? <LocalTime value={row.lastDownload} /> : "Never"}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SearchTable({ rows, empty, request }: { rows: SearchStat[]; empty: string; request?: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-ink-muted">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Search</th>
            <th scope="col">Times</th>
            <th scope="col"> </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.query}>
              <td className="font-medium text-ink">{row.query}</td>
              <td className="tabular-nums">{row.count.toLocaleString()}</td>
              <td className="space-x-3 whitespace-nowrap text-sm">
                <Link href={`/?q=${encodeURIComponent(row.query)}`} className="link">
                  Search again
                </Link>
                {request ? (
                  <Link href="/requests/new" className="link">
                    Request it
                  </Link>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Dashboard({
  data,
  tab,
  idle,
}: {
  data: AnalyticsSnapshot;
  tab: AnalyticsTab;
  idle: "never" | "stale";
}) {
  const { range } = data;
  const ctx = { range, inactive: data.inactive, stale: data.stale };
  const tabs: { id: AnalyticsTab; label: string }[] = [
    { id: "files", label: "Files" },
    { id: "searches", label: "Searches" },
    { id: "people", label: "People" },
    { id: "core", label: "Branding" },
    { id: "sizes", label: "Download sizes" },
  ];
  const exportLinks =
    tab === "files"
      ? [
          { href: analyticsExportHref("top_downloads", ctx), label: "Top downloads" },
          {
            href: analyticsExportHref(idle === "stale" ? "stale" : "never_downloaded", ctx),
            label: idle === "stale" ? "Not downloaded in 6+ months" : "Never downloaded",
          },
        ]
      : tab === "searches"
        ? [
            { href: analyticsExportHref("top_searches", ctx), label: "Top searches" },
            { href: analyticsExportHref("zero_searches", ctx), label: "Searches with no results" },
          ]
        : tab === "people"
          ? [
              { href: analyticsExportHref("downloads_by_user", ctx), label: "Downloads per person" },
              { href: analyticsExportHref("inactive_users", ctx), label: "Inactive people" },
            ]
          : tab === "core"
            ? [{ href: analyticsExportHref("core_kits", ctx), label: "Branding kits" }]
            : [{ href: analyticsExportHref("download_sizes", ctx), label: "Download sizes" }];

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Downloads" value={data.headline.downloads.current} previous={data.headline.downloads.previous} helpId="analytics_enabled" />
        <Stat label="Active people" value={data.headline.activePeople.current} previous={data.headline.activePeople.previous} helpId="analytics_enabled" />
        <Stat label="Searches" value={data.headline.searches.current} previous={data.headline.searches.previous} helpId="smart_search_enabled" />
        <Stat
          label="Searches with no results"
          value={data.headline.zeroSearches.current}
          previous={data.headline.zeroSearches.previous}
          helpId="analytics_enabled"
        />
      </div>
      <section className="card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="section-title">Downloads over time</h2>
          <p className="text-sm text-ink-muted">
            {downloadCountLabel(data.series.reduce((sum, point) => sum + point.count, 0))}
          </p>
        </div>
        <div className="mt-3">
          <DownloadChart points={data.series} />
        </div>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Report">
          {tabs.map((item) => {
            const on = item.id === tab;
            return (
              <Link
                key={item.id}
                href={analyticsHref({ range, tab: item.id, idle })}
                className={on ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                aria-current={on ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </div>
        <ExportMenu links={exportLinks} />
      </div>
      {tab === "files" ? (
        <div className="space-y-4">
          <section className="card overflow-hidden">
            <div className="card-header">
              <h2 className="section-title">Top downloads</h2>
            </div>
            {data.topDownloads.length === 0 ? (
              <p className="card-section text-sm text-ink-muted">No downloads yet in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">File</th>
                      <th scope="col">Downloads</th>
                      <th scope="col">Last download</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topDownloads.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <AssetLink id={row.id} title={row.title} />
                        </td>
                        <td className="tabular-nums">{row.downloads.toLocaleString()}</td>
                        <td>{row.lastDownload ? <LocalTime value={row.lastDownload} /> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className="card overflow-hidden">
            <div className="card-header flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">Not downloaded</h2>
              <div className="flex gap-1">
                <Link href={analyticsHref({ range, tab, idle: "never" })} className={idle === "never" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}>
                  Never downloaded
                </Link>
                <Link href={analyticsHref({ range, tab, idle: "stale" })} className={idle === "stale" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}>
                  Not downloaded in 6+ months
                </Link>
              </div>
            </div>
            <div className="card-section">
              <IdleTable rows={idle === "stale" ? data.staleAssets : data.neverDownloaded} showLast={idle === "stale"} />
            </div>
          </section>
        </div>
      ) : null}
      {tab === "searches" ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="card overflow-hidden">
            <div className="card-header">
              <h2 className="section-title">Top searches</h2>
            </div>
            <div className="card-section">
              <SearchTable rows={data.topSearches} empty="No searches yet in this period." />
            </div>
          </section>
          <section className="card overflow-hidden">
            <div className="card-header">
              <h2 className="section-title">Searches with no results</h2>
            </div>
            <div className="card-section">
              <SearchTable rows={data.zeroSearches} empty="Every search found something in this period." request />
            </div>
          </section>
        </div>
      ) : null}
      {tab === "people" ? (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="card overflow-hidden">
            <div className="card-header">
              <h2 className="section-title">Downloads per person</h2>
            </div>
            {data.downloadsByUser.length === 0 ? (
              <p className="card-section text-sm text-ink-muted">No downloads yet in this period.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Person</th>
                    <th scope="col">Downloads</th>
                  </tr>
                </thead>
                <tbody>
                  {data.downloadsByUser.map((row) => (
                    <tr key={row.email}>
                      <td>{row.email}</td>
                      <td className="tabular-nums">{row.downloads.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="card overflow-hidden">
            <div className="card-header">
              <h2 className="section-title">Inactive people</h2>
            </div>
            {data.inactiveUsers.length === 0 ? (
              <p className="card-section text-sm text-ink-muted">Everyone has signed in during this period.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Person</th>
                    <th scope="col">Role</th>
                    <th scope="col">Last sign-in</th>
                  </tr>
                </thead>
                <tbody>
                  {data.inactiveUsers.map((row) => (
                    <tr key={row.email}>
                      <td>{row.email}</td>
                      <td className="capitalize">{row.role}</td>
                      <td>{row.lastSignInAt ? <LocalTime value={row.lastSignInAt} /> : "Never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      ) : null}
      {tab === "core" ? (
        <section className="card overflow-hidden">
          <div className="card-header">
            <h2 className="section-title">Downloads per kit</h2>
          </div>
          {data.coreKits.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">No kit downloads yet in this period.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Kit</th>
                  <th scope="col">Downloads</th>
                </tr>
              </thead>
              <tbody>
                {data.coreKits.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link href={`/branding/${row.id}`} className="font-medium text-ink hover:underline">
                        {row.name}
                      </Link>
                    </td>
                    <td className="tabular-nums">{row.downloads.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
      {tab === "sizes" ? (
        <section className="card overflow-hidden">
          <div className="card-header flex items-center gap-1">
            <h2 className="section-title">Which sizes get used</h2>
            <InfoTip id="download-sizes" label="What are these sizes?" />
          </div>
          {data.presetUsage.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">No downloads yet in this period.</p>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Size</th>
                  <th scope="col">Downloads</th>
                </tr>
              </thead>
              <tbody>
                {data.presetUsage.map((row) => (
                  <tr key={row.name}>
                    <td>{row.name}</td>
                    <td className="tabular-nums">{row.downloads.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </div>
  );
}

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp, flags] = await Promise.all([requireRole("admin"), searchParams, getFeatureFlags()]);
  if (user instanceof Response) return null;
  if (!analyticsEnabled(flags)) return null;
  const query = parseAnalyticsQuery({
    range: first(sp.range),
    inactive: first(sp.inactive),
    stale: first(sp.stale),
  });
  const tab = parseAnalyticsTab(first(sp.tab));
  const idle = first(sp.idle) === "stale" ? "stale" : "never";
  // Only the tab on screen is built (with the headline cards and the chart).
  const loaded = await loadAnalytics(query, { tab });

  return (
    <>
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2">
            Analytics
            <InfoTip id="analytics_enabled" label="About analytics" />
          </span>
        }
        subtitle="Downloads, searches, and people. Library files and brand kits are counted apart."
        back={ADMIN_BACK}
        actions={<RangeLinks range={query.range} tab={tab} idle={idle} />}
      />
      {"unavailable" in loaded ? (
        <p className="text-sm text-ink-muted">Analytics is not ready yet. Apply the latest database changes, then reload.</p>
      ) : (
        <Dashboard data={loaded} tab={tab} idle={idle} />
      )}
    </>
  );
}
