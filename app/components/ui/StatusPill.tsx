import type { AssetStatus } from "@/lib/assets";

const LABEL: Record<AssetStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  restricted: "Restricted",
  archived: "Archived",
};

export function StatusPill({
  status,
  label,
  className = "",
}: {
  status: AssetStatus | "neutral";
  label?: string;
  className?: string;
}) {
  return (
    <span className={`status-pill ${className}`} data-status={status}>
      {label ?? (status === "neutral" ? "" : LABEL[status])}
    </span>
  );
}
