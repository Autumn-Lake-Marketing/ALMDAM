import Link from "next/link";
import { connection } from "next/server";
import { CalendarClock } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { listReleaseWatchlist, type ExpiringRelease } from "@/lib/photo-releases";
import { RELEASE_WARNING_DAYS, daysBetween, formatScopes, utcToday } from "@/lib/photo-release-rules";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { ReleaseStatusPill, formatDay, subjectSummary } from "@/app/components/releases/ReleaseStatusPill";
import { RunReleaseCheck } from "@/app/components/releases/RunReleaseCheck";

function ReleaseTable({
  releases,
  today,
  mode,
}: {
  releases: ExpiringRelease[];
  today: string;
  mode: "soon" | "cleanup";
}) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">People pictured</th>
            <th scope="col">Facility</th>
            <th scope="col">{mode === "soon" ? "Expires" : "Ended"}</th>
            <th scope="col">Scope</th>
            <th scope="col">Status</th>
            <th scope="col" className="text-right">
              {mode === "soon" ? "Linked assets" : "Not yet restricted"}
            </th>
          </tr>
        </thead>
        <tbody>
          {releases.map((r) => (
            <tr key={r.id}>
              <td>
                <Link href={`/releases/${r.id}`} className="font-medium text-ink hover:underline">
                  {subjectSummary(r.subjects)}
                </Link>
              </td>
              <td>{r.facility_name ?? "—"}</td>
              <td className="whitespace-nowrap tabular-nums">
                {mode === "soon" && r.expires_on ? (
                  <>
                    {formatDay(r.expires_on)}{" "}
                    <span className="text-ink-muted">({daysBetween(today, r.expires_on)} d)</span>
                  </>
                ) : r.status === "revoked" ? (
                  formatDay(r.revoked_at)
                ) : (
                  formatDay(r.expires_on)
                )}
              </td>
              <td>{formatScopes(r.scopes)}</td>
              <td>
                <ReleaseStatusPill release={r} status={r.status} today={today} />
              </td>
              <td className="text-right tabular-nums">
                {mode === "soon" ? r.linked_asset_count : r.unrestricted_asset_count}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const metadata = { title: "Releases expiring soon" };

export default async function ExpiringReleasesPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const today = utcToday();
  const { expiringSoon, pendingCleanup } = await listReleaseWatchlist();

  return (
    <>
      <PageHeader
        back={{ href: "/releases", label: "Photo releases" }}
        title="Releases expiring soon"
        subtitle={`Active releases that expire in the next ${RELEASE_WARNING_DAYS} days, and ended releases whose assets are not restricted yet. The daily check runs at 06:00 UTC.`}
        actions={<RunReleaseCheck />}
      />
      <div className="space-y-6">
        <section className="card overflow-hidden" aria-labelledby="expiring-soon">
          <div className="card-header">
            <h2 id="expiring-soon" className="section-title">
              Next {RELEASE_WARNING_DAYS} days
            </h2>
            <span className="badge">{expiringSoon.length}</span>
          </div>
          {expiringSoon.length === 0 ? (
            <div className="p-4">
              <EmptyState icon={CalendarClock} title="Nothing expires in the next 30 days" />
            </div>
          ) : (
            <ReleaseTable releases={expiringSoon} today={today} mode="soon" />
          )}
        </section>
        <section className="card overflow-hidden" aria-labelledby="pending-cleanup">
          <div className="card-header">
            <h2 id="pending-cleanup" className="section-title">
              Expired or revoked, assets still unrestricted
            </h2>
            <span className="badge">{pendingCleanup.length}</span>
          </div>
          {pendingCleanup.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">
              None. Every asset linked to an ended release is restricted.
            </p>
          ) : (
            <ReleaseTable releases={pendingCleanup} today={today} mode="cleanup" />
          )}
        </section>
        <p className="text-sm text-ink-muted">
          Expiry and revocation stop future use in this library: no downloads, no share links. They do not unwind
          copies already printed, published, or sent to press.
        </p>
      </div>
    </>
  );
}
