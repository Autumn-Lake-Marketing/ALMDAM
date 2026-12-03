import type { RequestStatus } from "@/lib/asset-request-rules";

/** Coloured status chip for a request. Wording stays the queue's own labels. */
export function RequestStatusChip({
  status,
  label,
}: {
  status: RequestStatus;
  label: string;
}) {
  return (
    <span className="status-pill shrink-0" data-status={`request-${status}`}>
      {label}
    </span>
  );
}
