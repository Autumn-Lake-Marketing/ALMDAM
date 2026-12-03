import { StatusPill } from "@/app/components/ui/StatusPill";
import { expiryWarningDays, type ReleaseDates, type ReleaseStatus } from "@/lib/photo-release-rules";

/** Active (green), expiring within 30 days (amber), expired (grey), revoked (red). */
export function ReleaseStatusPill({
  release,
  status,
  today,
}: {
  release: ReleaseDates;
  status: ReleaseStatus;
  today: string;
}) {
  if (status === "revoked") return <StatusPill status="rejected" label="Revoked" />;
  if (status === "expired") return <StatusPill status="neutral" label="Expired" />;
  const days = expiryWarningDays(release, today);
  if (days !== null) {
    return <StatusPill status="pending" label={days === 1 ? "Expires tomorrow" : `Expires in ${days} days`} />;
  }
  return <StatusPill status="approved" label="Active" />;
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export function subjectSummary(subjects: { full_name: string }[]): string {
  if (subjects.length === 0) return "No one listed";
  if (subjects.length === 1) return subjects[0].full_name;
  return `${subjects[0].full_name} +${subjects.length - 1}`;
}
