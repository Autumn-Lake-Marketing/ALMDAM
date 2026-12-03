import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { DeliveredFiles, RequestStatusText, RestrictionLifted } from "@/app/components/requests/DeliveredFiles";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { RequestSteps } from "@/app/components/requests/RequestSteps";
import { accessRestrictionLifted, deliverableKindLabels, residentLabel } from "@/lib/asset-request-rules";
import { getMyRequest, requestTargetStatus } from "@/lib/asset-requests";
import { requireRole } from "@/lib/auth";
import { headers } from "next/headers";
import { isMissingRelation } from "@/lib/pg-errors";
import { GuestAccessReview } from "@/app/components/requests/GuestAccessReview";
import { guestAccessFileViews } from "@/lib/guest-access-views";

export const metadata = { title: "My request" };

export default async function MyRequestPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  // Guests read their own access requests here (batch 10-28, item 3).
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const { id } = await params;
  let row: Awaited<ReturnType<typeof getMyRequest>> = null;
  try {
    row = await getMyRequest(id, user.id);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  if (!row) notFound();
  if (row.request_type === "guest_access") {
    const files = await guestAccessFileViews(row, user, { forGuest: true });
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <PageHeader back={{ href: "/requests/mine", label: "My requests" }} title={row.title} />
        <section className="card card-section" aria-label="Progress">
          <RequestSteps status={row.status} />
        </section>
        <dl className="card card-section grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2.5 text-sm">
          <dt className="text-ink-muted">Status</dt>
          <dd>
            <RequestStatusText status={row.status} shareToken={null} shareActive={null} />
          </dd>
          {row.details ? (
            <>
              <dt className="text-ink-muted">Your message</dt>
              <dd className="whitespace-pre-wrap">{row.details}</dd>
            </>
          ) : null}
          {row.decline_reason ? (
            <>
              <dt className="text-ink-muted">Note</dt>
              <dd className="whitespace-pre-wrap">{row.decline_reason}</dd>
            </>
          ) : null}
        </dl>
        <GuestAccessReview requestId={row.id} guest="You" files={files} editable={false} />
      </div>
    );
  }
  const targetStatus =
    row.request_type === "access" && row.status === "fulfilled" && !row.fulfilled_share_token
      ? await requestTargetStatus(row.target_asset_id)
      : null;
  const lifted = accessRestrictionLifted({
    requestType: row.request_type,
    status: row.status,
    shareToken: row.fulfilled_share_token,
    assetStatus: targetStatus,
  });
  const headerStore = await headers();
  const host = headerStore.get("x-forwarded-host") ?? headerStore.get("host") ?? "";
  const proto = headerStore.get("x-forwarded-proto") ?? "https";
  const share =
    row.status === "fulfilled" && row.fulfilled_share_token ? `${proto}://${host}/s/${row.fulfilled_share_token}` : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader back={{ href: "/requests/mine", label: "My requests" }} title={row.title} />
      {/* Atrium: where it stands, then the details card. */}
      <div className="grid gap-4 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:items-start">
      <section className="card card-section" aria-label="Progress">
        <RequestSteps status={row.status} />
      </section>
      <dl className="card card-section grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2.5 text-sm">
        <dt className="text-ink-muted">Status</dt>
        <dd>
          <RequestStatusText
            status={row.status}
            shareToken={row.fulfilled_share_token}
            shareActive={row.fulfilled_share_active}
          />
        </dd>
        <dt className="text-ink-muted">Type</dt>
        <dd>
          {deliverableKindLabels(row.deliverable_kinds).length === 0
            ? "—"
            : deliverableKindLabels(row.deliverable_kinds).map((label) => (
                <span key={label} className="badge mr-1 py-0">
                  {label}
                </span>
              ))}
        </dd>
        <dt className="text-ink-muted">Due</dt>
        <dd>{row.due_on ?? "—"}</dd>
        <dt className="text-ink-muted">Residents</dt>
        <dd>{residentLabel(row.identifiable_residents)}</dd>
        {row.decline_reason ? (
          <>
            <dt className="text-ink-muted">Declined</dt>
            <dd>{row.decline_reason}</dd>
          </>
        ) : null}
        {row.target_asset_id ? (
          <>
            <dt className="text-ink-muted">Asset</dt>
            <dd>
              <Link href={`/assets/${row.target_asset_id}`} className="underline">
                Open asset
              </Link>
            </dd>
          </>
        ) : null}
      </dl>
      </div>
      {share ? (
        <DeliveredFiles
          shareUrl={share}
          collectionId={row.fulfilled_collection_id}
          linkId={row.fulfilled_share_link_id}
          active={row.fulfilled_share_active !== false}
          canRevoke={false}
          description={
            row.request_type === "access" ? "This private link opens the file." : undefined
          }
        />
      ) : null}
      {lifted ? <RestrictionLifted /> : null}
    </div>
  );
}
